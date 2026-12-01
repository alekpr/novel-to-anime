import { Schema, model, Types } from "mongoose";
import { DRAMA_EP_SECONDS } from "../utils/shortDrama.js";
import { LEGACY_PROJECT_STYLE_GUIDE } from "../utils/projectStyle.js";

const factionSchema = new Schema({
  name: { type: String, required: true },
  description: { type: String, default: "" },
  costumeDescription: { type: String, default: "" },  // ภาษาไทย
  costumePrompt: { type: String, default: "" },        // English สำหรับ image gen
  manualEntry: { type: Boolean, default: false },
}, { _id: false });

const styleGuideSchema = new Schema({
  artStyle: { type: String, default: LEGACY_PROJECT_STYLE_GUIDE.artStyle },
  aspectRatio: { type: String, default: LEGACY_PROJECT_STYLE_GUIDE.aspectRatio },
  targetVideoModel: { type: String, default: "minimax-h3" },
  promptPrefix: { type: String, default: LEGACY_PROJECT_STYLE_GUIDE.promptPrefix },
  negativePrompt: { type: String, default: LEGACY_PROJECT_STYLE_GUIDE.negativePrompt },
}, { _id: false });

const videoModelSchema = new Schema({
  name: { type: String, default: "minimax-h3" },
  minDurationSec: { type: Number, default: 5 },
  maxDurationSec: { type: Number, default: 15 },
  fps: { type: Number, default: 24 },
  resolution: { type: String, default: "2K" },
  maxRefImages: { type: Number, default: 9 },
  maxRefVideos: { type: Number, default: 3 },
  maxRefAudios: { type: Number, default: 3 },
  promptMaxChars: { type: Number, default: null },
}, { _id: false });

const clipPolicySchema = new Schema({
  userMaxClipSec: { type: Number, default: 20 },
  targetClipSec: { type: Number, default: 12 },
  minClipSec: { type: Number, default: 5 },
  continuityMode: { type: String, enum: ["scene_keyframe", "last_frame"], default: "scene_keyframe" },
}, { _id: false });

const dialoguePolicySchema = new Schema({
  generateMissingDialogue: { type: Boolean, default: true },
  innerMonologue: { type: String, enum: ["narration", "expression", "insert-shot"], default: "narration" },
  dialogueLanguage: { type: String, enum: ["Thai", "English"], default: "Thai" },
}, { _id: false });

const projectSchema = new Schema({
  title: { type: String, required: true },
  language: { type: String, default: "th" },
  genre: { type: String, trim: true },
  deletionPending: { type: Boolean, default: false },
  storySource: {
    type: new Schema({
      mode: { type: String, enum: ["story", "outline"], required: true },
      text: { type: String, required: true, select: false },
      episodeCount: { type: Number, required: true },
    }, { _id: false }),
    default: undefined,
  },
  targetEpDurationSec: { type: Number, default: DRAMA_EP_SECONDS },
  factions: { type: [factionSchema], default: [] },
  styleGuide: { type: styleGuideSchema, default: () => ({}) },
  videoModel: { type: videoModelSchema, default: () => ({}) },
  clipPolicy: { type: clipPolicySchema, default: () => ({}) },
  dialoguePolicy: { type: dialoguePolicySchema, default: () => ({}) },
}, { timestamps: true });

export const Project = model("Project", projectSchema);
