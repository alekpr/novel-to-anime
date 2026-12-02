import { z } from "zod";
import type { StructuredRepair } from "../llm/client.js";
import { loadPrompt } from "../llm/prompts.js";
import type { DramaCameraAngle } from "../utils/dramaCamera.js";
import type { LLMShotType } from "../schemas/llm.js";

export function adjustBoundaryCamera(shot: LLMShotType, allowed: readonly DramaCameraAngle[]): LLMShotType {
  // A modest elevation change keeps the same side of the axis and the original subject.
  const heights = ["high-angle", "low-angle"] as const;
  const height = heights.find(angle => allowed.includes(angle) && angle !== shot.cameraAngle);
  if (!height || shot.cameraAngle === "overhead" || shot.cameraSetup.height === "top-down" || shot.cameraSetup.height === "ground-up") return shot;

  const view = shot.camera.replace(
    /ระดับสายตา(?:ของ)?|มุมสูง(?:เล็กน้อย)?|มุมต่ำ(?:เล็กน้อย)?|\b(?:at\s+)?eye[ -]level\b|\b(?:slightly\s+)?(?:high|low)[ -]angle\b/giu,
    "",
  ).replace(/\s{2,}/gu, " ").trim().replace(/^[,·;\s]+|[,·;\s]+$/gu, "");
  const elevation = height === "high-angle" ? "มุมสูงเล็กน้อย กดกล้องลง" : "มุมต่ำเล็กน้อย เงยกล้องขึ้น";
  return {
    ...shot,
    cameraAngle: height,
    camera: `${elevation}จากฝั่งเดิมของแกนและคงจุดสนใจเดิม${view ? ` · ${view}` : ""}`,
    cameraSetup: { ...shot.cameraSetup, height },
  };
}

const patchResult = z.object({
  patches: z.array(z.object({ index: z.number().int().nonnegative(), changes: z.record(z.unknown()) }).strict()),
}).strict();
const replacementShots = z.object({ shots: z.array(z.record(z.unknown())).min(1) }).strict();

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function repairFields(path: (string | number)[], message: string) {
  switch (path[0]) {
    case "cameraSetup":
      if (path[1] === "depthOfField") return ["cameraSetup.depthOfField"];
      if (path[1] === "focalLengthMm") return ["cameraSetup.focalLengthMm"];
      if (path[1] === "framing") return /receiving phone/u.test(message)
        ? ["cameraSetup.framing", "camera", "portraitFraming", "action"]
        : ["cameraSetup.framing", "camera", "portraitFraming", "shotType"];
      if (path[1] === "height" || path[1] === "tilt") return [`cameraSetup.${path[1]}`];
      return ["cameraSetup", "camera"];
    case "cameraAngle": return ["cameraAngle", "camera"];
    case "camera": return /same physical angle/u.test(message) ? ["camera", "cameraAngle"] : ["camera"];
    case "cameraMovement": return ["cameraMovement"];
    case "cameraMovementType": return ["cameraMovementType", "cameraMovement"];
    case "narrativePurpose": return ["narrativePurpose"];
    case "portraitFraming": return ["portraitFraming", "cameraSetup.framing", "camera", "shotType"];
    case "direction": return typeof path[1] === "string" && ["carryIn", "blocking", "endBlocking", "performance", "cut", "backgroundActivity"].includes(path[1])
      ? [`direction.${path[1]}`] : ["direction"];
    case "emotion": return ["emotion"];
    case "action": return ["action"];
    case "characterNames": return ["characterNames", "portraitFraming"];
    case "dialogue": return message.includes("phoneCallerLocation") ? [] : typeof path[1] === "number" || /must have source|audioSource|must remain visible/u.test(message)
      ? ["dialogue", "characterNames", "portraitFraming"] : [];
    default: return [];
  }
}

