import { describe, expect, it } from "vitest";
import { episodeNextAction, parseMarkdownSeason } from "../src/cliLogic.js";

describe("agent CLI next action", () => {
  it("selects the first actionable production step", () => {
    const result = episodeNextAction({
      steps: [
        { key: "import", label: "Import", status: "approved" },
        { key: "bible", label: "Bible", status: "needs_review" },
        { key: "scenes", label: "Scenes", status: "locked" },
      ],
    });
    expect(result.complete).toBe(false);
    expect(result.step?.key).toBe("bible");
    expect(result.command).toContain("stage run --stage S1");
  });

  it("reports completion when every step is approved", () => {
    expect(episodeNextAction({ steps: [{ key: "export", label: "Export", status: "approved" }] })).toEqual({
      complete: true, step: null, command: null,
    });
  });

  it("routes the image step to CLI reference inspection", () => {
    const result = episodeNextAction({ steps: [{ key: "images", label: "Images", status: "ready" }] });
    expect(result.command).toContain("references list --episode");
  });
});

describe("season markdown import", () => {
  it("keeps the Bible preamble only in EP01 and preserves exact episode boundaries", () => {
    const parsed = parseMarkdownSeason(`# Story\n## Story Bible\nHero\n## Episode Index\n- EP01\n- EP02\n\n---\n\n## EP01 — Start\nFirst beat\n\n---\n\n## EP02 — Continue\nSecond beat\n`);
    expect(parsed.episodes).toHaveLength(2);
    expect(parsed.episodes[0]).toMatchObject({ number: 1, title: "Start" });
    expect(parsed.episodes[0].text).toContain("## Story Bible");
    expect(parsed.episodes[0].text).toContain("First beat");
    expect(parsed.episodes[1].text).toBe("Second beat");
  });

  it("rejects missing episode numbers", () => {
    expect(() => parseMarkdownSeason("## EP01 — One\na\n## EP03 — Three\nb")).toThrow("contiguous");
  });
});
