import { describe, expect, it } from "vitest";
import { dialoguePromptLine } from "../src/services/elevenlabs.service.js";

describe("Dialogue export prompt", () => {
  it("uses the line tone as an ElevenLabs audio tag", () => {
    expect(dialoguePromptLine({
      shotNum: 3, startSec: 4, endSec: 7.5, text: "เราต้องไปเดี๋ยวนี้", tone: "urgent", availableTags: ["calm"],
    })).toBe('// Shot 3 (4.0s–7.5s)\n[urgent]เราต้องไปเดี๋ยวนี้[/urgent]<break time="0.5s" />');
  });

  it("falls back to the first available character audio tag", () => {
    expect(dialoguePromptLine({
      shotNum: 1, startSec: 0, endSec: 2, text: "ได้", availableTags: ["soft"],
    })).toContain("[soft]ได้[/soft]");
  });
});
