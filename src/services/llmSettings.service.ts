import mongoose from "mongoose";
import { config, llmProviderConfig, setActiveLlmProvider, type LlmProvider } from "../config/index.js";
import { LlmSettings } from "../models/LlmSettings.js";

const modelOptions: Record<string, readonly string[]> = {
  openai: ["gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"],
  gemini: ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite"],
  deepseek: ["deepseek-flash", "deepseek-v4-pro"],
};

export function llmModelOptions(provider: LlmProvider = config.llm.provider) {
  const chosen = provider === config.llm.provider ? config.llm : llmProviderConfig(provider);
  return [...new Set([chosen.model, ...(modelOptions[provider] ?? [])])];
}

export async function readLlmModelPreference(provider: LlmProvider = config.llm.provider) {
  if (mongoose.connection.readyState !== 1) return undefined;
  const saved = await LlmSettings.findById(provider).select("model").lean();
  return saved?.model && llmModelOptions(provider).includes(saved.model) ? saved.model : undefined;
}

export async function restoreLlmProvider() {
  const saved = await LlmSettings.findById('__active_provider').select('provider').lean();
  if (saved?.provider && ['openai', 'gemini', 'deepseek'].includes(saved.provider) && llmProviderConfig(saved.provider as LlmProvider).apiKey) setActiveLlmProvider(saved.provider as LlmProvider);
}

export async function saveLlmProvider(provider: LlmProvider) {
  await LlmSettings.updateOne({ _id: '__active_provider' }, { $set: { provider } }, { upsert: true });
  setActiveLlmProvider(provider);
}

export async function saveLlmModelPreference(model: string) {
  await LlmSettings.updateOne({ _id: config.llm.provider }, { $set: { model } }, { upsert: true });
}
