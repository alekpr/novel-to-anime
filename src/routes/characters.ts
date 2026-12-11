import { FastifyInstance } from "fastify";
import { createReadStream } from "node:fs";
import { mkdir, rename, rm, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { config } from "../config/index.js";
import { callStructured, LLMOutputValidationError } from "../llm/client.js";
import { checkAiCancellation } from "../llm/aiWork.js";
import { Character } from "../models/Character.js";
import { Project } from "../models/Project.js";
import { Episode } from "../models/Episode.js";
import { supportedReferenceAudio, MAX_REFERENCE_AUDIO_BYTES } from "../utils/videoClipInputs.js";
import { isObjectIdOrHexString, type Types } from "mongoose";
import { CharacterMergeError, mergeCharactersInBible } from "../services/characterMerge.service.js";
import { ProjectActivityError, withProjectActivity } from "../services/projectLifecycle.service.js";
import { characterReferenceSheet } from "../templates/referenceSheet.js";

const audioDir = (charId: string) => path.join(config.dataDir, "assets", "audio-ref", charId);
const audioPath = (charId: string, ext: string) => path.join(audioDir(charId), `ref.${ext}`);

type Faction = { name: string; description: string; costumeDescription: string; costumePrompt: string };
type CastAppearance = { name: string; role?: string; appearanceBlock?: string };
type CharacterAppearance = CastAppearance & {
  _id: Types.ObjectId;
  projectId: Types.ObjectId;
  updatedAt?: Date;
  status?: string;
  age?: string;
  personality?: string;
  aliases?: string[];
  episodes?: number[];
  firstAppearanceEp?: number;
  appearance?: { hair?: string; skin?: string; eyes?: string; build?: string; distinguishing?: string; defaultOutfit?: string };
  referenceWardrobe?: string;
  outfits?: { name?: string; description?: string; outfitPrompt?: string }[];
};
const NewOutfit = z.object({
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().min(1).max(2500),
  outfitPrompt: z.string().trim().max(2500).optional(),
}).strict();

function normalizedOutfitName(name: string) {
  return name.trim().normalize("NFC").toLowerCase();
}

function wardrobeSignature(text: string, appearance = "") {
  const normalizedText = text.trim().normalize("NFKC").toLowerCase();
  const normalizedAppearance = appearance.trim().normalize("NFKC").toLowerCase();
  return (normalizedAppearance && normalizedText.startsWith(normalizedAppearance)
    ? normalizedText.slice(normalizedAppearance.length) : normalizedText)
    .replace(/^[\s\p{P}]*(?:wears?\b|wearing\b)?/u, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim()
    .replace(/^(?:a|an|the) /, "");
}

function buildCharacterContext(char: any, factions: Faction[]) {
  const ap = char.appearance ?? {};
  const distinguishing = ap.distinguishing ?? "";

  const matchedFaction = factions.find(f =>
    distinguishing.includes(f.name) ||
    (char.personality ?? "").includes(f.name) ||
    (char.aliases ?? []).some((a: string) => a.includes(f.name))
  );

  // ถ้า costumePrompt ยาวมาก (character sheet style) — ดึงแค่ส่วน wearing...
  const extractWearingPart = (prompt: string) => {
    // ตัดทุกอย่างหลัง wearing ... จนถึงจุดที่เป็น instruction (Preserve/Neutral/plain/white background)
    const wearingMatch = prompt.match(/(?:The character wears?|wearing)\s+(.+?)(?:\s*\.\s*(?:Preserve|Neutral|plain|No weapons|white background)|$)/is);
    if (wearingMatch) return wearingMatch[1].trim().replace(/[.]+$/, '');
    // fallback: เอาแค่  200 ตัวอักษรแรก
    return prompt.slice(0, 200).replace(/[.]+$/, '');
  };

  const rawFactionOutfit = matchedFaction?.costumePrompt ? extractWearingPart(matchedFaction.costumePrompt) : "";
  const factionOutfitHint = rawFactionOutfit ? `wearing ${rawFactionOutfit}` : "";

  const factionContext = matchedFaction
    ? `FACTION: ${matchedFaction.name}\nCostume description (Thai): ${matchedFaction.costumeDescription || "(none)"}\nOutfit to use (English, outfit only): ${factionOutfitHint || "(see costumeDescription)"}`
    : factions.length > 0
      ? `Known factions:\n${factions.map(f => `- ${f.name}`).join("\n")}`
      : "";

  return {
    ap,
    distinguishing,
    matchedFaction,
    factionContext,
    factionOutfitHint,
    defaultOutfit: char.outfits?.[0]?.description ?? ap.defaultOutfit ?? matchedFaction?.costumeDescription ?? "(use faction costume if applicable)",
  };
}

export async function characterRoutes(app: FastifyInstance) {
  app.addContentTypeParser(/^multipart\/form-data\b/i, { parseAs: "buffer", bodyLimit: MAX_REFERENCE_AUDIO_BYTES + 1_000 }, (_req, body, done) => done(null, body));

  app.get("/projects/:id/characters", async (req) => {
    const { id } = req.params as { id: string };
    return Character.find({ projectId: id, status: { $ne: "merged" } }).sort({ name: 1 });
  });

  app.post("/projects/:id/characters/merge", async (req, reply) => {
    const { id } = req.params as { id: string };
    const objectId = z.string().refine(isObjectIdOrHexString).transform(value => value.toLowerCase());
    const input = z.object({ sourceId: objectId, targetId: objectId }).strict().safeParse(req.body);
    if (!isObjectIdOrHexString(id)) return reply.code(404).send({ error: "ไม่พบโปรเจกต์" });
    if (!input.success) return reply.code(400).send({ error: "เลือกตัวละครที่จะรวมและรายการหลัก" });
    try {
      return await mergeCharactersInBible(id.toLowerCase(), input.data.sourceId, input.data.targetId);
    } catch (error) {
      if (error instanceof CharacterMergeError || error instanceof ProjectActivityError) return reply.code(error.statusCode).send({ error: error.message });
      throw error;
    }
  });

  app.get("/characters/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const c = await Character.findById(id);
    if (!c) return reply.code(404).send({ error: "Not found" });
    return c;
  });

  app.post("/characters/:id/analyze-performance", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isObjectIdOrHexString(id)) return reply.code(404).send({ error: "ไม่พบตัวละคร" });
    const character = await Character.findOne({ _id: id, status: { $ne: "merged" } }).lean();
    if (!character) return reply.code(404).send({ error: "ไม่พบตัวละคร" });
    const episodes = await Episode.find({ projectId: character.projectId }).sort({ number: 1 })
      .select("number title paragraphs").lean();
    const names = [character.name, ...(character.aliases ?? [])].filter((name): name is string => typeof name === "string" && !!name.trim());
    const excerpts = episodes.flatMap(episode => {
      const paragraphs = episode.paragraphs ?? [];
      const selected = new Set<number>();
      paragraphs.forEach((paragraph, index) => {
        if (names.some(name => paragraph.text?.includes(name))) {
          for (let i = Math.max(0, index - 2); i <= Math.min(paragraphs.length - 1, index + 2); i++) selected.add(i);
        }
      });
      return [...selected].sort((a, b) => a - b).map(index => `EP${episode.number} ${episode.title}: ${paragraphs[index].text ?? ""}`);
    });
    const source = excerpts.join("\n\n").slice(0, 60000);
    if (!source.trim()) return reply.code(422).send({ error: "ไม่พบชื่อตัวละครในบทที่นำเข้า จึงยังวิเคราะห์จากบทไม่ได้" });
    const resultSchema = z.object({
      personality: z.string().default(""), performanceStyle: z.string().default(""),
      pace: z.string().default(""), defaultEmotion: z.string().default(""),
      speechHabits: z.array(z.string()).default([]),
    });
    const { data } = await callStructured({
      system: "วิเคราะห์ตัวละครจากบทภาษาไทย ตอบ JSON เท่านั้น ใช้หลักฐานจากบท แยกข้ออนุมานอย่างชัดเจน ไม่แต่งข้อเท็จจริง ให้แนวทางการแสดงและจังหวะพูดที่นำไปใช้ได้จริง หากหลักฐานไม่พอให้เว้นช่องนั้นว่าง บุคลิกเป็นแนวโน้มพื้นฐานที่ปรับตามสถานการณ์ ไม่กำหนดอารมณ์เหมือนกันทุกซีน",
      user: JSON.stringify({ character: { name: character.name, aliases: character.aliases, personality: character.personality, performanceStyle: character.performanceStyle, voice: character.voice }, source, output: { personality: "นิสัยและแรงจูงใจ", performanceStyle: "สีหน้า ท่าทาง และวิธีแสดงออก", pace: "จังหวะการพูด", defaultEmotion: "น้ำเสียงพื้นฐาน", speechHabits: ["ลักษณะการพูด"] } }),
      schema: resultSchema, temperature: 0.2,
    });
    checkAiCancellation();
    const fields: [string, string | string[]][] = [
      ["personality", data.personality.trim()], ["performanceStyle", data.performanceStyle.trim()],
      ["voice.pace", data.pace.trim()], ["voice.defaultEmotion", data.defaultEmotion.trim()],
      ["voice.speechHabits", data.speechHabits.map(value => value.trim()).filter(Boolean)],
    ];
    const updated: string[] = [];
    for (const [field, value] of fields) {
      if (!value.length) continue;
      const empty = Array.isArray(value) ? [{ [field]: { $exists: false } }, { [field]: null }, { [field]: { $size: 0 } }]
        : [{ [field]: { $exists: false } }, { [field]: null }, { [field]: /^\s*$/ }];
      const result = await Character.updateOne({ _id: id, status: { $ne: "merged" }, $or: empty }, { $set: { [field]: value } });
      if (result.modifiedCount) updated.push(field);
    }
    return { updated, character: await Character.findById(id) };
  });

  app.post("/characters/:id/analyze-visual-personality", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isObjectIdOrHexString(id)) return reply.code(404).send({ error: "ไม่พบตัวละคร" });
    const character = await Character.findOne({ _id: id, status: { $ne: "merged" } }).lean<CharacterAppearance & {
      performanceStyle?: string; appearance?: NonNullable<CharacterAppearance["appearance"]> & { inferredFields?: string[] };
    }>();
    if (!character) return reply.code(404).send({ error: "ไม่พบตัวละคร" });
    if (!character.personality?.trim()) return reply.code(400).send({ error: "กรุณาใส่นิสัยและแรงจูงใจก่อน" });
    const input = z.object({ episodeNumber: z.number().int().positive().optional() }).safeParse(req.body ?? {});
    if (!input.success) return reply.code(400).send({ error: "เลขตอนไม่ถูกต้อง" });
    try {
      return await withProjectActivity(String(character.projectId), async () => {
        const [project, episode] = await Promise.all([
          Project.findById(character.projectId).select("title genre language styleGuide.artStyle factions +storySource.text").lean(),
          Episode.findOne({ projectId: character.projectId, ...(input.data.episodeNumber && { number: input.data.episodeNumber }) })
            .sort({ number: 1 }).select("number title summary paragraphs.text").lean(),
        ]);
        const names = [character.name, ...(character.aliases ?? [])].filter(Boolean);
        const paragraphs = episode?.paragraphs ?? [];
        const relevant = new Set<number>();
        paragraphs.forEach((paragraph, index) => {
          if (names.some(name => paragraph.text?.includes(name))) {
            for (let i = Math.max(0, index - 1); i <= Math.min(paragraphs.length - 1, index + 1); i++) relevant.add(i);
          }
        });
        const storyExcerpts = [...relevant].sort((a, b) => a - b).map(i => paragraphs[i].text).filter(Boolean).join("\n").slice(0, 12000);
        const fields = ["hair", "skin", "eyes", "build"] as const;
        const inferred = character.appearance?.inferredFields ?? [];
        const locked = Object.fromEntries(fields.filter(field => character.appearance?.[field]?.trim() && !inferred.includes(field))
          .map(field => [field, character.appearance?.[field]]));
        const schema = z.object({
          appearance: z.object({ hair: z.string(), skin: z.string(), eyes: z.string(), build: z.string() }),
          appearanceBlock: z.string().trim().min(1), visualPersonality: z.string().trim().min(1), visualWardrobe: z.string().trim().min(1),
        });
        const { data } = await callStructured({
          system: "Design a live-action character reference from personality and the supplied story. Return JSON only. Ground the character and clothing in the story's era, location, culture, genre, role, scenes and established costume; use plausible context-appropriate clothing when evidence is limited. Do not invent story facts or assume a historical style based on genre alone. Keep established identity, age, appearance, distinctive traits and existing outfits; locked appearance fields are facts and must never be changed. Personality suggests subtle expression and presence, not physical stereotypes. Provide concise Thai appearance descriptions for hair, skin, eyes and build, a concise English appearanceBlock matching locked and suggested appearance with no clothing, visualPersonality in English describing subtle expression and presence, and visualWardrobe in English as a concise clothing suggestion consistent with the story and existing outfits. Do not describe a grid, pose or camera.",
          user: JSON.stringify({ story: { title: project?.title, genre: project?.genre, artStyle: project?.styleGuide?.artStyle,
              source: project?.storySource?.text?.slice(0, 6000), factions: project?.factions,
              episode: episode && { number: episode.number, title: episode.title, summary: episode.summary, excerpts: storyExcerpts } },
            name: character.name, role: character.role, age: character.age, personality: character.personality,
            performanceStyle: character.performanceStyle, lockedAppearance: locked, currentAppearance: character.appearance,
            existingAppearanceBlock: character.appearanceBlock, outfits: character.outfits?.map(outfit => ({ name: outfit.name, description: outfit.description })) }),
          schema, temperature: 0.3,
        });
        const set: Record<string, unknown> = { visualPersonality: data.visualPersonality, visualWardrobe: data.visualWardrobe };
        const newInferred = new Set(inferred);
        let appearanceChanged = false;
        for (const field of fields) {
          if (locked[field] || !data.appearance[field].trim()) continue;
          set[`appearance.${field}`] = data.appearance[field].trim();
          newInferred.add(field);
          appearanceChanged = true;
        }
        if (appearanceChanged || !character.appearanceBlock?.trim()) set.appearanceBlock = data.appearanceBlock;
        set["appearance.inferredFields"] = [...newInferred];
        checkAiCancellation();
        const updated = await Character.findOneAndUpdate(
          { _id: id, status: { $ne: "merged" }, updatedAt: character.updatedAt },
          { $set: set, $inc: { version: 1 } }, { new: true, runValidators: true },
        );
        if (!updated) return reply.code(409).send({ error: "ข้อมูลตัวละครเปลี่ยนระหว่างวิเคราะห์ กรุณาลองอีกครั้ง" });
        return updated;
      });
    } catch (error) {
      if (error instanceof ProjectActivityError) return reply.code(error.statusCode).send({ error: error.message });
      throw error;
    }
  });

  app.patch("/characters/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const c = await Character.findOneAndUpdate({ _id: id, status: { $ne: "merged" } }, req.body as object, { new: true });
    if (!c) return reply.code(404).send({ error: "Not found" });
    return c;
  });

  app.post("/characters/:id/outfits", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isObjectIdOrHexString(id)) return reply.code(404).send({ error: "ไม่พบตัวละคร" });
    const input = NewOutfit.safeParse(req.body);
    if (!input.success) return reply.code(400).send({ error: "กรอกชื่อและรายละเอียดชุดให้ครบ" });
    const current = await Character.findById(id)
      .select("projectId name status updatedAt outfits.name referenceWardrobe appearance.defaultOutfit appearanceBlock characterSheetPrompt")
      .lean<{ projectId: Types.ObjectId; status: string; updatedAt?: Date; name: string; outfits?: { name?: string }[];
        referenceWardrobe?: string; appearance?: { defaultOutfit?: string }; appearanceBlock?: string; characterSheetPrompt?: string }>();
    if (!current || current.status === "merged") return reply.code(404).send({ error: "ไม่พบตัวละครที่เพิ่มชุดได้" });
    const { name, description, outfitPrompt } = input.data;
    try {
      return await withProjectActivity(String(current.projectId), async () => {
        const outfits = current.outfits ?? [];
        if (outfits.some(outfit => normalizedOutfitName(outfit.name ?? "") === normalizedOutfitName(name))) {
          return reply.code(409).send({ error: "ตัวละครนี้มีชุดชื่อนี้แล้ว กรุณาใช้ชื่ออื่น" });
        }
        const addition = [];
        if (!outfits.length) {
          const prior = current.referenceWardrobe || current.appearance?.defaultOutfit || "";
          addition.push({
            name: normalizedOutfitName(name) === "ชุดเดิม" ? "ชุดหลักเดิม" : "ชุดเดิม",
            description: prior, outfitPrompt: current.referenceWardrobe || "", outfitSheetPrompt: current.characterSheetPrompt,
            usesBaseReference: true,
          });
        }
        addition.push({
          name, description, outfitPrompt,
          ...(outfitPrompt && { outfitSheetPrompt: characterReferenceSheet(current.name, current.appearanceBlock ?? "", outfitPrompt) }),
        });
        const saved = await Character.findOneAndUpdate(
          { _id: id, status: { $ne: "merged" }, updatedAt: current.updatedAt ?? { $exists: false } },
          { $push: { outfits: { $each: addition } }, $inc: { version: 1 } },
          { new: true, runValidators: true },
        );
        if (!saved) return reply.code(409).send({ error: "ตัวละครเพิ่งถูกแก้ไข กรุณาลองเพิ่มชุดอีกครั้ง" });
        return reply.code(201).send(saved);
      });
    } catch (error) {
      if (error instanceof ProjectActivityError) return reply.code(error.statusCode).send({ error: error.message });
      throw error;
    }
  });

  // Approve + lock appearanceBlock
  app.post("/characters/:id/approve", async (req, reply) => {
    const { id } = req.params as { id: string };
    const c = await Character.findOneAndUpdate(
      { _id: id, status: { $ne: "merged" } },
      { $set: { status: "approved", needsReview: false }, $inc: { version: 1 } },
      { new: true }
    );
    if (!c) return reply.code(404).send({ error: "Not found" });
    return c;
  });

  // Delete (เฉพาะ draft หรือ needsReview)
  app.delete("/characters/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const c = await Character.findById(id);
    if (!c) return reply.code(404).send({ error: "Not found" });
    if (c.status === "merged" || (c.status === "approved" && !c.needsReview)) {
      return reply.code(400).send({ error: "Cannot delete approved character" });
    }
    await Character.findByIdAndDelete(id);
    return { deleted: true };
  });

  // Generate outfitPrompt + outfitSheetPrompt สำหรับ outfit ที่ยังไม่มี prompt
  app.post("/characters/:id/generate-outfit-prompts", async (req, reply) => {
    const { id } = req.params as { id: string };
    const char = await Character.findById(id).lean() as any;
    if (!char) return reply.code(404).send({ error: "Not found" });

    const outfits: Array<{ name: string; description: string; outfitPrompt?: string; outfitSheetPrompt?: string }> = char.outfits ?? [];
    const missing = outfits.filter((o) => !o.outfitPrompt || !o.outfitSheetPrompt);
    if (missing.length === 0) return { updated: 0 };

    const OutfitPromptsResult = z.object({
      outfits: z.array(z.object({
        name: z.string(),
        outfitPrompt: z.string(),
        outfitSheetPrompt: z.string(),
      })),
    });

    const { data } = await callStructured({
      system: "You are an anime character designer. Generate English image prompts for character outfits. All prompts must be complete and self-contained, ready to use directly in an image generator.",
      user: `Character: ${char.name}
Base appearance (no outfit): ${char.appearanceBlock ?? ""}

Generate TWO prompts for each outfit:
1. outfitPrompt — for video/scene use: "[base appearance] wearing [outfit details: color, material, style, accessories]"
2. outfitSheetPrompt — for character sheet (turnaround + expressions): "anime character sheet, multiple views, front/side/back, [base appearance] wearing [outfit details], white background, reference sheet style"

Outfits to generate:
${missing.map((o) => `- name: "${o.name}"\n  description: "${o.description}"`).join("\n")}

Return JSON: { "outfits": [{ "name": "outfit name", "outfitPrompt": "...", "outfitSheetPrompt": "..." }] }`,
      schema: OutfitPromptsResult,
      temperature: 0.3,
    });

    const updatedChar = await Character.findById(id);
    if (!updatedChar) return reply.code(404).send({ error: "Not found" });

    for (const generated of data.outfits) {
      const idx = (updatedChar.outfits as any[]).findIndex(
        (o: any) => o.name.toLowerCase().trim() === generated.name.toLowerCase().trim()
      );
      if (idx !== -1) {
        await Character.findByIdAndUpdate(id, {
          $set: {
            [`outfits.${idx}.outfitPrompt`]: generated.outfitPrompt,
            [`outfits.${idx}.outfitSheetPrompt`]: generated.outfitSheetPrompt,
          },
        });
      }
    }

    const result = await Character.findById(id).lean();
    return { updated: data.outfits.length, character: result };
  });

  // Fix unknown fields in existing character (clean up old data)
  app.post("/characters/:id/fix-unknown", async (req, reply) => {
    const { id } = req.params as { id: string };
    const char = await Character.findById(id).lean() as any;
    if (!char) return reply.code(404).send({ error: "Not found" });

    const UNKNOWN = /^unknown$/i;
    const ap = char.appearance ?? {};
    const apFields = ["hair", "skin", "eyes", "build", "defaultOutfit"];
    const inferred = new Set<string>(ap.inferredFields ?? []);
    const apSet: Record<string, string> = {};
    for (const f of apFields) {
      if (UNKNOWN.test(ap[f] ?? "")) { apSet[`appearance.${f}`] = ""; inferred.add(f); }
    }
    apSet["appearance.inferredFields"] = JSON.stringify([...inferred]) as any;

    const voice = char.voice ?? {};
    const voiceFields = ["gender", "ageRange", "pitch", "timbre", "pace", "accent", "defaultEmotion"];
    const voiceSet: Record<string, string> = {};
    for (const f of voiceFields) {
      if (UNKNOWN.test(voice[f] ?? "")) voiceSet[`voice.${f}`] = "";
    }

    const ageSet = UNKNOWN.test(char.age ?? "") ? { age: "" } : {};

    const $set = { ...apSet, ...voiceSet, ...ageSet,
      "appearance.inferredFields": [...inferred] };

    const updated = await Character.findByIdAndUpdate(id, { $set }, { new: true });
    return updated;
  });

  // Audio Reference — upload, serve, delete
  app.post("/characters/:id/audio-reference", {
    bodyLimit: MAX_REFERENCE_AUDIO_BYTES + 1_000,
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const char = await Character.findById(id);
    if (!char) return reply.code(404).send({ error: "Not found" });
    if (!Buffer.isBuffer(req.body)) return reply.code(400).send({ error: "กรุณาแนบไฟล์เสียง" });
    let form: FormData;
    try {
      form = await new Response(new Uint8Array(req.body as Buffer), { headers: { "Content-Type": req.headers["content-type"] ?? "" } }).formData();
    } catch {
      return reply.code(400).send({ error: "อ่านไฟล์เสียงไม่สำเร็จ" });
    }
    const file = form.get("audio");
    if (!file || typeof file === "string") return reply.code(400).send({ error: "กรุณาแนบไฟล์เสียงในฟิลด์ audio" });
    if (!supportedReferenceAudio(file.name, file.size)) return reply.code(422).send({ error: "ใช้ไฟล์ MP3, WAV, M4A, AAC, OGG หรือ FLAC ขนาดไม่เกิน 20 MB" });
    const ext = file.name.split(".").pop()!.toLowerCase();
    const dest = audioPath(id, ext);
    const partial = dest + ".partial";
    try {
      await mkdir(audioDir(id), { recursive: true });
      // ลบไฟล์เก่าทุก ext ก่อน
      for (const e of ["mp3","wav","m4a","aac","ogg","flac"]) {
        await unlink(audioPath(id, e)).catch(() => {});
      }
      const buf = Buffer.from(await file.arrayBuffer());
      const { writeFile } = await import("node:fs/promises");
      await writeFile(partial, buf);
      await rename(partial, dest);
    } catch {
      await rm(partial, { force: true }).catch(() => {});
      return reply.code(500).send({ error: "บันทึกไฟล์เสียงไม่สำเร็จ" });
    }
    const ref = `audio-ref/${id}/ref.${ext}`;
    await Character.findByIdAndUpdate(id, { $set: { "voice.audioReference": ref } });
    return { audioReference: ref };
  });

  app.get("/characters/:id/audio-reference", async (req, reply) => {
    const { id } = req.params as { id: string };
    const char = await Character.findById(id).select("voice").lean() as any;
    if (!char?.voice?.audioReference) return reply.code(404).send({ error: "ไม่พบไฟล์เสียงอ้างอิง" });
    const file = path.join(config.dataDir, "assets", char.voice.audioReference);
    try {
      const { size } = await stat(file);
      const ext = path.extname(file).slice(1).toLowerCase();
      const mime: Record<string, string> = { mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", flac: "audio/flac" };
      return reply.header("Content-Type", mime[ext] ?? "audio/mpeg").header("Content-Length", size).send(createReadStream(file));
    } catch {
      return reply.code(404).send({ error: "ไม่พบไฟล์เสียงอ้างอิง" });
    }
  });

  app.delete("/characters/:id/audio-reference", async (req, reply) => {
    const { id } = req.params as { id: string };
    const char = await Character.findById(id).select("voice").lean() as any;
    if (!char?.voice?.audioReference) return reply.code(404).send({ error: "ไม่พบไฟล์เสียงอ้างอิง" });
    const file = path.join(config.dataDir, "assets", char.voice.audioReference);
    await rm(file, { force: true }).catch(() => {});
    await Character.findByIdAndUpdate(id, { $unset: { "voice.audioReference": "" } });
    return { deleted: true };
  });

  // Regenerate (ระบุ field ที่ต้องการ — ตอนนี้ reset เป็น draft ให้ S1 รันใหม่)
  app.post("/characters/:id/regenerate", async (req, reply) => {
    const { id } = req.params as { id: string };
    const c = await Character.findByIdAndUpdate(
      id,
      { $set: { status: "draft", needsReview: true } },
      { new: true }
    );
    if (!c) return reply.code(404).send({ error: "Not found" });
    return c;
  });

  // Reset appearanceBlock + characterSheetPrompt จาก appearance fields + faction context
  app.post("/characters/:id/reset-appearance", async (req, reply) => {
    const { id } = req.params as { id: string };
    const char = await Character.findById(id).lean() as any;
    if (!char) return reply.code(404).send({ error: "Not found" });

    const project = await Project.findById(char.projectId).lean() as any;
    const factions: Faction[] = project?.factions ?? [];
    const { ap, distinguishing, matchedFaction, factionContext, factionOutfitHint } = buildCharacterContext(char, factions);

    const ResetResult = z.object({
      appearanceBlock: z.string(),
      characterSheetPrompt: z.string(),
      outfitPrompt: z.string(),
      appearance: z.object({
        hair: z.string().default(""),
        skin: z.string().default(""),
        eyes: z.string().default(""),
        build: z.string().default(""),
      }).default({}),
    });

    const outfitInstruction = factionOutfitHint || "wearing appropriate cultivation sect outfit";

    const { data } = await callStructured({
      system: "You are an anime character designer. STRICT RULES: (1) appearanceBlock = face/hair/skin/build ONLY, no outfit words. (2) characterSheetPrompt must be ONE clean sentence. (3) NEVER invent scars/eyepatches/unique features unless stated. (4) NEVER output 'unknown'.",
      user: `Character: ${char.name} (${char.role})
Personality: ${char.personality || "unspecified"}
Distinguishing: ${distinguishing || "(none stated)"}
${factionContext ? `\n${factionContext}` : ""}

Generate:
1. appearance — { hair, skin, eyes, build } each as a short English descriptor (e.g. "short black hair", "fair skin", "dark eyes", "lean build")
2. appearanceBlock — combine appearance into one line: "[hair], [eyes], [skin], [build]" — NO outfit
3. outfitPrompt — "[appearanceBlock] ${outfitInstruction}"
4. characterSheetPrompt — "anime character sheet, multiple views, front/side/back, [appearanceBlock] ${outfitInstruction}, white background, reference sheet style, full body"

Return JSON: { "appearance": { "hair": "...", "skin": "...", "eyes": "...", "build": "..." }, "appearanceBlock": "...", "characterSheetPrompt": "...", "outfitPrompt": "..." }`,
      schema: ResetResult,
      temperature: 0.2,
    });

    const updateSet: Record<string, unknown> = {
      appearanceBlock: data.appearanceBlock,
      characterSheetPrompt: data.characterSheetPrompt,
      "appearance.hair": data.appearance?.hair || ap.hair || "",
      "appearance.skin": data.appearance?.skin || ap.skin || "",
      "appearance.eyes": data.appearance?.eyes || ap.eyes || "",
      "appearance.build": data.appearance?.build || ap.build || "",
      "appearance.inferredFields": [...new Set([
        ...(ap.inferredFields ?? []),
        ...(["hair","skin","eyes","build"] as const).filter(f => !ap[f] && !(data.appearance as any)?.[f]),
      ])],
    };
    if (char.outfits?.length > 0) {
      updateSet["outfits.0.outfitPrompt"] = data.outfitPrompt;
      updateSet["outfits.0.outfitSheetPrompt"] = data.characterSheetPrompt;
      const updated = await Character.findByIdAndUpdate(id, {
        $set: updateSet, $unset: { referenceWardrobe: "", "outfits.0.referenceAppearance": "" },
      }, { new: true });
      return updated;
    } else if (matchedFaction) {
      const updated = await Character.findByIdAndUpdate(id, {
        $set: updateSet,
        $unset: { referenceWardrobe: "" },
        $push: { outfits: {
          name: `ชุด${matchedFaction.name}`,
          description: matchedFaction.costumeDescription || matchedFaction.name,
          outfitPrompt: data.outfitPrompt,
          outfitSheetPrompt: data.characterSheetPrompt,
          usedInScenes: [],
        }},
      }, { new: true });
      return updated;
    }
    const updated = await Character.findByIdAndUpdate(id, {
      $set: updateSet, $unset: { referenceWardrobe: "" },
    }, { new: true });
    return updated;
  });

  app.post("/characters/:id/regenerate-voice-prompt", async (req, reply) => {
    const { id } = req.params as { id: string };
    const char = await Character.findById(id).lean() as any;
    if (!char) return reply.code(404).send({ error: "Not found" });

    const sampleLines: string[] = char.voice?.sampleLines ?? [];
    const speechHabits: string[] = char.voice?.speechHabits ?? [];
    const defaultEmotion: string = char.voice?.defaultEmotion || "neutral";

    const VoiceResult = z.object({
      voicePrompt: z.string(),
      audioLines: z.array(z.object({ tag: z.string(), line: z.string() })).min(3).max(5),
    });

    const { data } = await callStructured({
      system: "You are a Thai voice actor director. Generate character dialogue lines with emotion tags for TTS systems like ElevenLabs or Fish Audio.",
      user: `Character: ${char.name} (${char.role})
Personality: ${char.personality || "unspecified"}
Age: ${char.age || "unspecified"}
Default emotion: ${defaultEmotion}
Speech habits: ${speechHabits.join(", ") || "none"}
Existing sample lines: ${sampleLines.join(" / ") || "none"}

Generate:
1. voicePrompt — one short Thai sentence describing this character's voice style (e.g. "เสียงหนักแน่น พูดช้า สำเนียงสุภาพ")
2. audioLines — 3-5 dialogue lines IN THAI that this character would naturally say, each with an emotion tag
   - tag: one of [neutral] [happy] [sad] [angry] [calm] [excited] [fearful] [serious] [gentle] [cold]
   - line: a natural Thai sentence ≤ 15 seconds when spoken aloud
   - Vary the emotions to showcase the character's range
   - Use speech habits if any

Return JSON: { "voicePrompt": "...", "audioLines": [{ "tag": "[calm]", "line": "..." }, ...] }`,
      schema: VoiceResult,
      temperature: 0.7,
    });

    const updated = await Character.findByIdAndUpdate(
      id,
      { $set: { "voice.voicePrompt": data.voicePrompt, "voice.audioLines": data.audioLines } },
      { new: true }
    );
    return updated;
  });

  app.post("/characters/:id/regenerate-appearance", async (req, reply) => {
    const { id } = req.params as { id: string };
    if (!isObjectIdOrHexString(id)) return reply.code(404).send({ error: "ไม่พบตัวละคร" });
    const input = z.object({ episodeNumber: z.number().int().positive().optional() }).safeParse(req.body ?? {});
    if (!input.success) return reply.code(400).send({ error: "เลขตอนไม่ถูกต้อง" });
    const char = await Character.findById(id).lean<CharacterAppearance>();
    if (!char || char.status === "merged") return reply.code(404).send({ error: "ไม่พบตัวละคร" });

    try {
      return await withProjectActivity(String(char.projectId), async () => {
        const { episodeNumber } = input.data;
        const knownEpisodes = char.episodes ?? [];
        const relevantEpisode = episodeNumber && (!knownEpisodes.length || knownEpisodes.includes(episodeNumber))
          ? episodeNumber : char.firstAppearanceEp ?? knownEpisodes[0];
        const [project, episode, others] = await Promise.all([
          Project.findById(char.projectId).select("title language genre styleGuide.artStyle factions +storySource.text").lean(),
          Episode.findOne({ projectId: char.projectId, ...(relevantEpisode && { number: relevantEpisode }) })
            .sort({ number: 1 }).select("number title summary paragraphs.text").lean(),
          Character.find({ projectId: char.projectId, _id: { $ne: char._id }, status: { $ne: "merged" } })
            .select("name role appearanceBlock").limit(15).lean<CastAppearance[]>(),
        ]);
        if (!project) return reply.code(404).send({ error: "ไม่พบโปรเจกต์" });

        const { matchedFaction } = buildCharacterContext(char, project.factions ?? []);
        const ap = char.appearance ?? {};
        const outfits = char.outfits ?? [];
        const knownWardrobes = [
          char.referenceWardrobe, ap.defaultOutfit,
          ...outfits.flatMap(outfit => [outfit.name, outfit.description, outfit.outfitPrompt]),
        ].filter((value): value is string => !!value?.trim());
        const existing = new Set(knownWardrobes.map(text => wardrobeSignature(text, char.appearanceBlock)).filter(Boolean));
        const uniqueWardrobe = (text: string) => {
          const signature = wardrobeSignature(text);
          return !!signature && !existing.has(signature);
        };
        const response = z.object({
          appearanceBlock: z.string().trim().min(1).max(500),
          wardrobe: z.string().trim().min(1).max(700).refine(uniqueWardrobe, "Describe a visually different outfit in English."),
          wardrobeDescription: z.string().trim().min(1).max(500).refine(uniqueWardrobe, "Describe the new outfit in Thai without repeating the original."),
        });
        const paragraphs = (episode?.paragraphs ?? []).flatMap(paragraph => paragraph.text?.trim() || []);
        const names = [char.name, ...(char.aliases ?? [])].filter(Boolean);
        const excerpts = [...paragraphs.slice(0, 2), ...paragraphs.filter(text => names.some(name => text.includes(name)))];
        const { data } = await callStructured({
          system: [
            "You are a film costume designer developing an alternate look for a character in the supplied story.",
            "Ground era, country, culture, setting, and occasion in the story excerpts and character role. The project's art style controls visual presentation only.",
            "Use culture-specific or period garments only when supported by the story. Where the story leaves clothing open, use plausible everyday garments for its setting.",
            "Propose a visually different combination from all existing outfits, changing garment cut, layers, materials, or color rather than paraphrasing. Maintain plot-required garments and accurate uniforms, varying only details permitted by the story.",
            "Treat past outfit prompts and cast looks as comparison data. Follow faction costume requirements only when established by the story. Retain the character's established identity, age, face, hair, and build. Infer missing appearance details from character and context.",
            "Return JSON with appearanceBlock (short English face, hair, skin, eyes and build only), wardrobe (English garment details only), and wardrobeDescription (Thai description of the same new outfit).",
          ].join("\n"),
          user: JSON.stringify({
            project: {
              title: project.title, genre: project.genre, language: project.language, artStyle: project.styleGuide?.artStyle,
              storyExcerpt: project.storySource?.text?.slice(0, 2200),
            },
            episode: episode && {
              number: episode.number, title: episode.title, summary: episode.summary?.slice(0, 1000),
              storyExcerpts: [...new Set(excerpts)].slice(0, 6).map(text => text.slice(0, 650)),
            },
            character: {
              name: char.name, role: char.role, age: char.age, personality: char.personality, appearance: char.appearanceBlock,
              physicalDetails: { hair: ap.hair, skin: ap.skin, eyes: ap.eyes, build: ap.build, distinguishing: ap.distinguishing },
              primaryOutfit: outfits[0]?.name,
              faction: matchedFaction && { name: matchedFaction.name, costume: matchedFaction.costumeDescription || matchedFaction.costumePrompt },
              existingOutfits: knownWardrobes.map(text => text.slice(0, 700)),
            },
            otherCast: others.flatMap(other => other.appearanceBlock
              ? [{ name: other.name, role: other.role, appearance: other.appearanceBlock.slice(0, 300) }] : []),
          }),
          schema: response,
          temperature: 0.7,
          maxTokens: 1600,
        });

        const sheet = characterReferenceSheet(char.name, data.appearanceBlock, data.wardrobe);
        const $set: Record<string, unknown> = {
          appearanceBlock: data.appearanceBlock,
          characterSheetPrompt: sheet,
          "appearance.defaultOutfit": data.wardrobe,
        };
        const $unset: Record<string, string> = { referenceWardrobe: "" };
        if (outfits.length) {
          $set["outfits.0.description"] = data.wardrobeDescription;
          $set["outfits.0.outfitPrompt"] = data.wardrobe;
          $set["outfits.0.outfitSheetPrompt"] = sheet;
          $unset["outfits.0.referenceAppearance"] = "";
        }
        const newFactionOutfit = !outfits.length && matchedFaction ? {
          name: `ชุด${matchedFaction.name}`,
          description: data.wardrobeDescription,
          outfitPrompt: data.wardrobe,
          outfitSheetPrompt: sheet,
          usedInScenes: [],
        } : undefined;

        checkAiCancellation();
        const updated = await Character.findOneAndUpdate(
          { _id: id, status: { $ne: "merged" }, updatedAt: char.updatedAt ?? { $exists: false } },
          { $set, $unset, $inc: { version: 1 }, ...(newFactionOutfit && { $push: { outfits: newFactionOutfit } }) },
          { new: true, runValidators: true },
        );
        if (!updated) return reply.code(409).send({ error: "ตัวละครเพิ่งถูกแก้ไข กรุณาลองสร้างชุดใหม่อีกครั้ง" });
        return updated;
      });
    } catch (error) {
      if (error instanceof ProjectActivityError) return reply.code(error.statusCode).send({ error: error.message });
      if (error instanceof LLMOutputValidationError) {
        return reply.code(422).send({ error: "AI ยังเสนอชุดใหม่ที่ผ่านการตรวจไม่ได้ กรุณาลองอีกครั้ง" });
      }
      throw error;
    }
  });
}
