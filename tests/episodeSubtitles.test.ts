import { describe, expect, it } from "vitest";
import { buildEpisodeSubtitles } from "../src/utils/episodeSubtitles.js";

describe("episode subtitle export", () => {
  it("combines the spoken lines in scene and clip order using the episode timeline", () => {
    const { text, cueCount } = buildEpisodeSubtitles([
      {
        sceneCode: "EP02-S01",
        clips: [
          {
            clipCode: "EP02-S01-C01", durationSec: 4.5,
            videoPrompt: [
              "[Shot 1] 00:00.000–00:01.250. Silent opening.",
              "[Shot 2] 00:01.250–00:04.500. Close-up.",
              "<Subject 1> (S1) says in a soft voice: <d>[Thai] ไปกันเถอะ</d>",
              "<Subject 1> (S1) says: <d>[English] Let's go.</d>",
            ].join("\n"),
          },
          { clipCode: "EP02-S01-C02", durationSec: 3, videoPrompt: "[Shot 1] 00:00.000–00:03.000. Silent reaction." },
        ],
      },
      {
        sceneCode: "EP02-S02",
        clips: [{
          clipCode: "EP02-S02-C01", durationSec: 5,
          videoPrompt: "[Shot 1] An opening. <d>[Japanese] おはよう。</d>\n\n[Shot 2] At 00:02.300, a reply. <d>[Thai] อรุณสวัสดิ์</d>",
        }],
      },
    ]);
    expect(cueCount).toBe(3);
    expect(text).toBe([
      "1", "00:00:01,250 --> 00:00:04,500", "ไปกันเถอะ", "Let's go.", "",
      "2", "00:00:07,500 --> 00:00:09,800", "おはよう。", "",
      "3", "00:00:09,800 --> 00:00:12,500", "อรุณสวัสดิ์", "",
    ].join("\r\n"));
  });

  it("skips scenes without current prompts while keeping their planned time", () => {
    const result = buildEpisodeSubtitles([
      { sceneCode: "EP02-S01", estDurationSec: 6, clips: [] },
      { sceneCode: "EP02-S02", estDurationSec: 4, clips: [
        { clipCode: "EP02-S02-C01", durationSec: 5, videoPrompt: "[Shot 1] <d>บทเก่า</d>", stale: true },
      ] },
      { sceneCode: "EP02-S03", clips: [{ clipCode: "EP02-S03-C01", durationSec: 5, videoPrompt: "[Shot 1] <d>[Thai] บทล่าสุด</d>" }] },
    ]);
    expect(result).toEqual({
      cueCount: 1, skippedSceneCodes: ["EP02-S01", "EP02-S02"],
      text: "1\r\n00:00:10,000 --> 00:00:15,000\r\nบทล่าสุด\r\n",
    });
  });

  it("exports ready clips even if an earlier clip in the same scene lacks a prompt", () => {
    const result = buildEpisodeSubtitles([{ sceneCode: "EP02-S01", estDurationSec: 10, clips: [
      { clipCode: "EP02-S01-C01" },
      { clipCode: "EP02-S01-C02", durationSec: 4, videoPrompt: "[Shot 1] <d>บทที่พร้อม</d>" },
    ] }]);
    expect(result).toMatchObject({
      cueCount: 1, skippedSceneCodes: ["EP02-S01"], text: expect.stringContaining("00:00:06,000 --> 00:00:10,000"),
    });
  });

  it("skips invalid timing if another scene can be exported", () => {
    const result = buildEpisodeSubtitles([
      { sceneCode: "EP02-S01", clips: [
        { clipCode: "EP02-S01-C01", durationSec: 4, videoPrompt: "[Shot 1] <d>บทแรก</d>\n[Shot 2] ขาดเวลา" },
      ] },
      { sceneCode: "EP02-S02", clips: [
        { clipCode: "EP02-S02-C01", durationSec: 5, videoPrompt: "[Shot 1] <d>บทถัดไป</d>" },
      ] },
    ]);
    expect(result).toMatchObject({
      cueCount: 1, skippedSceneCodes: ["EP02-S01"], text: expect.stringContaining("00:00:04,000 --> 00:00:09,000"),
    });
  });

  it("does not create an empty subtitle file when all prompts are missing", () => {
    expect(() => buildEpisodeSubtitles([{ sceneCode: "EP02-S01", estDurationSec: 6 }])).toThrow("ยังไม่มีบทพูด");
  });

  it("identifies the clip when a spoken shot has no usable end time", () => {
    expect(() => buildEpisodeSubtitles([{
      sceneCode: "EP02-S01",
      clips: [{
        clipCode: "EP02-S01-C01", durationSec: 4,
        videoPrompt: "[Shot 1] <d>[Thai] ทดสอบ</d>\n[Shot 2] Missing timestamp.",
      }],
    }])).toThrow("EP02-S01-C01");
  });
});
