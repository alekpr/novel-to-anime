import { Schema, model, Types } from "mongoose";
import { DRAMA_CAMERA_ANGLES } from "../utils/dramaCamera.js";
import { OFFSCREEN_AUDIO_SOURCES } from "../utils/dramaDialogue.js";

const referencePictureSchema = new Schema({
  index: Number,
  role: { type: String, enum: ["scene_keyframe", "character_closeup", "extra"] },
  assetId: { type: Types.ObjectId, ref: "Asset" },
}, { _id: false });

const clipSchema = new Schema({
  clipCode: { type: String, required: true },
  shotIds: [{ type: Types.ObjectId, ref: "Shot" }],
  startOffsetSec: { type: Number, default: 0 },
  durationSec: Number,
  referencePictures: [referencePictureSchema],
  referenceSlots: [{ _id: false, index: Number, name: String, role: String, resourceKey: String, shotOnly: Boolean }],
  speakerCharacterIds: { type: [Schema.Types.ObjectId], default: undefined },
  audioReferenceSlots: { type: [{ _id: false, index: Number, characterId: String, subject: Number, name: String }], default: undefined },
  videoPrompt: { type: String, default: "" },
  promptVersion: { type: Number, default: 1 },
  reviewedPromptVersion: Number,
  promptRevision: {
    type: new Schema({
      kind: { type: String, enum: ["manual"] },
      comment: String,
      updatedAt: Date,
      sourceJobId: Types.ObjectId,
      sourceVideoCount: Number,
      sourcePromptVersion: Number,
      shotNumber: Number,
      shotNumbers: { type: [Number], default: undefined },
      selectedReferences: { type: [{ _id: false, index: Number, name: String }], default: undefined },
      changedLines: { type: [{ _id: false, kind: { type: String, enum: ["added", "removed"] }, text: String }], default: undefined },
    }, { _id: false }),
    default: undefined,
  },
  clipAssetId: { type: Types.ObjectId, ref: "Asset", default: null },
  takes: [{ type: Types.ObjectId, ref: "Asset" }],
  stale: { type: Boolean, default: false },
}, { _id: false });

const sceneSchema = new Schema({
  projectId: { type: Types.ObjectId, ref: "Project", required: true },
  episodeId: { type: Types.ObjectId, ref: "Episode", required: true },
  order: { type: Number, required: true },
  sceneCode: { type: String, required: true },
  title: String,
  summary: String,
  locationId: { type: Types.ObjectId, ref: "Location" },
  timeOfDay: String,
  mood: String,
  characterIds: [{ type: Types.ObjectId, ref: "Character" }],
  sourceRange: { fromParagraph: Number, toParagraph: Number },
  scriptOverride: { type: new Schema({
    action: String,
    dialogue: [{ _id: false, speakerId: { type: Types.ObjectId, ref: "Character" }, speakerName: String, lineTh: String,
      audioSource: { type: String, enum: OFFSCREEN_AUDIO_SOURCES } }],
    comment: String, continuity: String, actionSeconds: Number,
  }, { _id: false }), default: undefined },
  scriptNeedsShots: { type: Boolean, default: false },
  outfitsNeedShots: { type: Boolean, default: false },
  estDurationSec: Number,
  dramaBeat: {
    type: new Schema({
      timingOnly: Boolean,
      adaptedTiming: Boolean,
      adaptationNote: String,
      manualInsert: Boolean,
      sourceTimeJump: Boolean,
      entry: String,
      exit: String,
      continuesPrevious: Boolean,
      continuesPreviousEpisode: Boolean,
      cutFromPrevious: {
        type: new Schema({ kind: String, paragraph: Number, cue: String }, { _id: false }),
        default: undefined,
      },
      actionOnlyBeats: { type: [{ _id: false, paragraph: Number, action: String, seconds: Number, overlapWithDialogueSec: Number }], default: undefined },
      dialoguePurpose: String,
      dialogueBudgetSec: Number,
      dialogueFromShots: Boolean,
      addedDialogue: { type: [{
        _id: false, paragraph: Number, position: { type: String, enum: ["before", "after"] },
        speakerName: String, lineTh: String, audioSource: { type: String, enum: OFFSCREEN_AUDIO_SOURCES },
      }], default: undefined },
      openingAngle: { type: String, enum: DRAMA_CAMERA_ANGLES },
      closingAngle: { type: String, enum: DRAMA_CAMERA_ANGLES },
      clipDurationsSec: { type: [Number], default: undefined },
      supportingLocationIds: [{ type: Types.ObjectId, ref: "Location" }],
      wardrobe: [{ _id: false, characterId: { type: Types.ObjectId, ref: "Character" }, outfit: String, outfitKey: String,
        source: { type: String, enum: ["auto", "manual"] }, reason: String }],
      outfitChanges: { type: [{ _id: false, characterId: { type: Types.ObjectId, ref: "Character" }, fromKey: String, toKey: String }], default: undefined },
    }, { _id: false }),
    default: undefined,
  },
  shotsApproved: { type: Boolean, default: false },
  generatedDialogueRemoved: { type: Boolean, default: false },
  shotReferenceKeys: { type: [String], default: undefined },
  shotCount: { type: Number, default: 0 },
  totalDurationSec: { type: Number, default: 0 },
  videoPromptDraft: { type: Schema.Types.Mixed, default: null },
  clips: [clipSchema],
  optimizedClips: { type: Schema.Types.Mixed, default: null },
  bgmPrompt: { type: String, default: null },
  dialogueScript: { type: String, default: null },
  status: { type: String, enum: ["draft", "approved"], default: "draft" },
}, { timestamps: true });

sceneSchema.index({ episodeId: 1, order: 1 });
sceneSchema.index({ episodeId: 1, sceneCode: 1 }, { unique: true });

export const Scene = model("Scene", sceneSchema);
