#!/usr/bin/env node
/* global fetch, setTimeout */

import { Buffer } from "node:buffer";
import { createWriteStream, realpathSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { episodeNextAction, parseMarkdownSeason, type EpisodeStatus } from "./cliLogic.js";
import { characterImageKey, locationImageKey, outfitImageKeys, propImageKey } from "./utils/imageReferenceKeys.js";
import {
  MAX_REFERENCE_AUDIO_BYTES,
  MAX_REFERENCE_IMAGE_BYTES,
  supportedReferenceAudio,
  supportedReferenceImage,
} from "./utils/videoClipInputs.js";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Options = Map<string, string | true>;
type Job = { _id: string; status: string; stage?: string; progress?: number; statusMessage?: string; error?: string };

const DEFAULT_API_URL = "http://127.0.0.1:4101/api";
const TERMINAL_JOB_STATES = new Set(["succeeded", "failed", "interrupted", "cancelled"]);

export class CliError extends Error {
  constructor(readonly code: string, message: string, readonly exitCode = 2, readonly status?: number) {
    super(message);
  }
}

export class ApiClient {
  readonly baseUrl: string;
  constructor(baseUrl: string, private readonly requestTimeoutMs: number) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
  }

  async request<T = Json>(route: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body !== undefined && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    let response: Response;
    try {
      response = await fetch(this.baseUrl + route, {
        ...init,
        headers,
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (error) {
      const message = error instanceof Error && error.name === "TimeoutError"
        ? `API request timed out after ${Math.ceil(this.requestTimeoutMs / 1000)} seconds`
        : `Cannot connect to ${this.baseUrl}`;
      throw new CliError("CONNECTION_ERROR", message, 3);
    }

    const contentType = response.headers.get("content-type") ?? "";
    const body = contentType.includes("json")
      ? await response.json().catch(() => null)
      : await response.text().catch(() => "");
    if (!response.ok) {
      const apiMessage = body && typeof body === "object" && "error" in body && typeof body.error === "string"
        ? body.error : `API returned HTTP ${response.status}`;
      throw new CliError("API_ERROR", apiMessage, response.status >= 500 ? 5 : 4, response.status);
    }
    return body as T;
  }

  async download(route: string): Promise<{ bytes: Uint8Array; filename?: string; contentType?: string }> {
    let response: Response;
    try {
      response = await fetch(this.baseUrl + route, { signal: AbortSignal.timeout(this.requestTimeoutMs) });
    } catch {
      throw new CliError("CONNECTION_ERROR", `Cannot connect to ${this.baseUrl}`, 3);
    }
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: string } | null;
      throw new CliError("API_ERROR", body?.error ?? `API returned HTTP ${response.status}`, response.status >= 500 ? 5 : 4, response.status);
    }
    const disposition = response.headers.get("content-disposition") ?? "";
    return {
      bytes: new Uint8Array(await response.arrayBuffer()),
      filename: /filename="?([^";]+)"?/i.exec(disposition)?.[1],
      contentType: response.headers.get("content-type") ?? undefined,
    };
  }

  async downloadToFile(route: string, output: string): Promise<{ output: string; bytes: number; filename?: string; contentType?: string }> {
    const resolved = path.resolve(output);
    const partial = `${resolved}.partial`;
    await mkdir(path.dirname(resolved), { recursive: true });
    let response: Response;
    try {
      response = await fetch(this.baseUrl + route, { signal: AbortSignal.timeout(this.requestTimeoutMs) });
    } catch (error) {
      const message = error instanceof Error && error.name === "TimeoutError"
        ? `Download timed out after ${Math.ceil(this.requestTimeoutMs / 1000)} seconds`
        : `Cannot connect to ${this.baseUrl}`;
      throw new CliError("CONNECTION_ERROR", message, 3);
    }
    if (!response.ok || !response.body) {
      const body = await response.json().catch(() => null) as { error?: string } | null;
      throw new CliError("API_ERROR", body?.error ?? `API returned HTTP ${response.status}`, response.status >= 500 ? 5 : 4, response.status);
    }
    let bytes = 0;
    let reported = 0;
    const total = Number(response.headers.get("content-length") ?? 0);
    const progress = new Transform({ transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (bytes - reported >= 64 * 1024 * 1024) {
        reported = bytes;
        process.stderr.write(`downloaded ${(bytes / 1024 / 1024).toFixed(1)} MB${total ? ` / ${(total / 1024 / 1024).toFixed(1)} MB` : ""}\n`);
      }
      callback(null, chunk);
    } });
    try {
      await pipeline(Readable.fromWeb(response.body as any), progress, createWriteStream(partial));
      await rename(partial, resolved);
    } catch (error) {
      await rm(partial, { force: true }).catch(() => {});
      throw new CliError("DOWNLOAD_ERROR", error instanceof Error ? error.message : "Download failed", 5);
    }
    const disposition = response.headers.get("content-disposition") ?? "";
    return {
      output: resolved, bytes,
      filename: /filename="?([^";]+)"?/i.exec(disposition)?.[1],
      contentType: response.headers.get("content-type") ?? undefined,
    };
  }
}

export function parseArgs(argv: string[]) {
  const positional: string[] = [];
  const options: Options = new Map();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const equal = arg.indexOf("=");
    if (equal > 2) {
      options.set(arg.slice(2, equal), arg.slice(equal + 1));
      continue;
    }
    const name = arg.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      options.set(name, next);
      i++;
    } else {
      options.set(name, true);
    }
  }
  return { positional, options };
}

function option(options: Options, name: string): string | undefined {
  const value = options.get(name);
  return typeof value === "string" ? value : undefined;
}

function required(options: Options, name: string): string {
  const value = option(options, name);
  if (!value) throw new CliError("USAGE_ERROR", `Missing required option --${name}`);
  return value;
}

function positiveNumber(options: Options, name: string, fallback?: number): number {
  const value = option(options, name);
  if (value === undefined && fallback !== undefined) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new CliError("USAGE_ERROR", `--${name} must be a positive number`);
  return number;
}

function positiveInteger(options: Options, name: string): number {
  const number = positiveNumber(options, name);
  if (!Number.isSafeInteger(number)) throw new CliError("USAGE_ERROR", `--${name} must be a positive integer`);
  return number;
}

function boundedNumber(options: Options, name: string): number | undefined {
  const value = option(options, name);
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1) {
    throw new CliError("USAGE_ERROR", `--${name} must be between 0 and 1`);
  }
  return number;
}

