import { z } from "zod";
import { CAMERA_MOVEMENTS, DRAMA_CAMERA_ANGLES, PORTRAIT_LAYOUTS } from "../utils/dramaCamera.js";
import { MAX_REFERENCE_IMAGES } from "../utils/videoClipInputs.js";
import { CameraSetupSchema, type LLMShotType } from "./llm.js";
import { isDramaClipDuration } from "../utils/shortDrama.js";

const text = z.string().trim().max(2400);
const shotDetails = z.object({
  action: text,
  camera: text,
  cameraMovement: text.optional(),
  cameraMovementType: z.enum(CAMERA_MOVEMENTS).optional(),
  narrativePurpose: text.optional(),
  sfx: text.optional(),
  emotion: text,
  cameraAngle: z.enum(DRAMA_CAMERA_ANGLES).optional(),
  cameraSetup: CameraSetupSchema.optional(),
  portraitFraming: z.object({
    layout: z.enum(PORTRAIT_LAYOUTS),
    placement: text,
    focusCharacterNames: z.array(z.string().trim().min(1).max(160)).max(12),
  }).strict().optional(),
  direction: z.object({
    carryIn: text.optional(), blocking: text, endBlocking: text, performance: text, cut: text, backgroundActivity: text,
  }).strict(),
}).strict();

const feedback = z.string().trim().min(1).max(2400);
export const SceneShotRevisionInput = z.object({
  feedback,
  durationSec: z.number().refine(isDramaClipDuration).optional(),
  referenceKeys: z.array(z.string().min(1).max(1000)).max(MAX_REFERENCE_IMAGES).optional(),
  editedOutfitIds: z.array(z.string().regex(/^[a-f0-9]{24}$/i)).max(100).optional(),
  references: z.object({
    labels: z.array(z.string().trim().min(1).max(240)).min(1).max(MAX_REFERENCE_IMAGES),
    jpeg: z.string().min(12).max(2_000_000).regex(/^\/9j\/[a-zA-Z0-9+/]+={0,2}$/),
  }).strict().optional(),
}).strict().refine(({ referenceKeys, references }) => referenceKeys === undefined ||
  (new Set(referenceKeys).size === referenceKeys.length && referenceKeys.length === (references?.labels.length ?? 0)),
"Reference keys must match the selected image tiles.");

export const ShotDetailsSuggestionInput = z.object({
  feedback,
  draft: shotDetails.partial().default({}),
  updatedAt: z.string().datetime().optional(),
}).strict();

export const ShotDetailsSuggestionResult = z.object({
  details: shotDetails,
  note: z.string().trim().min(1).max(900),
});

export const ShotDetailsSuggestionPatch = ShotDetailsSuggestionResult.strict().extend({
  details: shotDetails.partial().extend({
    direction: shotDetails.shape.direction.partial().optional(),
    cameraSetup: CameraSetupSchema.partial().strict().optional(),
    portraitFraming: shotDetails.shape.portraitFraming.unwrap().partial().optional(),
  }),
});

export type ShotDetailsSuggestion = z.infer<typeof ShotDetailsSuggestionResult>;

export type SceneShotRevision = { revisionId: string; note: string; shots: LLMShotType[] };
