import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { callStructured, callText } from "../src/llm/client.js";
import { AiCancelledError, runAiWork } from "../src/llm/aiWork.js";

const { llm, readPreference } = vi.hoisted(() => ({
  readPreference: vi.fn(),
  llm: {
    provider: "openai",
    apiKey: "test-key",
    model: "default-model",
    baseUrl: "https://api.openai.com/v1",
    vision: { apiKey: "test-key", model: "default-model" },
  },
}));
vi.mock("../src/config/index.js", () => ({ config: { llm } }));
vi.mock("../src/services/llmSettings.service.js", () => ({ readLlmModelPreference: readPreference }));

const options = {
  system: "Write a short Thai drama scene.",
  user: "Write one spoken line.",
  schema: z.object({ dialogue: z.string().min(1) }),
  maxTokens: 1024,
};

function completed(text: string) {
  return Response.json({
    object: "response",
    status: "completed",
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }],
    usage: { input_tokens: 30, output_tokens: 10 },
  });
}

beforeEach(() => { llm.apiKey = "test-key"; readPreference.mockReset(); });
afterEach(() => vi.unstubAllGlobals());

describe("OpenAI Responses provider", () => {
  it("uses only the compact repair request and validates the merged candidate", async () => {
    const request = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(completed('{"dialogue":"","action":"locked"}'))
      .mockResolvedValueOnce(completed('{"line":"ไปกันเถอะ"}'));
    vi.stubGlobal("fetch", request);

    const result = await callStructured({ ...options, schema: options.schema.extend({ action: z.string() }),
      repair: (candidate, issues) => {
        expect(issues[0].path).toEqual(["dialogue"]);
        return { system: "Repair only the line.", user: "Replace the empty line.", maxTokens: 400,
          merge: response => ({ ...candidate as object, dialogue: (response as { line: string }).line }) };
      },
    });

    expect(result).toEqual({ data: { dialogue: "ไปกันเถอะ", action: "locked" }, tokens: { in: 60, out: 20 } });
    const retried = JSON.parse(String(request.mock.calls[1][1]?.body));
    expect(retried).toMatchObject({ instructions: "Repair only the line.", max_output_tokens: 400 });
    expect(retried.input).not.toContain(options.user);
  });
  it("uses the saved model for text, vision, and plain-text requests", async () => {
    const request = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(completed('{"dialogue":"ไปกันเถอะ"}'))
      .mockResolvedValueOnce(completed('{"dialogue":"ไปกันเถอะ"}'))
      .mockResolvedValueOnce(completed("Plain text"));
    vi.stubGlobal("fetch", request);
    readPreference.mockResolvedValue("gpt-6.2-sol");

    await callStructured(options);
    await callStructured({ ...options, image: { mimeType: "image/jpeg", data: "data" } });
    await expect(callText({ system: "Write a paragraph", user: "Continue" })).resolves.toBe("Plain text");
    const requests = request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(requests.map(item => item.model)).toEqual(["gpt-6.2-sol", "gpt-6.2-sol", "gpt-6.2-sol"]);
    expect(requests[1].input[0].content[1].type).toBe("input_image");
    expect(requests[2]).toMatchObject({ input: "Continue" });
    expect(requests[2]).not.toHaveProperty("text");
  });
  it("keeps the same image for a focused repair that still needs visual evidence", async () => {
    const request = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(completed('{"dialogue":""}'))
      .mockResolvedValueOnce(completed('{"line":"ไปกันเถอะ"}'));
    vi.stubGlobal("fetch", request);
    await callStructured({
      ...options, image: { mimeType: "image/jpeg", data: "/9j/dGVzdA==" },
      repair: () => ({ system: "Repair only the line.", user: "Use the attached reference.", maxTokens: 400,
        keepImage: true, merge: response => ({ dialogue: (response as { line: string }).line }) }),
    });
    const first = JSON.parse(String(request.mock.calls[0][1]?.body));
    const retried = JSON.parse(String(request.mock.calls[1][1]?.body));
    expect(retried.input[0].content[0].text).toContain("Use the attached reference.");
    expect(retried.input[0].content[1]).toEqual(first.input[0].content[1]);
    expect(retried.input[0].content[1].type).toBe("input_image");
  });
  it("uses the chosen model and retries a result that fails the app schema", async () => {
    const request = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(completed('{"dialogue":""}'))
      .mockResolvedValueOnce(completed('{"dialogue":"ไปกันเถอะ"}'));
    vi.stubGlobal("fetch", request);

    expect(await callStructured({ ...options, model: "override-model" })).toEqual({
      data: { dialogue: "ไปกันเถอะ" },
      tokens: { in: 60, out: 20 },
    });
    const [url, init] = request.mock.calls[0];
    expect(String(url)).toBe("https://api.openai.com/v1/responses");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      model: "override-model", input: `${options.user}\n\nReturn one valid JSON object only.`,
      max_output_tokens: 1024, store: false, text: { format: { type: "json_object" } },
    });
    expect(JSON.parse(String(request.mock.calls[1][1]?.body)).input).toContain("แก้ error ก่อนหน้า");
  });

  it("uses a larger output budget after a truncated response", async () => {
    const request = vi.fn<typeof globalThis.fetch>()
      .mockResolvedValueOnce(Response.json({
        object: "response", status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [],
      }))
      .mockResolvedValueOnce(completed('{"dialogue":"ไปกันเถอะ"}'));
    vi.stubGlobal("fetch", request);

    expect((await callStructured(options)).data.dialogue).toBe("ไปกันเถอะ");
    expect(JSON.parse(String(request.mock.calls[1][1]?.body)).max_output_tokens).toBe(1536);
  });

  it("aborts the in-flight provider request without retrying it", async () => {
    const controller = new AbortController();
    let notifyStarted!: () => void;
    const started = new Promise<void>(resolve => { notifyStarted = resolve; });
    const request = vi.fn<typeof globalThis.fetch>().mockImplementation(async (_, init) => {
      const signal = init!.signal!;
      return new Promise<Response>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        notifyStarted();
      });
    });
    vi.stubGlobal("fetch", request);
    const gen = runAiWork(controller.signal, () => callStructured(options));
    const rejected = expect(gen).rejects.toBeInstanceOf(AiCancelledError);
    await started;
    controller.abort(new AiCancelledError());
    await rejected;
    expect(request).toHaveBeenCalledOnce();
  });

  it("stops on a model refusal and does not send the input to another provider", async () => {
    const request = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
      object: "response", status: "completed",
      output: [{ type: "message", role: "assistant", content: [{ type: "refusal", refusal: "Unable to process." }] }],
    }));
    vi.stubGlobal("fetch", request);
    await expect(callStructured(options)).rejects.toMatchObject({ status: 422 });
    expect(request).toHaveBeenCalledOnce();
  });

  it("returns a setup error before making a request when the OpenAI key is missing", async () => {
    const request = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal("fetch", request);
    llm.apiKey = "";
    await expect(callStructured(options)).rejects.toThrow("OPENAI_API_KEY");
    expect(request).not.toHaveBeenCalled();
  });

  it("reports authentication failure without exposing the upstream key error", async () => {
    const request = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({
      error: { message: "Private upstream credential detail", code: "invalid_api_key" },
    }, { status: 401 }));
    vi.stubGlobal("fetch", request);
    await expect(callStructured(options)).rejects.toMatchObject({
      status: 401,
      message: "OpenAI API Key ใช้ไม่ได้ กรุณาตรวจค่าที่เซิร์ฟเวอร์",
    });
    expect(request).toHaveBeenCalledOnce();
  });
});
