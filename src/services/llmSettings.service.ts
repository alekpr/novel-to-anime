import mongoose from "mongoose";
import { config } from "../config/index.js";
import { LlmSettings } from "../models/LlmSettings.js";

const modelOptions: Record<string, readonly string[]> = {
  openai: ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"],
  gemini: ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"],
  deepseek: ["deepseek-flash", "deepseek-v4-pro"],
};

export function llmModelOptions() {
  return [...new Set([config.llm.model, ...(modelOptions[config.llm.provider] ?? [])])];
}

export async function readLlmModelPreference() {
  if (mongoose.connection.readyState !== 1) return undefined;
  const saved = await LlmSettings.findById(config.llm.provider).select("model").lean();
  return saved?.model && llmModelOptions().includes(saved.model) ? saved.model : undefined;
}

export async function saveLlmModelPreference(model: string) {
  await LlmSettings.updateOne({ _id: config.llm.provider }, { $set: { model } }, { upsert: true });
}
