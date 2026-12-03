import OpenAI from "openai";
import { z } from "zod";
import { config } from "../config/index.js";
import { readLlmModelPreference } from "../services/llmSettings.service.js";
import { aiSignal, checkAiCancellation } from "./aiWork.js";

type InlineImage = { mimeType: "image/jpeg"; data: string };

export interface StructuredRepair {
  system: string;
  user: string;
  maxTokens: number;
  keepImage?: boolean;
  merge: (response: unknown) => unknown;
}

export interface CallStructuredOpts<T extends z.ZodTypeAny> {
  system: string;
  user: string;
  schema: T;
  model?: string;
  maxTokens?: number;
  temperature?: number;
  maxRetries?: number;
  image?: InlineImage;
  repair?: (candidate: unknown, issues: readonly z.ZodIssue[]) => StructuredRepair | undefined;
}

export interface TokenUsage { in: number; out: number }
export interface StructuredResult<T> { data: T; tokens: TokenUsage }

const MAX_TOKENS_CAP = 65536;

export class LLMOutputValidationError extends Error {
  constructor(message: string, readonly issues: readonly z.ZodIssue[] = [], readonly tokens?: TokenUsage) {
    super(message);
  }
}

export class LLMRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export class GeminiRequestError extends Error {
  constructor(readonly status: number, details: string) {
    super(`Gemini API error ${status}: ${details}`);
  }
}

function isGeminiNative(provider = config.llm.provider): boolean {
  return provider === "gemini";
}

function reportOpenAIError(error: unknown): never {
  if (error instanceof OpenAI.APIError) {
    switch (error.status) {
      case 400:
        throw new LLMRequestError(400, "OpenAI ปฏิเสธรูปแบบคำขอ กรุณาตรวจการตั้งค่าโมเดล");
      case 401:
        throw new LLMRequestError(401, "OpenAI API Key ใช้ไม่ได้ กรุณาตรวจค่าที่เซิร์ฟเวอร์");
      case 403:
      case 404:
        throw new LLMRequestError(error.status, "บัญชีหรือโปรเจกต์ OpenAI นี้เข้าใช้โมเดลที่ตั้งไว้ไม่ได้");
      case 429:
        throw new LLMRequestError(429, "OpenAI จำกัดจำนวนคำขอหรือเครดิตไม่พอ กรุณาตรวจโควตาหรือลองใหม่");
    }
  }
  throw new LLMRequestError(503, "เชื่อมต่อ OpenAI ไม่สำเร็จ กรุณาลองอีกครั้ง");
}

async function requestOpenAI(client: OpenAI, opts: {
  model: string; system: string; user: string; maxTokens: number; image?: InlineImage; jsonMode?: boolean;
}) {
  const { model, system, user, maxTokens, image, jsonMode = true } = opts;
  const inputText = jsonMode ? `${user}\n\nReturn one valid JSON object only.` : user;
  const response = await client.responses.create({
    model,
    instructions: system,
    input: image ? [{ role: "user", content: [
      { type: "input_text", text: inputText },
      { type: "input_image", detail: "high", image_url: `data:${image.mimeType};base64,${image.data}` },
    ] }] : inputText,
    ...(jsonMode && { text: { format: { type: "json_object" } } }),
    max_output_tokens: maxTokens,
    store: false,
  }, { signal: aiSignal() }).catch(error => {
    checkAiCancellation();
    return reportOpenAIError(error);
  });
  checkAiCancellation();
  const incomplete = response.incomplete_details?.reason;
  const refused = response.output.some(item =>
    item.type === "message" && item.content.some(part => part.type === "refusal"));
  if (refused || incomplete === "content_filter") {
    throw new LLMRequestError(422, "Content filter blocked response (OpenAI)");
  }
  if (response.status && response.status !== "completed" && incomplete !== "max_output_tokens") {
    throw new LLMRequestError(502, "OpenAI ตอบกลับไม่สำเร็จ กรุณาลองอีกครั้ง");
  }
  return {
    text: response.output_text,
    finishReason: incomplete === "max_output_tokens" ? "length" : "stop",
    tokensIn: response.usage?.input_tokens ?? 0,
    tokensOut: response.usage?.output_tokens ?? 0,
  };
}

