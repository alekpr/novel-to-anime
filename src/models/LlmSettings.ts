import { Schema, model } from "mongoose";

const schema = new Schema({
  _id: String,
  model: { type: String, required: true },
}, { timestamps: true });

export const LlmSettings = model("LlmSettings", schema);
