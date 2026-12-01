# Local production service

The production service exposes both the React application and the API through
one Fastify process:

- Application: `http://127.0.0.1:4101`
- API: `http://127.0.0.1:4101/api`
- Health check: `http://127.0.0.1:4101/api/health`

## Project media storage

Persistent media is isolated by project:

```text
data/projects/<projectId>/
├── images/references/
├── audio/voice-references/
├── audio/dialogue/
├── audio/bgm/
├── videos/runninghub/
├── manifests/
├── exports/
└── cache/             ← generated previews and other reproducible files
```

The service migrates the previous `data/assets`, `data/audio`, `data/manifests`
and `data/exports` layouts on startup and updates stored media URLs. Step 5's
browser folder remains an external editing workspace. It receives a
`.novel-to-anime-project.json` marker so the UI cannot accidentally map one
folder to two projects.

## Automatic cache cleanup

The server runs cache cleanup at startup and every hour. Files under the
global `data/cache` and each project's `cache` directory are removed after 7
days. After an episode package ZIP is built successfully, that project's cache
is scheduled for removal within 3 days, including cache created or reused after
the export completed.

Persistent source/output folders (`images`, `audio`, `videos`, `manifests`,
`exports`) are never included in cache deletion. RunningHub source videos have
a separate safe lifecycle: superseded takes are removed after 7 days; failed or
orphaned jobs after 3 days; the latest take 7 days after it has both been packed
into a successful ZIP and copied to Step 5 `Footages`; or after 14 days when it
was packed but no workspace copy exists. Task IDs, remote source URLs and
cleanup timestamps remain in MongoDB.

At 80% disk use, superseded takes are removed immediately. At 90%, the system
may also remove latest takes that are already present in both ZIP and
`Footages`. It never removes a latest take that has not been exported. Stale
`.partial` download/transcode files are removed after 7 days. Configure the
policy with the cache and video cleanup variables listed in `.env.example`.

## Install or rebuild

```bash
npm run service:install
```

This command installs missing dependencies, creates a production build, writes
`~/Library/LaunchAgents/com.alekpr.novel-to-anime.plist`, and starts the
LaunchAgent. The service starts automatically whenever this macOS user logs in
and restarts if the server exits unexpectedly.

MongoDB must be running as a Homebrew service before installation.

## Status

```bash
npm run service:status
```

Runtime logs are stored in:

- `data/logs/service.out.log`
- `data/logs/service.err.log`

## Remove the automatic service

```bash
npm run service:uninstall
```

Uninstalling the LaunchAgent does not delete project data, generated media, or
logs.

## Agent CLI

The `novel-anime` CLI calls the local HTTP API and writes machine-readable JSON
to stdout. Progress messages for long-running jobs are written to stderr.

```bash
novel-anime health --pretty
novel-anime settings get --pretty
novel-anime runninghub status --pretty
novel-anime projects list --pretty
novel-anime projects import-season --title "Test Season" --file /absolute/path/season.md --expected-episodes 30
novel-anime episodes next-action --episode EPISODE_ID --pretty
novel-anime scenes set-characters --scene SCENE_ID --characters CHARACTER_ID,CHARACTER_ID
novel-anime props create --project PROJECT_ID --data '{"name":"REBUILD","category":"document"}'
novel-anime references list --episode EPISODE_ID --pretty
novel-anime dy generate --episode EPISODE_ID
novel-anime dialogue status --episode EPISODE_ID --pretty
novel-anime dialogue scene --scene SCENE_ID --pretty
novel-anime dialogue generate --scene SCENE_ID --pretty
novel-anime dialogue generate-all --episode EPISODE_ID --include-voiceover --pretty
novel-anime storage status --project PROJECT_ID --pretty
```

`dialogue status` returns every Step 7 Dialogue line, speaker, Voice ID,
available audio tag, ready-to-paste prompt, generated-audio path and readiness
state for the whole episode. `dialogue generate-all` performs a complete
preflight first and refuses to consume ElevenLabs quota if any required
character or narrator Voice ID is missing.

Dialogue generation is resumable: existing generated line audio is skipped by
default. Use `--force` only to intentionally regenerate existing audio. Episode
re-import also requires an explicit `--replace`; without it an existing episode
number returns HTTP 409 instead of deleting its Scenes and Shots.

The ZIP package includes generated MP3 files under `dialogue/<sceneCode>/` and
also includes `dialogue/prompts/episode-dialogue.json` plus one Markdown prompt
per scene. These prompt files can be used to generate audio manually without
calling ElevenLabs through the application.

Set an absolute project workspace once to let the backend copy RunningHub output
to an editing workspace. The command creates `Images` and `Footages` without
deleting existing files:

```bash
novel-anime workspace set --project PROJECT_ID --folder /absolute/path/to/project-folder
novel-anime workspace status --project PROJECT_ID --pretty
novel-anime video save --scene SCENE_ID --clip EP01-S01-C01 --pretty
```

`video save` writes a normalized MP4 and refreshes `EPxx-subtitles.srt` in
`Footages`. Clear only the saved path setting with `novel-anime workspace clear
--project PROJECT_ID`; this does not delete workspace files.

Episode BGM is available to agents through the CLI as well:

```bash
novel-anime bgm status --episode EPISODE_ID --pretty
novel-anime bgm analyze --episode EPISODE_ID --pretty
novel-anime bgm generate-cue --episode EPISODE_ID --cue 1 --pretty
novel-anime bgm save --episode EPISODE_ID --pretty
```

Generated cue audio is copied to `Footages/BGM`. Generating a cue calls the
configured Lyria provider and may consume paid API usage.

Large ZIP/video responses are streamed to `<output>.partial` and atomically
renamed after a successful download:

```bash
novel-anime video download --job RUNNINGHUB_JOB_ID --index 1 --output /absolute/path/clip.mp4
novel-anime subtitles export --episode EPISODE_ID --output /absolute/path/EP01-subtitles.srt
novel-anime export --episode EPISODE_ID --format zip --output /absolute/path/EP01-package.zip
```

The CLI rejects unknown options so agent typos do not silently change behavior.
The complete Hermes operating guide is in
`.hermes/skills/novel-to-anime/SKILL.md`.

Use `novel-anime help` for the complete command list. Override the API address
with `NOVEL_ANIME_API_URL` or `--api-url` when needed.
