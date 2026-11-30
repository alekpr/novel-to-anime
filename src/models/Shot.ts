import { Schema, model, Types } from "mongoose";
import { CAMERA_FRAMINGS, CAMERA_HEIGHTS, CAMERA_MOVEMENTS, CAMERA_TILTS, DRAMA_CAMERA_ANGLES, PORTRAIT_LAYOUTS } from "../utils/dramaCamera.js";
import { OFFSCREEN_AUDIO_SOURCES } from "../utils/dramaDialogue.js";

const dialogueLineSchema = new Schema({
  speakerId: { type: Types.ObjectId, ref: "Character" },
  lineTh: String,
  tone: String,
  actionDuringSpeech: String,
  audioSource: { type: String, enum: OFFSCREEN_AUDIO_SOURCES },
  source: { type: String, enum: ["original", "generated"], default: "original" },
  reviewed: { type: Boolean, default: false },
}, { _id: false });

const promptsSchema = new Schema({
  video: { type: String, default: "" },
  image: { type: String, default: "" },
  voice: [{ speakerId: Types.ObjectId, text: String }],
}, { _id: false });

const qaSchema = new Schema({
  passed: { type: Boolean, default: false },
  issues: [String],
}, { _id: false });

const shotSchema = new Schema({
  sceneId: { type: Types.ObjectId, ref: "Scene", required: true },
  episodeId: { type: Types.ObjectId, ref: "Episode", required: true },
  order: { type: Number, required: true },
  shotCode: { type: String, required: true },
  shotType: {
    type: String,
    enum: ["wide", "medium", "close-up", "medium-long", "establishing", "OTS", "insert", "POV"],
    default: "medium",
  },
  camera: String,
  cameraMovement: String,
  cameraMovementType: { type: String, enum: CAMERA_MOVEMENTS },
  narrativePurpose: String,
  cameraAngle: { type: String, enum: DRAMA_CAMERA_ANGLES },
  cameraSetup: {
    type: new Schema({
      focalLengthMm: { type: Number, required: true },
      framing: { type: String, enum: CAMERA_FRAMINGS, required: true },
      depthOfField: { type: String, trim: true, maxlength: 400 },
      height: { type: String, enum: CAMERA_HEIGHTS },
      tilt: { type: String, enum: CAMERA_TILTS },
      subjectDistanceM: { type: Number, min: 0 },
    }, { _id: false }),
    default: undefined,
  },
  portraitFraming: {
    type: new Schema({
      layout: { type: String, enum: PORTRAIT_LAYOUTS },
      focusCharacterNames: [String],
      placement: String,
    }, { _id: false }),
    default: undefined,
  },
  durationSec: { type: Number, default: 4 },
  breakQuality: { type: String, enum: ["hard", "soft", "avoid"], default: "soft" },
  characterIds: [{ type: Types.ObjectId, ref: "Character" }],
  locationId: { type: Types.ObjectId, ref: "Location" },
  action: String,
  emotion: String,
  propIds: [{ type: Types.ObjectId, ref: "PropObject" }],
  direction: {
    type: new Schema({
      carryIn: String,
      blocking: String,
      endBlocking: String,
      performance: String,
      cut: String,
      backgroundActivity: String,
    }, { _id: false }),
    default: undefined,
  },
  dialogue: [dialogueLineSchema],
  narration: { type: String, default: null },
  sfx: String,
  music: String,
  prompts: { type: promptsSchema, default: () => ({}) },
  keyframeAssetId: { type: Types.ObjectId, ref: "Asset", default: null },
  clipAssetId: { type: Types.ObjectId, ref: "Asset", default: null },
  takes: [{ type: Types.ObjectId, ref: "Asset" }],
  qa: { type: qaSchema, default: () => ({ passed: false, issues: [] }) },
}, { timestamps: true });

shotSchema.index({ sceneId: 1, order: 1 });
shotSchema.index({ episodeId: 1, shotCode: 1 }, { unique: true });

export const Shot = model("Shot", shotSchema);