function objectId(value: string, optionName: string): string {
  if (!/^[a-f0-9]{24}$/i.test(value)) throw new CliError("USAGE_ERROR", `--${optionName} must be a MongoDB object ID`);
  return value;
}

async function referenceFile(filename: string, kind: "image" | "audio") {
  const resolved = path.resolve(filename);
  let bytes: Buffer;
  try {
    bytes = await readFile(resolved);
  } catch (error) {
    throw new CliError("FILE_ERROR", `Cannot read ${kind} file ${resolved}: ${error instanceof Error ? error.message : String(error)}`);
  }
  const valid = kind === "image"
    ? supportedReferenceImage(resolved, bytes.length)
    : supportedReferenceAudio(resolved, bytes.length);
  if (!valid) {
    const rule = kind === "image"
      ? `PNG, JPG, or WebP up to ${MAX_REFERENCE_IMAGE_BYTES / 1_000_000} MB`
      : `MP3, WAV, M4A, AAC, OGG, or FLAC up to ${MAX_REFERENCE_AUDIO_BYTES / 1_000_000} MB`;
    throw new CliError("FILE_FORMAT_ERROR", `${resolved} must be ${rule}`);
  }
  return { resolved, bytes };
}

function jsonBody(value: unknown): RequestInit {
  return { method: "POST", body: JSON.stringify(value) };
}

function jsonMethod(method: "PATCH" | "PUT" | "DELETE", value: unknown): RequestInit {
  return { method, body: JSON.stringify(value) };
}

