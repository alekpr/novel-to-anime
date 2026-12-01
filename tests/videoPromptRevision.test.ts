import { describe, expect, it } from "vitest";
import { videoPromptRevisionInvariant } from "../src/utils/videoPromptLanguage.js";

const prompt = `10 seconds, 9:16. Historical drama.

<Subject 1>: <Picture 1>[a tired man]
<Subject 2>: <Picture 2>[a merchant]

[Shot 1] 00:00.000–00:05.200. Camera angle: low-angle. Camera setup: 50 mm medium close-up (full-frame equivalent). Camera-to-subject distance: 1.3 m.
<Subject 1> (S1) says: <d>[Thai] ขอข้าวสักจานได้ไหม</d>

[Shot 2] 00:05.200–00:10.000. Camera angle: frontal. Camera setup: 65 mm medium close-up (full-frame equivalent). Camera-to-subject distance: 1.1 m.
<Subject 2> (S2) says: <d>[Thai] ไม่มีก็ไปให้พ้น</d>`;

describe("comment-driven video prompt revision", () => {
  it("allows requested camera, framing and performance changes", () => {
    const revised = prompt
      .replace("low-angle", "eye-level")
      .replace("50 mm medium close-up", "85 mm reaction close-up")
      .replace("1.3 m", "0.9 m")
      .replace("Historical drama.", "Historical drama. He whispers with visible exhaustion.");
    expect(videoPromptRevisionInvariant(revised)).toBe(videoPromptRevisionInvariant(prompt));
  });

  it.each([
    ["timestamp", prompt.replace("00:05.200", "00:05.000")],
    ["dialogue", prompt.replace("ขอข้าวสักจานได้ไหม", "ขอน้ำสักแก้วได้ไหม")],
    ["speaker", prompt.replace("<Subject 1> (S1) says", "<Subject 2> (S1) says")],
    ["reference binding", prompt.replace("<Subject 1>: <Picture 1>", "<Subject 1>: <Picture 2>")],
    ["aspect ratio", prompt.replace("9:16", "16:9")],
  ])("rejects a changed %s", (_name, revised) => {
    expect(videoPromptRevisionInvariant(revised)).not.toBe(videoPromptRevisionInvariant(prompt));
  });
});
