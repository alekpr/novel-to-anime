import { z } from "zod";
import { usesLatinVideoDirection } from "./videoPromptLanguage.js";

export const LatinCharacterName = z.string().trim().min(1).max(100).refine(name =>
  usesLatinVideoDirection(name) && /^[\p{Script=Latin}][\p{Script=Latin}\p{M} .’'-]*$/u.test(name),
"Use the supplied character name in Latin letters, without a role description or reference tag.");

export function knownLatinCharacterName(character: { name: string; aliases?: string[] }) {
  for (const name of [character.name, ...(character.aliases ?? [])]) {
    const parsed = LatinCharacterName.safeParse(name);
    if (parsed.success) return parsed.data;
  }
}

export function namedCharacterDescription(description: string, name?: string) {
  if (!name) return description;
  const text = description.trim();
  const prefix = name.toLowerCase();
  if (text.toLowerCase() === prefix || text.toLowerCase().startsWith(`${prefix},`)) return text;
  return text ? `${name}, ${text.replace(/^(An?|The) /u, article => article.toLowerCase())}` : name;
}
