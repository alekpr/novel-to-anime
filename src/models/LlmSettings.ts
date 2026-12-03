import { Schema, model } from "mongoose";

const schema = new Schema({
  _id: String,
  model: String,
  provider: { type: String, enum: ['openai', 'gemini', 'deepseek'] },
}, { timestamps: true });

export const LlmSettings = model("LlmSettings", schema);