async function jsonObjectInput(options: Options): Promise<Record<string, unknown>> {
  const inline = option(options, "data");
  const filename = option(options, "data-file");
  if (!!inline === !!filename) throw new CliError("USAGE_ERROR", "Provide exactly one of --data or --data-file");
  let value: unknown;
  try {
    value = JSON.parse(inline ?? await readFile(filename!, "utf8"));
  } catch (error) {
    throw new CliError("JSON_FILE_ERROR", `Cannot read valid JSON${filename ? ` from ${filename}` : ""}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new CliError("JSON_FILE_ERROR", "Update data must contain one JSON object");
  }
  return value as Record<string, unknown>;
}

function encode(value: string) {
  return encodeURIComponent(value);
}

function referenceCharacterId(slot: { role?: string; resourceKey?: string } | undefined): string | undefined {
  if (!slot || slot.role !== "character" || !slot.resourceKey) return undefined;
  try {
    const key = JSON.parse(slot.resourceKey) as unknown;
    if (!Array.isArray(key) || !["character", "outfit"].includes(String(key[0]))) return undefined;
    return typeof key[1] === "string" ? key[1] : undefined;
  } catch {
    return undefined;
  }
}

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function waitForJob(client: ApiClient, id: string, timeoutSec: number): Promise<Job> {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    const job = await client.request<Job>(`/jobs/${encode(id)}`);
    if (TERMINAL_JOB_STATES.has(job.status)) {
      if (job.status !== "succeeded") throw new CliError("JOB_FAILED", job.error || `Job ended with status ${job.status}`, 6);
      return job;
    }
    process.stderr.write(`job ${id}: ${job.status} ${Math.round((job.progress ?? 0) * 100)}%${job.statusMessage ? ` · ${job.statusMessage}` : ""}\n`);
    await delay(1000);
  }
  throw new CliError("WAIT_TIMEOUT", `Job ${id} did not finish within ${timeoutSec} seconds`, 6);
}

async function waitForVideo(client: ApiClient, sceneId: string, clipCode: string, timeoutSec: number) {
  const deadline = Date.now() + timeoutSec * 1000;
  while (Date.now() < deadline) {
    const result = await client.request<{ job: { id: string; status: string; error?: string; videos?: string[] } | null }>(
      `/scenes/${encode(sceneId)}/clips/${encode(clipCode)}/runninghub`,
    );
    if (!result.job) throw new CliError("VIDEO_JOB_NOT_FOUND", "No RunningHub job exists for this clip", 4);
    if (["succeeded", "failed", "cancelled"].includes(result.job.status)) {
      if (result.job.status !== "succeeded") throw new CliError("VIDEO_JOB_FAILED", result.job.error || `Video job ended with status ${result.job.status}`, 6);
      return result.job;
    }
    process.stderr.write(`video ${result.job.id}: ${result.job.status}\n`);
    await delay(3000);
  }
  throw new CliError("WAIT_TIMEOUT", `Video job did not finish within ${timeoutSec} seconds`, 6);
}

const HELP = `novel-anime — HTTP CLI for the local Novel to Anime service

Global options:
  --api-url URL              Default: http://127.0.0.1:4101/api
  --request-timeout SEC      Default: 600
  --pretty                   Pretty-print JSON

Commands:
  health
  settings get|test-llm
  runninghub status|test
  storage status --project ID
  projects list
  projects get --project ID
  projects update --project ID (--data JSON|--data-file FILE)
  projects create --title TITLE [--story FILE|--outline FILE --episodes N]
  projects import-season --title TITLE --file FILE [--expected-episodes N]
  episodes list --project ID
  episodes get --episode ID
  episodes import --project ID --number N --file FILE [--title TITLE] [--replace]
  episodes status --episode ID
  episodes next-action --episode ID
  stage run --stage S1|S2|S3|S5 --episode ID [--wait] [--wait-timeout SEC]
  jobs get|wait --job ID
  bible list --project ID
  bible approve --type character|location|prop --id ID
  bible update --type character|location|prop --id ID (--data JSON|--data-file FILE)
  scenes list --episode ID
  scenes get --scene ID
  scenes update --scene ID (--data JSON|--data-file FILE)
  scenes set-characters --scene ID (--characters ID,ID|--clear)
  scenes approve --scene ID
  props create --project ID (--data JSON|--data-file FILE)
  shots list --scene ID
  shots get --shot ID
  shots update --shot ID (--data JSON|--data-file FILE)
  shots dialogue --shot ID --index N (--data JSON|--data-file FILE)
  shots generate-dialogue|review-dialogue --shot ID
  shots generate (--episode ID|--scene ID) [--skip-existing] [--wait]
  shots approve --scene ID
  dy generate (--episode ID|--scene ID) [--skip-existing]
  dy list --scene ID
  dy get --scene ID --clip CODE
  dy revise --scene ID --clip CODE --comment TEXT --version N --source-job ID
  references list --episode ID
  references manifest --scene ID --clip CODE --output FILE [--picture-1 FILE ... --picture-9 FILE]
  references attach --manifest FILE --slot N --file IMAGE
  references attach --manifest FILE --audio-character ID --image-index N --file AUDIO
  references upload --project ID --key RESOURCE_KEY --file IMAGE
  references assets --project ID
  references download --project ID --asset ID --output FILE
  references delete --project ID --asset ID
  references analyze --project ID --key RESOURCE_KEY --file IMAGE.jpg
  workspace status --project ID
  workspace set --project ID --folder /absolute/path
  workspace clear --project ID
  bgm status --episode ID
  bgm analyze --episode ID
  bgm scene-get --scene ID
  bgm scene-generate --scene ID
  bgm generate-cue --episode ID --cue N
  bgm set-audio --episode ID --cue N --url AUDIO_URL
  bgm save --episode ID [--cue N]
  voice status --character ID
  voice upload --character ID --file AUDIO
  voice download --character ID --output FILE
  voice delete --character ID
  voice set-id --character ID --voice-id ELEVENLABS_ID
  voice clear-id --character ID
  voice list-elevenlabs
  voice lines --scene ID
  voice generate --scene ID [--stability 0..1 --similarity-boost 0..1 --style 0..1]
  voice generate-voiceover --scene ID [--stability 0..1 --similarity-boost 0..1 --style 0..1]
  dialogue status --episode ID
  dialogue scene --scene ID
  dialogue voiceover --scene ID
  dialogue generate --scene ID [--force] [--stability 0..1 --similarity-boost 0..1 --style 0..1]
  dialogue generate-voiceover --scene ID [--force] [--stability 0..1 --similarity-boost 0..1 --style 0..1]
  dialogue generate-all --episode ID [--include-voiceover] [--force] [--stability 0..1 --similarity-boost 0..1 --style 0..1]
  video status|history --scene ID --clip CODE
  video submit --scene ID --clip CODE --manifest FILE [--wait]
  video save --scene ID --clip CODE [--index N]
  video download --job ID [--index N] --output FILE
  subtitles export --episode ID --output FILE
  qa --episode ID
  export --episode ID --format json|md|csv|zip --output FILE
`;

const GLOBAL_OPTIONS = new Set(["api-url", "request-timeout", "pretty", "help"]);
const COMMAND_OPTIONS: Record<string, readonly string[]> = {
  health: [], "settings get": [], "settings test-llm": [], "runninghub status": [], "runninghub test": [], "storage status": ["project"],
  "projects list": [], "projects get": ["project"], "projects update": ["project", "data", "data-file"],
  "projects create": ["title", "story", "outline", "episodes", "language", "genre"],
  "projects import-season": ["title", "file", "expected-episodes", "language", "genre"],
  "episodes list": ["project"], "episodes get": ["episode"],
  "episodes import": ["project", "number", "file", "title", "replace"],
  "episodes status": ["episode"], "episodes next-action": ["episode"],
  "stage run": ["stage", "episode", "wait", "wait-timeout", "target-duration"],
  "jobs get": ["job"], "jobs wait": ["job", "wait-timeout"],
  "bible list": ["project"], "bible approve": ["type", "id"], "bible update": ["type", "id", "data", "data-file"],
  "scenes list": ["episode"], "scenes get": ["scene"], "scenes update": ["scene", "data", "data-file"],
  "scenes set-characters": ["scene", "characters", "clear"], "scenes approve": ["scene"],
  "props create": ["project", "data", "data-file"],
  "shots list": ["scene"], "shots get": ["shot"], "shots update": ["shot", "data", "data-file"],
  "shots dialogue": ["shot", "index", "data", "data-file"], "shots generate-dialogue": ["shot"], "shots review-dialogue": ["shot"],
  "shots generate": ["episode", "scene", "skip-existing", "wait", "wait-timeout"], "shots approve": ["scene"],
  "dy generate": ["episode", "scene", "skip-existing"], "dy list": ["scene"], "dy get": ["scene", "clip"],
  "dy revise": ["scene", "clip", "comment", "version", "source-job"],
  "references list": ["episode"], "references manifest": ["scene", "clip", "output"],
  "references attach": ["manifest", "slot", "file", "audio-character", "image-index"],
  "references analyze": ["project", "key", "file"], "references upload": ["project", "key", "file"],
  "references assets": ["project"], "references download": ["project", "asset", "output"], "references delete": ["project", "asset"],
  "workspace status": ["project"], "workspace set": ["project", "folder"], "workspace clear": ["project"],
  "voice status": ["character"], "voice upload": ["character", "file"], "voice download": ["character", "output"],
  "voice delete": ["character"], "voice set-id": ["character", "voice-id"], "voice clear-id": ["character"],
  "voice list-elevenlabs": [], "voice lines": ["scene"],
  "voice generate": ["scene", "stability", "similarity-boost", "style"],
  "voice generate-voiceover": ["scene", "stability", "similarity-boost", "style"],
  "dialogue status": ["episode"], "dialogue scene": ["scene"], "dialogue voiceover": ["scene"],
  "dialogue generate": ["scene", "force", "stability", "similarity-boost", "style"],
  "dialogue generate-voiceover": ["scene", "force", "stability", "similarity-boost", "style"],
  "dialogue generate-all": ["episode", "include-voiceover", "force", "stability", "similarity-boost", "style"],
  "bgm status": ["episode"], "bgm analyze": ["episode"], "bgm scene-get": ["scene"], "bgm scene-generate": ["scene"],
  "bgm generate-cue": ["episode", "cue"], "bgm set-audio": ["episode", "cue", "url"], "bgm save": ["episode", "cue"],
  "video status": ["scene", "clip"], "video history": ["scene", "clip"], "video save": ["scene", "clip", "index"],
  "video download": ["job", "index", "output"], "video submit": ["scene", "clip", "manifest", "wait", "wait-timeout"],
  "subtitles export": ["episode", "output"], qa: ["episode"], export: ["episode", "format", "output"],
};

function validateCommandOptions(group: string, action: string | undefined, options: Options) {
  const key = [group, action].filter(Boolean).join(" ");
  const allowed = COMMAND_OPTIONS[key];
  if (!allowed) throw new CliError("USAGE_ERROR", `Unknown command: ${key}`);
  const commandOptions = new Set(allowed);
  for (const name of options.keys()) {
    if (GLOBAL_OPTIONS.has(name)) continue;
    if (key === "references manifest" && /^picture-[1-9]$/.test(name)) continue;
    if (!commandOptions.has(name)) throw new CliError("USAGE_ERROR", `Unknown option --${name} for ${key}`);
  }
}

export async function execute(client: ApiClient, positional: string[], options: Options): Promise<unknown> {
  const [group, action] = positional;
  if (!group || group === "help" || options.has("help")) return { help: HELP };
  if (positional.length > (COMMAND_OPTIONS[group] ? 1 : 2)) throw new CliError("USAGE_ERROR", `Unexpected argument: ${positional[2]}`);
  validateCommandOptions(group, action, options);

  if (group === "health") return client.request("/health");
  if (group === "settings" && action === "get") return client.request("/settings");
  if (group === "settings" && action === "test-llm") return client.request("/settings/llm/test", jsonBody({}));
  if (group === "runninghub" && action === "status") return client.request("/runninghub/settings");
  if (group === "runninghub" && action === "test") return client.request("/runninghub/test", jsonBody({}));
  if (group === "storage" && action === "status") {
    return client.request(`/projects/${encode(objectId(required(options, "project"), "project"))}/storage-status`);
  }

  if (group === "projects" && action === "list") return client.request("/projects");
  if (group === "projects" && action === "get") return client.request(`/projects/${encode(required(options, "project"))}`);
  if (group === "projects" && action === "update") {
    return client.request(`/projects/${encode(required(options, "project"))}`, jsonMethod("PATCH", await jsonObjectInput(options)));
  }
  if (group === "projects" && action === "create") {
    const title = required(options, "title");
    const story = option(options, "story");
    const outline = option(options, "outline");
    if (story && outline) throw new CliError("USAGE_ERROR", "Use either --story or --outline, not both");
    const source = story ?? outline;
    const body: Record<string, unknown> = { title, language: option(options, "language") ?? "th" };
    if (option(options, "genre")) body.genre = option(options, "genre");
    if (source) body.storySource = {
      mode: story ? "story" : "outline",
      text: await readFile(source, "utf8"),
      episodeCount: positiveNumber(options, "episodes"),
    };
    return client.request("/projects", jsonBody(body));
  }
  if (group === "projects" && action === "import-season") {
    const filename = required(options, "file");
    let parsed: ReturnType<typeof parseMarkdownSeason>;
    try {
      parsed = parseMarkdownSeason(await readFile(filename, "utf8"));
    } catch (error) {
      throw new CliError("SEASON_FORMAT_ERROR", error instanceof Error ? error.message : String(error));
    }
    const expected = option(options, "expected-episodes")
      ? positiveNumber(options, "expected-episodes") : undefined;
    if (expected !== undefined && parsed.episodes.length !== expected) {
      throw new CliError("SEASON_FORMAT_ERROR", `Expected ${expected} episodes but found ${parsed.episodes.length}`);
    }
    const project = await client.request<{ _id: string; title: string }>("/projects", jsonBody({
      title: required(options, "title"), language: option(options, "language") ?? "th",
      ...(option(options, "genre") && { genre: option(options, "genre") }),
    }));
    const imported: Array<{ _id: string; number: number; title: string }> = [];
    try {
      for (const episode of parsed.episodes) {
        process.stderr.write(`importing EP${String(episode.number).padStart(2, "0")} · ${episode.title}\n`);
        imported.push(await client.request<{ _id: string; number: number; title: string }>(
          `/projects/${encode(project._id)}/episodes`, jsonBody(episode),
        ));
      }
    } catch (error) {
      throw new CliError("SEASON_IMPORT_PARTIAL", `Project ${project._id} was created, but import stopped after ${imported.length}/${parsed.episodes.length} episodes: ${error instanceof Error ? error.message : String(error)}`, 6);
    }
    return {
      project, source: path.resolve(filename), episodeCount: imported.length,
      episodes: imported, bibleIncludedInEpisode: imported[0]?.number ?? null,
    };
  }

  if (group === "episodes" && action === "list") return client.request(`/projects/${encode(required(options, "project"))}/episodes`);
  if (group === "episodes" && action === "get") return client.request(`/episodes/${encode(required(options, "episode"))}`);
  if (group === "episodes" && action === "import") {
    const projectId = required(options, "project");
    const number = positiveNumber(options, "number");
    const text = await readFile(required(options, "file"), "utf8");
    return client.request(`/projects/${encode(projectId)}/episodes`, jsonBody({
      number, title: option(options, "title") ?? "", text, replace: options.has("replace"),
    }));
  }
  if (group === "episodes" && (action === "status" || action === "next-action")) {
    const episodeId = required(options, "episode");
    const status = await client.request<EpisodeStatus>(`/episodes/${encode(episodeId)}/status`);
    return action === "status" ? status : { ...episodeNextAction(status), status };
  }

  if (group === "stage" && action === "run") {
    const episodeId = required(options, "episode");
    const stage = required(options, "stage").toUpperCase();
    if (!["S1", "S2", "S3", "S5"].includes(stage)) throw new CliError("USAGE_ERROR", "--stage must be S1, S2, S3, or S5");
    const targetDuration = option(options, "target-duration");
    const created = await client.request<{ jobId: string }>(`/episodes/${encode(episodeId)}/run/${stage}`,
      jsonBody(targetDuration ? { targetDurationSec: positiveNumber(options, "target-duration") } : {}));
    return options.has("wait") ? waitForJob(client, created.jobId, positiveNumber(options, "wait-timeout", 1800)) : created;
  }

  if (group === "jobs" && ["get", "wait"].includes(action)) {
    const id = required(options, "job");
    return action === "wait"
      ? waitForJob(client, id, positiveNumber(options, "wait-timeout", 1800))
      : client.request(`/jobs/${encode(id)}`);
  }

  if (group === "bible" && action === "list") {
    const projectId = encode(required(options, "project"));
    const [characters, locations, props] = await Promise.all([
      client.request(`/projects/${projectId}/characters`),
      client.request(`/projects/${projectId}/locations`),
      client.request(`/projects/${projectId}/props`),
    ]);
    return { characters, locations, props };
  }
  if (group === "bible" && action === "approve") {
    const type = required(options, "type");
    const route = type === "character" ? "characters" : type === "location" ? "locations" : type === "prop" ? "props" : null;
    if (!route) throw new CliError("USAGE_ERROR", "--type must be character, location, or prop");
    return client.request(`/${route}/${encode(required(options, "id"))}/approve`, jsonBody({}));
  }
  if (group === "bible" && action === "update") {
    const type = required(options, "type");
    const route = type === "character" ? "characters" : type === "location" ? "locations" : type === "prop" ? "props" : null;
    if (!route) throw new CliError("USAGE_ERROR", "--type must be character, location, or prop");
    return client.request(`/${route}/${encode(required(options, "id"))}`, jsonMethod("PATCH", await jsonObjectInput(options)));
  }

  if (group === "scenes" && action === "list") return client.request(`/episodes/${encode(required(options, "episode"))}/scenes`);
  if (group === "scenes" && action === "get") return client.request(`/scenes/${encode(required(options, "scene"))}`);
  if (group === "scenes" && action === "update") {
    return client.request(`/scenes/${encode(required(options, "scene"))}`, jsonMethod("PATCH", await jsonObjectInput(options)));
  }
  if (group === "scenes" && action === "set-characters") {
    const list = option(options, "characters");
    const clear = options.has("clear");
    if ((list !== undefined) === clear) throw new CliError("USAGE_ERROR", "Provide exactly one of --characters or --clear");
    const characterIds = clear ? [] : [...new Set(list!.split(",").map(value => value.trim()).filter(Boolean)
      .map(value => objectId(value, "characters")))];
    if (!clear && !characterIds.length) throw new CliError("USAGE_ERROR", "--characters must contain at least one MongoDB object ID");
    return client.request(`/scenes/${encode(objectId(required(options, "scene"), "scene"))}`,
      jsonMethod("PATCH", { characterIds }));
  }
  if (group === "scenes" && action === "approve") return client.request(`/scenes/${encode(required(options, "scene"))}/approve`, jsonBody({}));

  if (group === "props" && action === "create") {
    const projectId = objectId(required(options, "project"), "project");
    return client.request(`/projects/${encode(projectId)}/props`, jsonBody(await jsonObjectInput(options)));
  }

  if (group === "shots" && action === "list") return client.request(`/scenes/${encode(required(options, "scene"))}/shots`);
  if (group === "shots" && action === "get") return client.request(`/shots/${encode(required(options, "shot"))}`);
  if (group === "shots" && action === "update") {
    return client.request(`/shots/${encode(required(options, "shot"))}`, jsonMethod("PATCH", await jsonObjectInput(options)));
  }
  if (group === "shots" && action === "dialogue") {
    const index = Number(required(options, "index"));
    if (!Number.isSafeInteger(index) || index < 0) throw new CliError("USAGE_ERROR", "--index must be a non-negative integer");
    return client.request(`/shots/${encode(required(options, "shot"))}/dialogue/${index}`, jsonMethod("PATCH", await jsonObjectInput(options)));
  }
  if (group === "shots" && ["generate-dialogue", "review-dialogue"].includes(action)) {
    return client.request(`/shots/${encode(required(options, "shot"))}/${action}`, jsonBody({}));
  }
  if (group === "shots" && action === "generate") {
    const episode = option(options, "episode");
    const scene = option(options, "scene");
    if (!!episode === !!scene) throw new CliError("USAGE_ERROR", "Provide exactly one of --episode or --scene");
    if (scene) return client.request(`/scenes/${encode(scene)}/generate-shots`, jsonBody({}));
    const route = `/episodes/${encode(episode!)}/generate-shots?skipExisting=${options.has("skip-existing")}`;
    const created = await client.request<{ jobId?: string }>(route, jsonBody({}));
    return options.has("wait") && created.jobId
      ? waitForJob(client, created.jobId, positiveNumber(options, "wait-timeout", 1800)) : created;
  }
  if (group === "shots" && action === "approve") return client.request(`/scenes/${encode(required(options, "scene"))}/approve-shots`, jsonBody({}));

  if (group === "dy" && action === "generate") {
    const episode = option(options, "episode");
    const scene = option(options, "scene");
    if (!!episode === !!scene) throw new CliError("USAGE_ERROR", "Provide exactly one of --episode or --scene");
    return episode
      ? client.request(`/episodes/${encode(episode)}/generate-all-prompts?skipExisting=${options.has("skip-existing")}`, jsonBody({}))
      : client.request(`/scenes/${encode(scene!)}/generate-prompt`, jsonBody({}));
  }
  if (group === "dy" && action === "list") return client.request(`/scenes/${encode(required(options, "scene"))}/clips`);
  if (group === "dy" && action === "get") {
    const sceneId = required(options, "scene");
    const clipCode = required(options, "clip");
    const scene = await client.request<{ clips?: Array<{ clipCode?: string }> }>(`/scenes/${encode(sceneId)}/clips`);
    const clip = scene.clips?.find(item => item.clipCode === clipCode);
    if (!clip) throw new CliError("CLIP_NOT_FOUND", `Clip ${clipCode} was not found in scene ${sceneId}`, 4, 404);
    return clip;
  }
  if (group === "dy" && action === "revise") {
    return client.request(`/scenes/${encode(required(options, "scene"))}/clips/${encode(required(options, "clip"))}/revise-prompt`,
      jsonBody({
        comment: required(options, "comment"),
        promptVersion: positiveNumber(options, "version"),
        sourceJobId: required(options, "source-job"),
      }));
  }

  if (group === "references" && action === "list") {
    const episodeId = required(options, "episode");
    const [episode, status] = await Promise.all([
      client.request<{ projectId: string; number: number }>(`/episodes/${encode(episodeId)}`),
      client.request<EpisodeStatus & { bible?: { characterIds?: string[]; locationIds?: string[] } }>(`/episodes/${encode(episodeId)}/status`),
    ]);
    const projectId = episode.projectId;
    const [allCharacters, allLocations, allProps] = await Promise.all([
      client.request<Array<{ _id: string; name: string; characterSheetPrompt?: string; outfits?: { name?: string; outfitSheetPrompt?: string }[] }>>(`/projects/${encode(projectId)}/characters`),
      client.request<Array<{ _id: string; name: string; masterPrompt?: string }>>(`/projects/${encode(projectId)}/locations`),
      client.request<Array<{ _id: string; name: string; visualPrompt?: string }>>(`/projects/${encode(projectId)}/props`),
    ]);
    const characterIds = new Set(status.bible?.characterIds ?? []);
    const locationIds = new Set(status.bible?.locationIds ?? []);
    const characters = allCharacters.filter(character => characterIds.has(character._id));
    const locations = allLocations.filter(location => locationIds.has(location._id));
    const items = [
      ...characters.flatMap(character => {
        if (!character.outfits?.length) return [{
          type: "character", entityId: character._id, name: character.name,
          key: characterImageKey(character._id), prompt: character.characterSheetPrompt ?? "",
        }];
        const keys = outfitImageKeys(character);
        return character.outfits.map((outfit, index) => ({
          type: "outfit", entityId: character._id, name: character.name,
          outfit: outfit.name ?? "", key: keys[index], prompt: outfit.outfitSheetPrompt ?? "",
        }));
      }),
      ...locations.map(location => ({
        type: "location", entityId: location._id, name: location.name,
        key: locationImageKey(location._id), prompt: location.masterPrompt ?? "",
      })),
      ...allProps.map(prop => ({
        type: "prop", entityId: prop._id, name: prop.name,
        key: propImageKey(prop._id), prompt: prop.visualPrompt ?? "",
      })),
    ];
    return {
      projectId, episodeId, episodeNumber: episode.number, total: items.length, items,
      note: "The browser keeps local file links separately. Use these resource keys for image analysis, and create a per-clip manifest before RunningHub submission.",
    };
  }
  if (group === "references" && action === "manifest") {
    const sceneId = required(options, "scene");
    const clipCode = required(options, "clip");
    const output = required(options, "output");
    const scene = await client.request<{ clips?: Array<{ clipCode?: string; referenceSlots?: Array<{ index: number; name?: string; role?: string; resourceKey?: string }> }> }>(
      `/scenes/${encode(sceneId)}/clips`,
    );
    const clip = scene.clips?.find(item => item.clipCode === clipCode);
    if (!clip) throw new CliError("CLIP_NOT_FOUND", `Clip ${clipCode} was not found`, 4, 404);
    const slots = [...(clip.referenceSlots ?? [])].sort((a, b) => a.index - b.index);
    const pictures: Record<string, string> = {};
    for (const slot of slots) {
      const filename = option(options, `picture-${slot.index}`);
      pictures[String(slot.index)] = filename ? (await referenceFile(filename, "image")).resolved : "";
    }
    const manifest = {
      sceneId, clipCode,
      pictures,
      references: slots,
      audios: [],
    };
    await mkdir(path.dirname(path.resolve(output)), { recursive: true });
    await writeFile(output, JSON.stringify(manifest, null, 2) + "\n");
    return { output: path.resolve(output), requiredPictures: slots.length, manifest };
  }
  if (group === "references" && action === "attach") {
    const manifestPath = path.resolve(required(options, "manifest"));
    let manifest: {
      pictures?: Record<string, string>;
      audios?: { charId: string; imageIndex: number; file: string }[];
      references?: { index: number; role?: string; resourceKey?: string }[];
    };
    try {
      manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    } catch (error) {
      throw new CliError("MANIFEST_ERROR", `Cannot read manifest ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const slotValue = option(options, "slot");
    const audioCharacter = option(options, "audio-character");
    if (!!slotValue === !!audioCharacter) {
      throw new CliError("USAGE_ERROR", "Provide either --slot for a picture or --audio-character for a voice reference");
    }
    const filename = required(options, "file");
    if (slotValue) {
      const slot = positiveInteger(options, "slot");
      if (slot > 9 || !manifest.pictures || !(String(slot) in manifest.pictures)) {
        throw new CliError("MANIFEST_ERROR", `Picture slot ${slot} is not required by this manifest`);
      }
      manifest.pictures[String(slot)] = (await referenceFile(filename, "image")).resolved;
    } else {
      const charId = objectId(audioCharacter!, "audio-character");
      const imageIndex = positiveInteger(options, "image-index");
      if (imageIndex > 9 || !manifest.pictures || !(String(imageIndex) in manifest.pictures)) {
        throw new CliError("MANIFEST_ERROR", `Audio image index ${imageIndex} is not a required picture slot`);
      }
      const expectedCharacterId = referenceCharacterId(manifest.references?.find(item => item.index === imageIndex));
      if (expectedCharacterId !== charId) {
        throw new CliError("MANIFEST_ERROR", `Picture slot ${imageIndex} does not belong to character ${charId}`);
      }
      const audio = (await referenceFile(filename, "audio")).resolved;
      manifest.audios = (manifest.audios ?? []).filter(item => item.charId !== charId);
      if (manifest.audios.length >= 3) throw new CliError("MANIFEST_ERROR", "A clip supports at most 3 voice references");
      manifest.audios.push({ charId, imageIndex, file: audio });
    }
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
    return { output: manifestPath, manifest };
  }
  if (group === "references" && action === "analyze") {
    const file = required(options, "file");
    if (!/\.jpe?g$/i.test(file)) throw new CliError("IMAGE_FORMAT_ERROR", "Reference analysis currently requires a JPEG file");
    const bytes = await readFile(file);
    if (bytes.length < 5 || bytes.subarray(0, 3).toString("hex") !== "ffd8ff" || bytes.subarray(-2).toString("hex") !== "ffd9") {
      throw new CliError("IMAGE_FORMAT_ERROR", "The selected file is not a complete JPEG image");
    }
    return client.request(`/projects/${encode(required(options, "project"))}/image-reference?key=${encode(required(options, "key"))}`, {
      method: "POST", headers: { "Content-Type": "image/jpeg" }, body: new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }),
    });
  }
  if (group === "references" && action === "upload") {
    const projectId = objectId(required(options, "project"), "project");
    const file = await referenceFile(required(options, "file"), "image");
    const form = new FormData();
    form.set("key", required(options, "key"));
    form.set("image", new Blob([new Uint8Array(file.bytes)]), path.basename(file.resolved));
    return client.request(`/projects/${encode(projectId)}/reference-images`, { method: "POST", body: form });
  }
  if (group === "references" && action === "assets") {
    return client.request(`/projects/${encode(objectId(required(options, "project"), "project"))}/reference-images`);
  }
  if (group === "references" && action === "download") {
    const projectId = objectId(required(options, "project"), "project");
    const assetId = objectId(required(options, "asset"), "asset");
    const output = path.resolve(required(options, "output"));
    const result = await client.download(`/projects/${encode(projectId)}/reference-images/${encode(assetId)}/file`);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, result.bytes);
    return { output, bytes: result.bytes.byteLength, contentType: result.contentType };
  }
  if (group === "references" && action === "delete") {
    const projectId = objectId(required(options, "project"), "project");
    const assetId = objectId(required(options, "asset"), "asset");
    return client.request(`/projects/${encode(projectId)}/reference-images/${encode(assetId)}`, { method: "DELETE" });
  }

  if (group === "voice" && action === "status") {
    const character = await client.request<{ _id: string; name?: string; voice?: unknown }>(
      `/characters/${encode(objectId(required(options, "character"), "character"))}`,
    );
    return { characterId: character._id, name: character.name ?? "", voice: character.voice ?? null };
  }

  if (group === "workspace" && action === "status") {
    return client.request(`/projects/${encode(objectId(required(options, "project"), "project"))}/workspace`);
  }
  if (group === "workspace" && action === "set") {
    const folder = required(options, "folder");
    if (!path.isAbsolute(folder)) throw new CliError("USAGE_ERROR", "--folder must be an absolute path");
    return client.request(
      `/projects/${encode(objectId(required(options, "project"), "project"))}/workspace`,
      { method: "PUT", body: JSON.stringify({ path: path.resolve(folder) }) },
    );
  }
  if (group === "workspace" && action === "clear") {
    return client.request(`/projects/${encode(objectId(required(options, "project"), "project"))}/workspace`, { method: "DELETE" });
  }
  if (group === "voice" && action === "upload") {
    const characterId = objectId(required(options, "character"), "character");
    const file = await referenceFile(required(options, "file"), "audio");
    const form = new FormData();
    form.set("audio", new Blob([new Uint8Array(file.bytes)]), path.basename(file.resolved));
    return client.request(`/characters/${encode(characterId)}/audio-reference`, { method: "POST", body: form });
  }
  if (group === "voice" && action === "download") {
    const characterId = objectId(required(options, "character"), "character");
    const output = path.resolve(required(options, "output"));
    const result = await client.download(`/characters/${encode(characterId)}/audio-reference`);
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, result.bytes);
    return { output, bytes: result.bytes.byteLength, contentType: result.contentType };
  }
  if (group === "voice" && action === "delete") {
    return client.request(`/characters/${encode(objectId(required(options, "character"), "character"))}/audio-reference`, { method: "DELETE" });
  }
  if (group === "voice" && ["set-id", "clear-id"].includes(action)) {
    const voiceId = action === "clear-id" ? "" : required(options, "voice-id");
    return client.request(
      `/characters/${encode(objectId(required(options, "character"), "character"))}/set-elevenlabs-voice`,
      jsonBody({ voiceId }),
    );
  }
  if (group === "voice" && action === "list-elevenlabs") return client.request("/elevenlabs/voices");
  if (group === "voice" && action === "lines") {
    return client.request(`/scenes/${encode(objectId(required(options, "scene"), "scene"))}/elevenlabs-lines`);
  }
  if (group === "voice" && ["generate", "generate-voiceover"].includes(action)) {
    const body = {
      ...(boundedNumber(options, "stability") !== undefined && { stability: boundedNumber(options, "stability") }),
      ...(boundedNumber(options, "similarity-boost") !== undefined && { similarityBoost: boundedNumber(options, "similarity-boost") }),
      ...(boundedNumber(options, "style") !== undefined && { style: boundedNumber(options, "style") }),
    };
    const route = action === "generate" ? "generate-elevenlabs-audio" : "generate-voiceover-audio";
    return client.request(`/scenes/${encode(objectId(required(options, "scene"), "scene"))}/${route}`, jsonBody(body));
  }

  if (group === "dialogue" && action === "status") {
    return client.request(`/episodes/${encode(objectId(required(options, "episode"), "episode"))}/dialogue-production`);
  }
  if (group === "dialogue" && ["scene", "voiceover"].includes(action)) {
    const route = action === "scene" ? "elevenlabs-lines" : "voiceover-lines";
    return client.request(`/scenes/${encode(objectId(required(options, "scene"), "scene"))}/${route}`);
  }
  if (group === "dialogue" && ["generate", "generate-voiceover", "generate-all"].includes(action)) {
    const body = {
      ...(boundedNumber(options, "stability") !== undefined && { stability: boundedNumber(options, "stability") }),
      ...(boundedNumber(options, "similarity-boost") !== undefined && { similarityBoost: boundedNumber(options, "similarity-boost") }),
      ...(boundedNumber(options, "style") !== undefined && { style: boundedNumber(options, "style") }),
      ...(action === "generate-all" && { includeVoiceover: options.has("include-voiceover") }),
      ...(options.has("force") && { force: true }),
    };
    if (action === "generate-all") {
      return client.request(`/episodes/${encode(objectId(required(options, "episode"), "episode"))}/generate-dialogue-audio`, jsonBody(body));
    }
    const route = action === "generate" ? "generate-elevenlabs-audio" : "generate-voiceover-audio";
    return client.request(`/scenes/${encode(objectId(required(options, "scene"), "scene"))}/${route}`, jsonBody(body));
  }

  if (group === "bgm" && ["status", "analyze"].includes(action)) {
    const episodeId = objectId(required(options, "episode"), "episode");
    return client.request(`/episodes/${encode(episodeId)}/${action === "status" ? "bgm-analysis" : "analyze-bgm"}`, {
      ...(action === "analyze" && { method: "POST" }),
    });
  }
  if (group === "bgm" && ["scene-get", "scene-generate"].includes(action)) {
    const sceneId = objectId(required(options, "scene"), "scene");
    return client.request(`/scenes/${encode(sceneId)}/${action === "scene-get" ? "bgm" : "generate-bgm"}`, {
      ...(action === "scene-generate" && { method: "POST" }),
    });
  }
  if (group === "bgm" && action === "generate-cue") {
    const episodeId = objectId(required(options, "episode"), "episode");
    const cueNumber = positiveInteger(options, "cue");
    const current = await client.request<{ analysis: { cues: { cueNumber: number; prompt: string; durationSec: number }[] } | null }>(
      `/episodes/${encode(episodeId)}/bgm-analysis`,
    );
    const cue = current.analysis?.cues.find(item => item.cueNumber === cueNumber);
    if (!cue) throw new CliError("BGM_CUE_NOT_FOUND", `BGM cue ${cueNumber} was not found; run bgm analyze first`, 4);
    return client.request(`/episodes/${encode(episodeId)}/generate-lyria-cue`, jsonBody({
      cueNumber, prompt: cue.prompt, durationSec: cue.durationSec + 10,
    }));
  }
  if (group === "bgm" && action === "set-audio") {
    const episodeId = objectId(required(options, "episode"), "episode");
    const cueNumber = positiveInteger(options, "cue");
    return client.request(`/episodes/${encode(episodeId)}/bgm-cue/${cueNumber}/audio-url`, jsonMethod("PATCH", {
      audioUrl: required(options, "url"),
    }));
  }
  if (group === "bgm" && action === "save") {
    const episodeId = objectId(required(options, "episode"), "episode");
    const cue = option(options, "cue") ? positiveInteger(options, "cue") : undefined;
    return client.request(`/episodes/${encode(episodeId)}/save-bgm${cue ? `?cue=${cue}` : ""}`, { method: "POST" });
  }

  if (group === "video" && ["status", "history"].includes(action)) {
    const scene = encode(required(options, "scene"));
    const clip = encode(required(options, "clip"));
    return client.request(`/scenes/${scene}/clips/${clip}/runninghub${action === "history" ? "/history" : ""}`);
  }
  if (group === "video" && action === "save") {
    const sceneId = objectId(required(options, "scene"), "scene");
    const clipCode = required(options, "clip");
    const index = option(options, "index") ? positiveInteger(options, "index") : 1;
    return client.request(`/scenes/${encode(sceneId)}/clips/${encode(clipCode)}/save-footage?index=${index}`, { method: "POST" });
  }
  if (group === "video" && action === "download") {
    const jobId = objectId(required(options, "job"), "job");
    const index = option(options, "index") ? positiveInteger(options, "index") : 1;
    return client.downloadToFile(`/runninghub/jobs/${encode(jobId)}/footage/${index}`, required(options, "output"));
  }
  if (group === "video" && action === "submit") {
    const sceneId = required(options, "scene");
    const clipCode = required(options, "clip");
    const manifestPath = required(options, "manifest");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
      pictures?: Record<string, string>;
      audios?: { charId: string; imageIndex: number; file: string }[];
    };
    const scene = await client.request<{ clips?: Array<{ clipCode?: string; promptVersion?: number; referenceSlots?: { index: number; role?: string; resourceKey?: string }[] }> }>(
      `/scenes/${encode(sceneId)}/clips`,
    );
    const clip = scene.clips?.find(item => item.clipCode === clipCode);
    if (!clip) throw new CliError("CLIP_NOT_FOUND", `Clip ${clipCode} was not found`, 4, 404);
    const form = new FormData();
    form.set("promptVersion", String(clip.promptVersion ?? 1));
    const manifestDir = path.dirname(path.resolve(manifestPath));
    for (const slot of clip.referenceSlots ?? []) {
      const filename = manifest.pictures?.[String(slot.index)];
      if (!filename) throw new CliError("MANIFEST_ERROR", `Missing pictures.${slot.index} in ${manifestPath}`);
      const file = await referenceFile(path.isAbsolute(filename) ? filename : path.join(manifestDir, filename), "image");
      form.set(`picture-${slot.index}`, new Blob([new Uint8Array(file.bytes)]), path.basename(file.resolved));
    }
    for (const audio of manifest.audios ?? []) {
      const charId = objectId(audio.charId, "audio charId");
      if (!Number.isSafeInteger(audio.imageIndex) || audio.imageIndex < 1 || audio.imageIndex > 9) {
        throw new CliError("MANIFEST_ERROR", "Audio imageIndex must be an integer from 1 to 9");
      }
      const expectedCharacterId = referenceCharacterId(clip.referenceSlots?.find(slot => slot.index === audio.imageIndex));
      if (expectedCharacterId !== charId) {
        throw new CliError("MANIFEST_ERROR", `Picture slot ${audio.imageIndex} does not belong to character ${charId}`);
      }
      const file = await referenceFile(path.isAbsolute(audio.file) ? audio.file : path.join(manifestDir, audio.file), "audio");
      form.set(`audio-${charId}-${audio.imageIndex}`, new Blob([new Uint8Array(file.bytes)]), path.basename(file.resolved));
    }
    const created = await client.request<{ job: { id: string; status: string } }>(
      `/scenes/${encode(sceneId)}/clips/${encode(clipCode)}/runninghub`, { method: "POST", body: form },
    );
    return options.has("wait")
      ? waitForVideo(client, sceneId, clipCode, positiveNumber(options, "wait-timeout", 3600)) : created;
  }

  if (group === "qa") return client.request(`/episodes/${encode(required(options, "episode"))}/qa`);

  if (group === "subtitles" && action === "export") {
    const episodeId = objectId(required(options, "episode"), "episode");
    const result = await client.request<{ filename: string; text: string; cueCount: number }>(`/episodes/${encode(episodeId)}/subtitles`);
    const output = path.resolve(required(options, "output"));
    await mkdir(path.dirname(output), { recursive: true });
    await writeFile(output, result.text, "utf8");
    return { output, filename: result.filename, cueCount: result.cueCount, bytes: Buffer.byteLength(result.text) };
  }

  if (group === "export") {
    const episode = required(options, "episode");
    const format = required(options, "format");
    if (!["json", "md", "csv", "zip"].includes(format)) throw new CliError("USAGE_ERROR", "--format must be json, md, csv, or zip");
    const output = required(options, "output");
    return client.downloadToFile(`/episodes/${encode(episode)}/${format === "zip" ? "export-zip" : `export?format=${format}`}`, output);
  }

  throw new CliError("USAGE_ERROR", `Unknown command: ${positional.join(" ")}`);
}