function sameSpokenLines(current: unknown, patched: unknown) {
  if (!Array.isArray(current) || !Array.isArray(patched) || current.length !== patched.length) return false;
  return patched.every((item, index) => {
    const previous = record(current[index]);
    const replacement = record(item);
    return previous && replacement && previous.lineTh === replacement.lineTh && previous.speakerName === replacement.speakerName;
  });
}

function shotBoundary(value: unknown, end: boolean) {
  const shot = record(value);
  if (!shot) return undefined;
  const direction = record(shot.direction);
  return { cameraAngle: shot.cameraAngle, blocking: end ? direction?.endBlocking ?? direction?.blocking : direction?.blocking };
}

export function planShotRepair(candidate: unknown, issues: readonly z.ZodIssue[], context: {
  durationSec: number; aspectRatio: string; previousCut?: string; nextCut?: string; cast: string[];
  openingAngles?: readonly DramaCameraAngle[]; closingAngles?: readonly DramaCameraAngle[];
  revision?: { feedback: string; referenceLabels?: string[]; savedShots: readonly unknown[] };
}): StructuredRepair | undefined {
  const plan = record(candidate);
  const shots: unknown = plan?.shots;
  if (!plan || !Array.isArray(shots) || !issues.length) return;
  const gaps = issues.flatMap(issue => {
    const gap = issue.code === "custom" ? issue.params?.silentCutaway as { startShot: number; endShot: number } | undefined : undefined;
    return gap ? [gap] : [];
  });
  if (gaps.length && !context.revision) {
    const start = Math.min(...gaps.map(gap => gap.startShot));
    const end = Math.max(...gaps.map(gap => gap.endShot));
    const exchange = replacementShots.safeParse({ shots: shots.slice(start, end + 1) });
    if (exchange.success && issues.every(({ path }) => path[0] === "shots" && typeof path[1] === "number" &&
        path[1] >= start && path[1] <= end)) {
      const durationSec = exchange.data.shots.reduce((sum, shot) => sum + Number(shot.durationSec), 0);
      return {
        system: `ซ่อมเฉพาะช่วงบทสนทนาที่ส่งให้ ใช้บทพูดเดิมทุกคำ ผู้พูดและแหล่งเสียงเดิม เรียงตามเดิม ถ้าบทโต้ตอบกันทันที ให้รวมการกระทำในช็อตเงียบที่คั่นอยู่เข้ากับช็อตพูดที่เหมาะสม คงการกระทำที่มีผลต่อเรื่อง เฟรมรอยต่อ และเวลารวมของช่วงนี้ไว้ ส่ง JSON เท่านั้น\n\n${loadPrompt("vehicle-continuity.txt")}`,
        user: JSON.stringify({
          format: 'Return {"shots":[...]} with complete shot objects that replace only the supplied exchange. Merge an unnecessary silent shot into an adjacent speaking shot. Keep each speaking face readable and preserve cameraSetup, portraitFraming and endBlocking.',
          durationSec,
          frame: context.aspectRatio,
          allowedCast: context.cast,
          allowedOpeningAngles: start === 0 ? context.openingAngles : undefined,
          allowedClosingAngles: end === shots.length - 1 ? context.closingAngles : undefined,
          previousEnd: start === 0 ? context.previousCut : shotBoundary(shots[start - 1], true),
          nextStart: end === shots.length - 1 ? context.nextCut : shotBoundary(shots[end + 1], false),
          issues: issues.map(issue => issue.message),
          shots: exchange.data.shots,
        }),
        maxTokens: Math.min(16000, 3000 + exchange.data.shots.length * 1300),
        merge: response => {
          const { shots: replacement } = replacementShots.parse(response);
          const updated = [...shots.slice(0, start), ...replacement, ...shots.slice(end + 1)];
          return { ...plan, shots: updated.map((shot, index) => ({ ...record(shot), order: index + 1 })) };
        },
      };
    }
  }
  const targets = new Map<number, { fields: Set<string>; errors: string[] }>();
  for (const { path, message } of issues) {
    const [root, index, ...field] = path;
    if (root !== "shots" || typeof index !== "number" || !record(shots[index])) return;
    const fields = repairFields(field, message);
    if (!fields.length) return;
    const target = targets.get(index) ?? { fields: new Set<string>(), errors: [] };
    fields.forEach(key => target.fields.add(key));
    target.errors.push(`${field.join(".")}: ${message}`);
    targets.set(index, target);
  }

  const { revision } = context;
  const allowedAngles = (index: number) => {
    const opening = index === 0 ? context.openingAngles : undefined;
    const closing = index === shots.length - 1 ? context.closingAngles : undefined;
    return opening && closing ? opening.filter(angle => closing.includes(angle)) : opening ?? closing;
  };
  return {
    system: `ซ่อมเฉพาะช่องที่ระบุในแผนช็อตละคร ให้ภาพและ Blocking ต่อเนื่องตามเฟรมข้างเคียง คงบทพูด ระยะเวลา ตำแหน่งคน ทิศมอง และพร็อพ ถ้ามีภาพแนบ ใช้เฉพาะรายละเอียดที่เกี่ยวข้องกับคำขอ ภาพมุมอื่นใช้อ้างอิงตำแหน่งจริงได้โดยไม่ต้องเลียนมุมกล้องของภาพ หากต้องเติมระยะชัด ให้บอกสิ่งที่คมและสิ่งที่นุ่มตามขนาดภาพที่มี ส่ง JSON เท่านั้น\n\n${loadPrompt("vehicle-continuity.txt")}`,
    keepImage: !!revision?.referenceLabels?.length,
    user: JSON.stringify({
      format: 'Return {"patches":[{"index":0,"changes":{"cameraSetup.depthOfField":"..."}}]}. Use each supplied index once. Use the exact allowed field names including dots. When allowedCameraAngles is present, use one of those values and describe the same viewpoint in camera. If allowed to fill the whole cameraSetup, include focalLengthMm, framing and depthOfField.',
      durationSec: context.durationSec,
      frame: context.aspectRatio,
      feedback: revision?.feedback,
      referenceTilesInOrder: revision?.referenceLabels,
      allowedCast: context.cast,
      targets: [...targets].map(([index, target]) => ({
        index, allowedFields: [...target.fields], errors: target.errors,
        allowedCameraAngles: target.fields.has("cameraAngle") ? allowedAngles(index) : undefined,
        shot: shots[index],
        savedCamera: revision?.savedShots.length === shots.length ? revision.savedShots[index] : undefined,
        previousEnd: index === 0 ? context.previousCut : shotBoundary(shots[index - 1], true),
        nextStart: index === shots.length - 1 ? context.nextCut : shotBoundary(shots[index + 1], false),
      })),
    }),
    maxTokens: Math.min(16000, 3000 + targets.size * 1300),
    merge: response => {
      const { patches } = patchResult.parse(response);
      const seen = new Set<number>();
      const updatedShots = [...shots];
      if (patches.length !== targets.size) throw new Error("Return one patch per listed index.");
      for (const { index, changes } of patches) {
        const target = targets.get(index);
        if (!target || seen.has(index) || !Object.keys(changes).length ||
            Object.keys(changes).some(key => !target.fields.has(key))) {
          throw new Error("Use each listed index once and change only its allowed fields.");
        }
        seen.add(index);
        const shot = { ...record(shots[index]) };
        for (const [key, value] of Object.entries(changes)) {
          if (key.startsWith("direction.") || key.startsWith("cameraSetup.")) {
            const [parent, child] = key.split(".");
            shot[parent] = { ...record(shot[parent]), [child]: value };
          } else {
            if (key === "dialogue" && !sameSpokenLines(shot.dialogue, value)) {
              throw new Error("Keep the exact words, speakers and order. Change only planning metadata in dialogue.");
            }
            shot[key] = value;
          }
        }
        updatedShots[index] = shot;
      }
      return { ...plan, shots: updatedShots };
    },
  };
}
