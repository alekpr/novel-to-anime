import { Schema, model, Types } from "mongoose";

const generationOutputSchema = new Schema({
  url: String, sourceUrl: String, type: String, assetId: Types.ObjectId,
  packageExportedAt: { type: Date, default: null },
  workspaceSavedAt: { type: Date, default: null },
  localDeletedAt: { type: Date, default: null },
}, { _id: false });

const generationTaskSchema = new Schema({
  projectId: { type: Types.ObjectId, ref: "Project", required: true },
  episodeId: { type: Types.ObjectId, ref: "Episode" },
  target: {
    type: { type: String, enum: ["character", "location", "shot", "scene"] },
    id: Types.ObjectId,
  },
  workflowKey: { type: String, required: true },
  runninghubWorkflowId: String,
  runninghubTaskId: { type: String, default: null },
  generationKey: { type: String, index: true },
  activeKey: { type: String, unique: true, sparse: true },
  params: { type: Schema.Types.Mixed, default: {} },
  nodeInfoList: { type: Schema.Types.Mixed, default: [] },
  status: {
    type: String,
    enum: ["pending", "queued", "running", "succeeded", "failed", "cancelled"],
    default: "pending",
  },
  attempts: { type: Number, default: 0 },
  error: { type: String, default: null },
  outputs: [generationOutputSchema],
  cost: { credits: { type: Number, default: null } },
  startedAt: { type: Date, default: null },
  finishedAt: { type: Date, default: null },
  localFilesDeletedAt: { type: Date, default: null },
}, { timestamps: true });

generationTaskSchema.index({ projectId: 1, status: 1 });
generationTaskSchema.index({ episodeId: 1, workflowKey: 1 });
generationTaskSchema.index({ runninghubTaskId: 1 }, { sparse: true });

export const GenerationTask = model("GenerationTask", generationTaskSchema);
