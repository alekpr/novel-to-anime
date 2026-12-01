import { Buffer } from "node:buffer";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ApiClient, execute, parseArgs } from "../src/cli.js";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

async function withApi(
  handler: (req: IncomingMessage, body: Buffer) => unknown,
  run: (client: ApiClient) => Promise<void>,
) {
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const result = handler(req, Buffer.concat(chunks));
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(result));
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind");
  try {
    await run(new ApiClient(`http://127.0.0.1:${address.port}/api`, 2_000));
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}

describe("agent CLI media and voice commands", () => {
  it("sets the exact character list for a scene", async () => {
    await withApi((req, body) => {
      expect(req.method).toBe("PATCH");
      expect(req.url).toBe("/api/scenes/0123456789abcdef01234567");
      expect(JSON.parse(body.toString())).toEqual({
        characterIds: ["abcdef0123456789abcdef01", "abcdef0123456789abcdef02"],
      });
      return { _id: "0123456789abcdef01234567" };
    }, async client => {
      const parsed = parseArgs([
        "scenes", "set-characters", "--scene", "0123456789abcdef01234567",
        "--characters", "abcdef0123456789abcdef01,abcdef0123456789abcdef02",
      ]);
      await execute(client, parsed.positional, parsed.options);
    });
  });

  it("creates a prop through the project HTTP API", async () => {
    await withApi((req, body) => {
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/projects/0123456789abcdef01234567/props");
      expect(JSON.parse(body.toString())).toEqual({ name: "REBUILD", category: "document" });
      return { _id: "abcdef0123456789abcdef01", name: "REBUILD" };
    }, async client => {
      const parsed = parseArgs([
        "props", "create", "--project", "0123456789abcdef01234567",
        "--data", '{"name":"REBUILD","category":"document"}',
      ]);
      await execute(client, parsed.positional, parsed.options);
    });
  });

  it("rejects unknown options before making an API request", async () => {
    const parsed = parseArgs(["episodes", "status", "--episode", "0123456789abcdef01234567", "--episod", "typo"]);
    await expect(execute(new ApiClient("http://127.0.0.1:1/api", 100), parsed.positional, parsed.options))
      .rejects.toThrow("Unknown option --episod");
  });

  it("requires explicit --replace to re-import an episode", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "novel-anime-cli-"));
    tempDirs.push(dir);
    const source = path.join(dir, "episode.md");
    await writeFile(source, "Episode source");
    let request = 0;
    await withApi((req, body) => {
      request++;
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/projects/0123456789abcdef01234567/episodes");
      expect(JSON.parse(body.toString())).toEqual({
        number: 1, title: "Episode 1", text: "Episode source", replace: request === 2,
      });
      return { _id: "abcdef0123456789abcdef01", number: 1 };
    }, async client => {
      for (const extra of [[], ["--replace"]]) {
        const parsed = parseArgs([
          "episodes", "import", "--project", "0123456789abcdef01234567", "--number", "1",
          "--title", "Episode 1", "--file", source, ...extra,
        ]);
        await execute(client, parsed.positional, parsed.options);
      }
    });
  });

  it("sets an ElevenLabs voice ID through the current HTTP API", async () => {
    await withApi((req, body) => {
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/characters/0123456789abcdef01234567/set-elevenlabs-voice");
      expect(JSON.parse(body.toString())).toEqual({ voiceId: "voice_test" });
      return { _id: "0123456789abcdef01234567", voice: { elevenLabsVoiceId: "voice_test" } };
    }, async client => {
      const parsed = parseArgs(["voice", "set-id", "--character", "0123456789abcdef01234567", "--voice-id", "voice_test"]);
      await expect(execute(client, parsed.positional, parsed.options)).resolves.toMatchObject({
        voice: { elevenLabsVoiceId: "voice_test" },
      });
    });
  });

  it("reads episode Dialogue production status through the HTTP API", async () => {
    await withApi((req, body) => {
      expect(req.method).toBe("GET");
      expect(req.url).toBe("/api/episodes/0123456789abcdef01234567/dialogue-production");
      expect(body.length).toBe(0);
      return { summary: { dialogueSceneCount: 2, readyDialogueSceneCount: 2, missingVoiceIds: [] }, scenes: [] };
    }, async client => {
      const parsed = parseArgs(["dialogue", "status", "--episode", "0123456789abcdef01234567"]);
      await expect(execute(client, parsed.positional, parsed.options)).resolves.toMatchObject({
        summary: { readyDialogueSceneCount: 2, missingVoiceIds: [] },
      });
    });
  });

  it("reads Dialogue lines for one scene", async () => {
    await withApi((req, body) => {
      expect(req.method).toBe("GET");
      expect(req.url).toBe("/api/scenes/0123456789abcdef01234567/elevenlabs-lines");
      expect(body.length).toBe(0);
      return { lines: [{ lineIndex: 1, text: "ไปกันเถอะ" }], speakers: [{ name: "ภาคิน", voiceId: "voice_test" }] };
    }, async client => {
      const parsed = parseArgs(["dialogue", "scene", "--scene", "0123456789abcdef01234567"]);
      await expect(execute(client, parsed.positional, parsed.options)).resolves.toMatchObject({ lines: [{ lineIndex: 1 }] });
    });
  });

  it("generates all ready Dialogue and voiceover scenes", async () => {
    await withApi((req, body) => {
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/episodes/0123456789abcdef01234567/generate-dialogue-audio");
      expect(JSON.parse(body.toString())).toEqual({ stability: 0.6, includeVoiceover: true });
      return { generatedSceneCount: 2, results: [] };
    }, async client => {
      const parsed = parseArgs([
        "dialogue", "generate-all", "--episode", "0123456789abcdef01234567",
        "--include-voiceover", "--stability", "0.6",
      ]);
      await expect(execute(client, parsed.positional, parsed.options)).resolves.toMatchObject({ generatedSceneCount: 2 });
    });
  });

  it("passes --force only when explicitly regenerating Dialogue", async () => {
    await withApi((req, body) => {
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/scenes/0123456789abcdef01234567/generate-elevenlabs-audio");
      expect(JSON.parse(body.toString())).toEqual({ force: true });
      return { generated: [] };
    }, async client => {
      const parsed = parseArgs([
        "dialogue", "generate", "--scene", "0123456789abcdef01234567", "--force",
      ]);
      await expect(execute(client, parsed.positional, parsed.options)).resolves.toEqual({ generated: [] });
    });
  });

  it("streams an export to a partial file and atomically renames it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "novel-anime-cli-"));
    tempDirs.push(dir);
    const output = path.join(dir, "EP01-package.zip");
    const payload = Buffer.from("streamed-zip-payload");
    const server = createServer((req, res) => {
      expect(req.url).toBe("/api/episodes/0123456789abcdef01234567/export-zip");
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Length", payload.length);
      res.setHeader("Content-Disposition", 'attachment; filename="EP01-package.zip"');
      res.end(payload);
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Test server did not bind");
    try {
      const client = new ApiClient(`http://127.0.0.1:${address.port}/api`, 2_000);
      const parsed = parseArgs([
        "export", "--episode", "0123456789abcdef01234567", "--format", "zip", "--output", output,
      ]);
      await expect(execute(client, parsed.positional, parsed.options)).resolves.toMatchObject({
        output, bytes: payload.length, filename: "EP01-package.zip",
      });
      expect(await readFile(output)).toEqual(payload);
      await expect(access(`${output}.partial`)).rejects.toThrow();
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it("uploads a local voice reference as multipart form data", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "novel-anime-cli-"));
    tempDirs.push(dir);
    const audio = path.join(dir, "reference.mp3");
    await writeFile(audio, Buffer.from([0x49, 0x44, 0x33, 1, 2, 3]));

    await withApi((req, body) => {
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/characters/0123456789abcdef01234567/audio-reference");
      expect(req.headers["content-type"]).toContain("multipart/form-data; boundary=");
      expect(body.toString("latin1")).toContain('name="audio"; filename="reference.mp3"');
      return { audioReference: "audio-ref/0123456789abcdef01234567/ref.mp3" };
    }, async client => {
      const parsed = parseArgs(["voice", "upload", "--character", "0123456789abcdef01234567", "--file", audio]);
      await expect(execute(client, parsed.positional, parsed.options)).resolves.toEqual({
        audioReference: "audio-ref/0123456789abcdef01234567/ref.mp3",
      });
    });
  });

  it("uploads an image resource to the shared backend registry", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "novel-anime-cli-"));
    tempDirs.push(dir);
    const image = path.join(dir, "subject.png");
    await writeFile(image, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    await withApi((req, body) => {
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/projects/0123456789abcdef01234567/reference-images");
      expect(req.headers["content-type"]).toContain("multipart/form-data; boundary=");
      const multipart = body.toString("latin1");
      expect(multipart).toContain('name="key"');
      expect(multipart).toContain('["character","abcdef"]');
      expect(multipart).toContain('name="image"; filename="subject.png"');
      return { id: "abcdef0123456789abcdef01", key: '["character","abcdef"]' };
    }, async client => {
      const parsed = parseArgs([
        "references", "upload", "--project", "0123456789abcdef01234567",
        "--key", '["character","abcdef"]', "--file", image,
      ]);
      await expect(execute(client, parsed.positional, parsed.options)).resolves.toMatchObject({
        key: '["character","abcdef"]',
      });
    });
  });

  it("configures the backend project workspace with an absolute folder", async () => {
    await withApi((req, body) => {
      expect(req.method).toBe("PUT");
      expect(req.url).toBe("/api/projects/0123456789abcdef01234567/workspace");
      expect(JSON.parse(body.toString())).toEqual({ path: "/tmp/novel-project" });
      return { configured: true, path: "/tmp/novel-project" };
    }, async client => {
      const parsed = parseArgs([
        "workspace", "set", "--project", "0123456789abcdef01234567", "--folder", "/tmp/novel-project",
      ]);
      await expect(execute(client, parsed.positional, parsed.options)).resolves.toEqual({
        configured: true, path: "/tmp/novel-project",
      });
    });
  });

  it("asks the backend to save a RunningHub clip into Footages", async () => {
    await withApi((req, body) => {
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/scenes/0123456789abcdef01234567/clips/EP01-S01-C01/save-footage?index=2");
      expect(body.length).toBe(0);
      return { video: { path: "/tmp/project/Footages/EP01-S01-C01-02.mp4", index: 2 } };
    }, async client => {
      const parsed = parseArgs([
        "video", "save", "--scene", "0123456789abcdef01234567", "--clip", "EP01-S01-C01", "--index", "2",
      ]);
      await expect(execute(client, parsed.positional, parsed.options)).resolves.toMatchObject({ video: { index: 2 } });
    });
  });

  it("reads episode BGM analysis through the HTTP API", async () => {
    await withApi((req, body) => {
      expect(req.method).toBe("GET");
      expect(req.url).toBe("/api/episodes/0123456789abcdef01234567/bgm-analysis");
      expect(body.length).toBe(0);
      return { analysis: { overallArc: "rising tension", cues: [] } };
    }, async client => {
      const parsed = parseArgs(["bgm", "status", "--episode", "0123456789abcdef01234567"]);
      await expect(execute(client, parsed.positional, parsed.options)).resolves.toMatchObject({
        analysis: { overallArc: "rising tension" },
      });
    });
  });

  it("generates a stored BGM cue with ten seconds of editing headroom", async () => {
    let request = 0;
    await withApi((req, body) => {
      request++;
      if (request === 1) {
        expect(req.method).toBe("GET");
        expect(req.url).toBe("/api/episodes/0123456789abcdef01234567/bgm-analysis");
        return { analysis: { cues: [{ cueNumber: 2, prompt: "Thai suspense strings", durationSec: 35 }] } };
      }
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/episodes/0123456789abcdef01234567/generate-lyria-cue");
      expect(JSON.parse(body.toString())).toEqual({ cueNumber: 2, prompt: "Thai suspense strings", durationSec: 45 });
      return { url: "/api/audio/cue2.mp3", actualDurationSec: 45 };
    }, async client => {
      const parsed = parseArgs(["bgm", "generate-cue", "--episode", "0123456789abcdef01234567", "--cue", "2"]);
      await expect(execute(client, parsed.positional, parsed.options)).resolves.toMatchObject({ url: "/api/audio/cue2.mp3" });
    });
  });

  it("saves generated BGM cues into the configured workspace", async () => {
    await withApi((req, body) => {
      expect(req.method).toBe("POST");
      expect(req.url).toBe("/api/episodes/0123456789abcdef01234567/save-bgm?cue=1");
      expect(body.length).toBe(0);
      return { saved: [{ cueNumber: 1, path: "/tmp/project/Footages/BGM/Cue01.mp3" }], skipped: [] };
    }, async client => {
      const parsed = parseArgs(["bgm", "save", "--episode", "0123456789abcdef01234567", "--cue", "1"]);
      await expect(execute(client, parsed.positional, parsed.options)).resolves.toMatchObject({
        saved: [{ cueNumber: 1 }], skipped: [],
      });
    });
  });

  it("attaches a validated picture path to an existing clip manifest", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "novel-anime-cli-"));
    tempDirs.push(dir);
    const manifest = path.join(dir, "manifest.json");
    const image = path.join(dir, "subject.png");
    await writeFile(image, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(manifest, JSON.stringify({ pictures: { "1": "" }, references: [{ index: 1 }], audios: [] }));

    const parsed = parseArgs(["references", "attach", "--manifest", manifest, "--slot", "1", "--file", image]);
    await execute(new ApiClient("http://127.0.0.1:1/api", 100), parsed.positional, parsed.options);
    const saved = JSON.parse(await readFile(manifest, "utf8"));
    expect(saved.pictures).toEqual({ "1": image });
  });

  it("rejects voice audio assigned to another character's picture slot", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "novel-anime-cli-"));
    tempDirs.push(dir);
    const manifest = path.join(dir, "manifest.json");
    const audio = path.join(dir, "voice.mp3");
    await writeFile(audio, Buffer.from([0x49, 0x44, 0x33, 1]));
    await writeFile(manifest, JSON.stringify({
      pictures: { "1": "/tmp/subject.png" },
      references: [{
        index: 1,
        role: "character",
        resourceKey: JSON.stringify(["outfit", "0123456789abcdef01234567", "default", 1]),
      }],
      audios: [],
    }));

    const parsed = parseArgs([
      "references", "attach", "--manifest", manifest,
      "--audio-character", "abcdef0123456789abcdef01", "--image-index", "1", "--file", audio,
    ]);
    await expect(execute(new ApiClient("http://127.0.0.1:1/api", 100), parsed.positional, parsed.options))
      .rejects.toThrow("does not belong to character");
  });
});