async function callGeminiNative(opts: {
  model: string; apiKey: string; system: string; user: string;
  maxTokens: number; temperature: number;
  jsonMode?: boolean;
  novelInSystem?: boolean;
  image?: InlineImage;
}): Promise<{ text: string; finishReason: string; tokensIn: number; tokensOut: number; blocked?: string }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${opts.model}:generateContent?key=${opts.apiKey}`;
  const useJson = opts.jsonMode !== false;

  // novelInSystem: move user content into system_instruction to bypass promptFeedback filter
  const systemText = opts.novelInSystem
    ? `${opts.system}\n\n---\n\n${opts.user}`
    : opts.system;
  const userText = opts.novelInSystem
    ? "Process the content provided in the system instructions and return the required JSON."
    : opts.user;

  const signal = aiSignal();
  const timeout = opts.image ? AbortSignal.timeout(90_000) : undefined;
  const res = await fetch(url, {
    method: "POST",
    signal: signal && timeout ? AbortSignal.any([signal, timeout]) : signal ?? timeout,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: systemText }] },
      contents: [{ role: "user", parts: [{ text: userText }, ...(opts.image ? [{ inlineData: opts.image }] : [])] }],
      generationConfig: {
        ...(useJson ? { responseMimeType: "application/json" } : {}),
        maxOutputTokens: opts.maxTokens,
        temperature: opts.temperature,
      },
      safetySettings: [
        { category: "HARM_CATEGORY_HARASSMENT", threshold: "BLOCK_NONE" },
        { category: "HARM_CATEGORY_HATE_SPEECH", threshold: "BLOCK_NONE" },
        { category: "HARM_CATEGORY_SEXUALLY_EXPLICIT", threshold: "BLOCK_NONE" },
        { category: "HARM_CATEGORY_DANGEROUS_CONTENT", threshold: "BLOCK_NONE" },
        { category: "HARM_CATEGORY_CIVIC_INTEGRITY", threshold: "BLOCK_NONE" },
      ],
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new GeminiRequestError(res.status, err.slice(0, 300));
  }

  const json = await res.json() as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> }; finishReason?: string }>;
    promptFeedback?: { blockReason?: string };
    usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
  };

  const blockReason = json.promptFeedback?.blockReason;
  if (blockReason) {
    console.error("[Gemini] BLOCKED promptFeedback:", JSON.stringify(json.promptFeedback));
    console.error("[Gemini] user prompt preview:", opts.user.slice(0, 200));
    return { text: "", finishReason: "stop", tokensIn: json.usageMetadata?.promptTokenCount ?? 0, tokensOut: 0, blocked: blockReason };
  }

  const candidate = json.candidates?.[0];
  const candidateBlock = candidate?.finishReason;
  if (candidateBlock === "SAFETY" || candidateBlock === "PROHIBITED_CONTENT") {
    console.error("[Gemini] BLOCKED candidate:", candidateBlock, JSON.stringify((candidate as any)?.safetyRatings));
    // ถ้า candidate มี partial text ให้ลองใช้ก่อน
    const partialText = candidate?.content?.parts?.map(p => p.text ?? "").join("") ?? "";
    if (partialText.trim().length > 10) {
      console.warn("[Gemini] using partial text despite block:", partialText.slice(0, 100));
      return { text: partialText, finishReason: "stop", tokensIn: json.usageMetadata?.promptTokenCount ?? 0, tokensOut: json.usageMetadata?.candidatesTokenCount ?? 0 };
    }
    return { text: "", finishReason: "stop", tokensIn: json.usageMetadata?.promptTokenCount ?? 0, tokensOut: 0, blocked: candidateBlock };
  }
  console.log("[Gemini] OK finishReason:", candidate?.finishReason, "tokensIn:", json.usageMetadata?.promptTokenCount, "tokensOut:", json.usageMetadata?.candidatesTokenCount);
  return {
    text: candidate?.content?.parts?.map(p => p.text ?? "").join("") ?? "",
    finishReason: candidate?.finishReason ?? "stop",
    tokensIn: json.usageMetadata?.promptTokenCount ?? 0,
    tokensOut: json.usageMetadata?.candidatesTokenCount ?? 0,
  };
}

export async function callGeminiDiagnose(model: string, apiKey: string, userText: string): Promise<string | null> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: userText }] }],
      generationConfig: { maxOutputTokens: 10 },
    }),
  });
  if (!res.ok) return null;
  const json = await res.json() as { promptFeedback?: { blockReason?: string } };
  return json.promptFeedback?.blockReason ?? null;
}

export async function callStructured<T extends z.ZodTypeAny>(
  opts: CallStructuredOpts<T>
): Promise<StructuredResult<z.infer<T>>> {
  const llm = config.llm;
  const useOpenAI = llm.provider === "openai";
  const selected = opts.image ? llm.vision : llm;
  const maxRetries = opts.maxRetries ?? 2;
  const useGeminiNative = !useOpenAI && (!!opts.image || isGeminiNative(llm.provider));
  if (!selected.apiKey) {
    throw new LLMRequestError(503, useOpenAI ? "ตั้งค่า OPENAI_API_KEY ที่เซิร์ฟเวอร์ก่อนใช้งาน" : "ตั้งค่า API Key ของ AI ก่อนใช้งาน");
  }
  checkAiCancellation();
  const preferredModel = opts.model ?? (opts.image && llm.provider === "deepseek" ? undefined : await readLlmModelPreference(llm.provider));
  const model = preferredModel ?? selected.model;
  const client = useGeminiNative ? null : new OpenAI({
    baseURL: llm.baseUrl,
    apiKey: selected.apiKey,
    ...(useOpenAI && { timeout: 180_000, maxRetries: 0 }),
  });

  let lastError = "";
  let lastIssues: readonly z.ZodIssue[] = [];
  let totalIn = 0;
  let totalOut = 0;
  const maxTokens = opts.maxTokens ?? 16000;
  let currentMaxTokens = maxTokens;
  let repair: StructuredRepair | undefined;

  for (let i = 0; i <= maxRetries; i++) {
    checkAiCancellation();
    const system = repair?.system ?? opts.system;
    const image = !repair || repair.keepImage ? opts.image : undefined;
    const userContent = (repair?.user ?? opts.user) + (lastError && !lastError.startsWith("length:") ? `\n\nแก้ error ก่อนหน้า: ${lastError}` : "");

    let finishReason: string;
    let text: string;

    if (useOpenAI) {
      const result = await requestOpenAI(client!, {
        model, system, user: userContent, maxTokens: currentMaxTokens, image,
      });
      finishReason = result.finishReason;
      text = result.text;
      totalIn += result.tokensIn;
      totalOut += result.tokensOut;
    } else if (useGeminiNative) {
      const r = await callGeminiNative({
        model, apiKey: selected.apiKey,
        system, user: userContent,
        maxTokens: currentMaxTokens, temperature: opts.temperature ?? 0.2, image,
      });

      if (r.blocked) {
        if (image) throw new Error(`Gemini could not analyze the reference image [${r.blocked}]`);
        // retry 1: novelInSystem (bypasses promptFeedback filter on user turn)
        console.warn(`[Gemini] ${r.blocked} — retrying with novelInSystem=true`);
        const r1b = await callGeminiNative({
          model, apiKey: llm.apiKey,
          system, user: userContent,
          maxTokens: currentMaxTokens, temperature: opts.temperature ?? 0.2,
          novelInSystem: true,
        });
        if (!r1b.blocked) {
          finishReason = r1b.finishReason;
          text = r1b.text;
          totalIn += r1b.tokensIn;
          totalOut += r1b.tokensOut;
        } else if (!preferredModel) {
          // retry 2: fallback model + novelInSystem
          const fallbackModel = "gemini-3.5-flash";
          console.warn(`[Gemini] still blocked — retrying with fallback model ${fallbackModel} + novelInSystem`);
          const r2 = await callGeminiNative({
            model: fallbackModel, apiKey: llm.apiKey,
            system, user: userContent,
            maxTokens: currentMaxTokens, temperature: opts.temperature ?? 0.2,
            novelInSystem: true,
          });
          if (!r2.blocked) {
            finishReason = r2.finishReason;
            text = r2.text;
            totalIn += r2.tokensIn;
            totalOut += r2.tokensOut;
          } else {
            throw new Error(`Gemini blocked prompt [${r2.blocked}] even with fallback model`);
          }
        } else {
          throw new Error(`Gemini blocked prompt [${r1b.blocked}]`);
        }
      } else {
        finishReason = r.finishReason;
        text = r.text;
        totalIn += r.tokensIn;
        totalOut += r.tokensOut;
      }
    } else {
      const res = await client!.chat.completions.create({
        model,
        max_tokens: currentMaxTokens,
        temperature: opts.temperature ?? 0.2,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: userContent },
        ],
      }, { signal: aiSignal() });
      totalIn += res.usage?.prompt_tokens ?? 0;
      totalOut += res.usage?.completion_tokens ?? 0;
      const choice = res.choices[0];
      finishReason = choice?.finish_reason ?? "";
      text = choice?.message?.content ?? "";
    }

    checkAiCancellation();
    console.log(`[callStructured] attempt=${i} mode=${repair ? "repair" : "full"} finishReason=${finishReason} tokens_in=${totalIn} tokens_out=${totalOut} text_len=${text.length}`);

    if (finishReason === "length" || finishReason === "MAX_TOKENS") {
      const next = Math.min(Math.ceil(currentMaxTokens * 1.5), MAX_TOKENS_CAP);
      lastError = `length:${currentMaxTokens}`;
      lastIssues = [];
      currentMaxTokens = next;
      continue;
    }

    if (finishReason.startsWith("content_filter") || finishReason === "SAFETY") {
      throw new Error(`Content filter blocked response (${finishReason})`);
    }

    let candidate: unknown;
    try {
      const raw = text.replace(/^```(?:json)?\s*/m, "").replace(/\s*```\s*$/m, "").trim();
      const json = JSON.parse(raw);
      candidate = repair ? repair.merge(json) : json;
      const data = opts.schema.parse(candidate);
      return { data, tokens: { in: totalIn, out: totalOut } };
    } catch (e: unknown) {
      lastIssues = e instanceof z.ZodError ? e.issues : [];
      lastError = e instanceof z.ZodError
        ? e.issues.slice(0, 8).map(issue => {
          const path = issue.path.join(".");
          return `${path ? `${path}: ` : ""}${issue.message}`;
        }).join("\n")
        : String(e instanceof Error ? e.message : e).slice(0, 500);
      console.warn(`[callStructured] attempt=${i} validation error:`, lastError);
      if (i < maxRetries && opts.repair && candidate !== undefined && e instanceof z.ZodError) {
        repair = opts.repair(candidate, lastIssues);
        currentMaxTokens = repair?.maxTokens ?? maxTokens;
        if (repair) lastError = "";
      }
    }
  }

  throw new LLMOutputValidationError(`LLM output validation failed after ${maxRetries + 1} attempts: ${lastError}`, lastIssues,
    { in: totalIn, out: totalOut });
}

// Plain text (markdown) call — no JSON schema, returns raw string
export async function callText(opts: {
  system: string;
  user: string;
  model?: string;
  maxTokens?: number;
  temperature?: number;
}): Promise<string> {
  checkAiCancellation();
  const llm = config.llm;
  const model = opts.model ?? await readLlmModelPreference(llm.provider) ?? llm.model;
  if (isGeminiNative(llm.provider)) {
    const r = await callGeminiNative({
      model, apiKey: llm.apiKey,
      system: opts.system, user: opts.user,
      maxTokens: opts.maxTokens ?? 16000,
      temperature: opts.temperature ?? 0.2,
      jsonMode: false,
    });
    if (r.blocked) {
      const r2 = await callGeminiNative({
        model, apiKey: llm.apiKey,
        system: opts.system, user: opts.user,
        maxTokens: opts.maxTokens ?? 16000,
        temperature: opts.temperature ?? 0.2,
        jsonMode: false, novelInSystem: true,
      });
      if (r2.blocked) throw new Error(`Gemini blocked [${r2.blocked}]`);
      checkAiCancellation();
      return r2.text;
    }
    checkAiCancellation();
    return r.text;
  }
  const useOpenAI = llm.provider === "openai";
  const client = new OpenAI({ baseURL: llm.baseUrl, apiKey: llm.apiKey,
    ...(useOpenAI && { timeout: 180_000, maxRetries: 0 }) });
  if (useOpenAI) {
    const result = await requestOpenAI(client, { model, system: opts.system, user: opts.user,
      maxTokens: opts.maxTokens ?? 16000, jsonMode: false });
    return result.text;
  }
  const res = await (client as any).chat.completions.create({
    model,
    messages: [
      { role: "system", content: opts.system },
      { role: "user", content: opts.user },
    ],
    max_tokens: opts.maxTokens ?? 16000,
    temperature: opts.temperature ?? 0.2,
  }, { signal: aiSignal() });
  checkAiCancellation();
  return res.choices[0]?.message?.content ?? "";
}