async function main() {
  const { positional, options } = parseArgs(process.argv.slice(2));
  if (positional[0] === "help" || options.has("help") || positional.length === 0) {
    process.stdout.write(HELP);
    return;
  }
  const apiUrl = option(options, "api-url") ?? process.env.NOVEL_ANIME_API_URL ?? DEFAULT_API_URL;
  const requestTimeoutMs = positiveNumber(options, "request-timeout", 600) * 1000;
  const client = new ApiClient(apiUrl, requestTimeoutMs);
  try {
    const data = await execute(client, positional, options);
    process.stdout.write(JSON.stringify({ ok: true, command: positional.join(" "), data }, null, options.has("pretty") ? 2 : 0) + "\n");
  } catch (error) {
    const failure = error instanceof CliError ? error : new CliError("UNEXPECTED_ERROR", error instanceof Error ? error.message : String(error), 1);
    process.stdout.write(JSON.stringify({ ok: false, error: {
      code: failure.code, message: failure.message, ...(failure.status && { status: failure.status }),
    } }, null, options.has("pretty") ? 2 : 0) + "\n");
    process.exitCode = failure.exitCode;
  }
}

let invokedAsMain = false;
if (process.argv[1]) {
  try {
    invokedAsMain = realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    invokedAsMain = false;
  }
}
if (invokedAsMain) await main();
