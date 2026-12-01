---
name: novel-to-anime
description: Operate the Novel to Anime pipeline via novel-anime CLI.
version: 1.2.0
author: Local project
platforms: [macos]
metadata:
  hermes:
    tags: [anime, novel, production, DY, ElevenLabs, RunningHub, video]
prerequisites:
  commands: [novel-anime]
---

# Novel to Anime — Hermes operating guide

Use only the `novel-anime` CLI for application operations. It is an HTTP client
for the existing API at `http://127.0.0.1:4101/api`; the browser UI is served by
the same service at `http://127.0.0.1:4101`.

The macOS LaunchAgent starts the backend and built frontend at login. Do not
start another server manually while port 4101 is owned by that service. If the
service is unavailable, report it and use `npm run service:status` from the
repository for diagnosis.

## Changing the app itself

Source edits change nothing until the running service restarts, and the
LaunchAgent executes `dist/server.js` through `scripts/run-production.sh` — not
`src/`. After any change under `src/`:

```bash
cd /Users/alekpr/node-projects/novel-to-anime
npm run build:server                     # tsc → dist/
launchctl kickstart -k gui/$(id -u)/com.alekpr.novel-to-anime
novel-anime health                       # ok + mongo connected before continuing
```

When a fix looks like it had no effect, compare the mtimes of `dist/<path>.js`
and `src/<path>.ts`: an un-rebuilt or un-restarted service answers exactly like
the old code, and that reads as "the fix is wrong".

Exercise a new endpoint or CLI flag on the `[CLI E2E]` project before touching a
real one, and clean up after: delete test props through the API and restore any
flags the test flipped (`shotsApproved`, `clips.$[].stale`) on that sandbox
document. Invalidation is unconditional — a repeat call that changes nothing
still clears approval and marks prompts stale, so a "harmless" test on a real
scene can cost an approved prompt or a rendered take.

Successful commands return one JSON envelope on stdout. Progress is written to
stderr. Non-zero exit status or `ok:false` means the action did not complete.
Unknown commands and misspelled options fail instead of being silently ignored.

Extract fields with a filter instead of dumping raw responses: `projects list`
embeds every project's factions and style guide, and `episodes list` / `bgm
status` / `dialogue status` / `references list` embed generated prompt text, so
one raw call can be tens of thousands of tokens. `--pretty` makes it worse.
Summarize in-process:

```bash
novel-anime episodes list --project PROJECT_ID | python3 -c "import json,sys;[print(e['_id'],e['number'],e['title'],e.get('status')) for e in json.load(sys.stdin)['data']]"
novel-anime episodes status --episode EPISODE_ID | python3 -c "import json,sys;[print(s['key'],s['status']) for s in json.load(sys.stdin)['data']['steps']]"
```

Print full JSON only for the one object under review. When the `na` wrapper
below already exposes the shape you need (project table, episode steps, scene
table, reference audit, storage), call it instead of writing the filter again.

## Mandatory discovery

Start each session with read-only checks:

```bash
novel-anime health
novel-anime settings get
novel-anime runninghub status
novel-anime projects list
```

After choosing a project and episode, use IDs returned by the CLI; never guess
MongoDB IDs:

```bash
novel-anime episodes list --project PROJECT_ID
novel-anime episodes status --episode EPISODE_ID
novel-anime episodes next-action --episode EPISODE_ID
novel-anime storage status --project PROJECT_ID
```

`episodes status` derives Images, Video, and Export completion from real stored
assets, current prompt versions, successful RunningHub jobs, and the package
ZIP. Do not infer completion only from an old episode status string.

Run `settings test-llm` or `runninghub test` only when setup diagnostics are
needed. Never expose values from `.env` or print API keys.

## Production order and approval boundaries

1. Import episode text.
2. Run S1; inspect and approve Story Bible items.
3. Run S2; inspect and approve scenes.
4. Generate shots/dialogue; inspect and approve shots.
5. Upload all required reference images and optional voice references.
6. Generate DY prompts. The retired H3 Prompt and Optimizer flows are not used.
7. Inspect Dialogue readiness; generate only when explicitly authorized.
8. Submit current DY clips to RunningHub only with a complete manifest and
   explicit authorization for paid generation.
9. Analyze/generate BGM only when requested.
10. Run QA, export subtitles if useful, then export the final ZIP.

Never approve uninspected content merely to unlock a downstream step.

## Stage map and the next-action loop

`stage run` accepts `S1|S2|S3|S5`: S1 story bible, S2 scenes, S3 shot list
(the same work as `shots generate`, minus `--skip-existing`), S5 QA.

`episodes status` reports the eight production steps — `import`, `bible`,
`scenes`, `shots`, `images`, `clips`, `video`, `export`. A step in
`needs_review` blocks the ones after it. `episodes next-action` returns that
blocking step plus the exact CLI command to run next; follow it instead of
re-deriving the order:

```bash
novel-anime episodes next-action --episode EPISODE_ID
```

`storage status` is a cost/safety signal, not just a report: at `level:
critical` (≥90% disk) the cleanup policy may delete latest RunningHub takes
that are already packed in a ZIP and copied to Step 5 Footages. Surface that
to the user before submitting more paid video jobs.

## Episode runtime targets

Runtime is per episode: pass `--target-duration SECONDS` on a `stage run` and the
value is persisted on the episode before the stage executes, overriding the
project's `targetEpDurationSec`.

```bash
novel-anime stage run --stage S1 --episode EPISODE_ID --target-duration 30 --wait
```

Set it before S1/S2. Setting it later does not retime existing scenes — re-run
S2, then S3 (`shots generate`) and `dy generate`, because scenes, shots, and
clips each carry their own derived durations.

For minimax-h3 the model must hit the target exactly: every scene 4–15 s, at
least `ceil(target / 15)` scenes, durations summing to the target. Verify the sum
at every layer, since a correct scene total does not imply correct shots:

```bash
novel-anime scenes list --episode EPISODE_ID   # estDurationSec / totalDurationSec per scene
novel-anime shots list --scene SCENE_ID        # durationSec per shot
novel-anime dy list --scene SCENE_ID           # clips[].durationSec
```

Before S2, check how dense the source text is. Imports are often a short outline
(a Hook / narrative / twist block of a few hundred characters) rather than prose:
at a 30 s target an outline is enough, at 60 s+ it yields thin shots and
dialogue — say so and offer to expand before running S2.

Cost tiers: S1/S2/S3 and `dy generate` cost a few thousand LLM tokens (cents) —
run them without stalling. The paid gates are `dialogue generate`/
`generate-all`, `bgm generate-cue`, and `video submit`; those get parameters plus
an estimate and explicit authorization first. Per-unit prices and how to quote a
job: `references/paid-actions-and-costs.md`.

## Import safely

```bash
novel-anime episodes import --project PROJECT_ID --number 1 --title "Episode 1" --file /absolute/path/EP01.md
```

Importing an episode number that already exists returns HTTP 409. `--replace`
deletes that episode's existing Scenes and Shots before importing the new text,
so use it only after the user explicitly confirms replacement:

```bash
novel-anime episodes import --project PROJECT_ID --number 1 --file /absolute/path/EP01.md --replace
```

For a complete season document with `## EP01 — Title` headings:

```bash
novel-anime projects import-season --title "Season title" --file /absolute/path/season.md --expected-episodes 30
```

## Story, scene, and shot stages

```bash
novel-anime stage run --stage S1 --episode EPISODE_ID --wait
novel-anime bible list --project PROJECT_ID
novel-anime bible approve --type character --id CHARACTER_ID
novel-anime bible approve --type location --id LOCATION_ID

novel-anime stage run --stage S2 --episode EPISODE_ID --wait
novel-anime scenes list --episode EPISODE_ID
novel-anime scenes approve --scene SCENE_ID
novel-anime scenes set-characters --scene SCENE_ID --characters CHARACTER_ID,CHARACTER_ID

novel-anime shots generate --episode EPISODE_ID --skip-existing --wait
novel-anime shots list --scene SCENE_ID
novel-anime shots approve --scene SCENE_ID
```

Use `scenes set-characters ... --clear` to remove all characters. Character IDs
are checked against the scene's project; changing the cast invalidates shot
approval and current clip prompts so they can be reviewed again.

Create a Story Bible prop manually when it was not extracted from the source:

```bash
novel-anime props create --project PROJECT_ID --data '{"name":"REBUILD","category":"document","description":"คู่มือจากอนาคต"}'
```

Patch only reviewed fields. Take IDs from `scenes list` / `shots list` rather
than reconstructing them: an unknown scene id still answers `ok:false` with no
hint, and the scene quietly stays `draft`. Before `shots approve`, clear every
line with `reviewed:false` using `shots review-dialogue --shot SHOT_ID`, and
re-read the item afterward because upstream edits may invalidate approval and
generated prompts:

```bash
novel-anime bible update --type character --id CHARACTER_ID --data-file /absolute/path/change.json
novel-anime scenes update --scene SCENE_ID --data '{"mood":"tense"}'
novel-anime shots update --shot SHOT_ID --data-file /absolute/path/change.json
novel-anime shots dialogue --shot SHOT_ID --index 0 --data '{"lineTh":"แก้บทพูด","reviewed":false}'
novel-anime shots generate-dialogue --shot SHOT_ID
novel-anime shots review-dialogue --shot SHOT_ID
```

## Reference media and project storage

All persistent media is project-scoped under `data/projects/<projectId>/`.
Upload agent-created resources to the backend registry so the CLI and UI share
the same records and previews:

```bash
novel-anime references list --episode EPISODE_ID
novel-anime references upload --project PROJECT_ID --key RESOURCE_KEY --file /absolute/path/reference.png
novel-anime references assets --project PROJECT_ID
novel-anime references download --project PROJECT_ID --asset ASSET_ID --output /absolute/path/reference.png
novel-anime references analyze --project PROJECT_ID --key RESOURCE_KEY --file /absolute/path/reference.jpg
```

`episodes status` → `counts.referenceImages` is the readiness authority, but its
`required` count includes slots for characters and props that only appear in
other episodes. The slots that actually block this episode's render are the
union of `referenceSlots` across `dy list --scene` for its scenes — ask the user
for that set, or you will request more art than the episode uses.
`references list` returns slot definitions with no asset state; `references
assets` returns the uploaded keys, joined to slots by JSON-decoding `key`.
Recipe: `references/episode-runtime-and-reference-audit.md`.

The user produces reference art himself and hands over file paths — do not offer
paid image generation as the default route; ask for the files and map each one to
its slot key. His art sits in iCloud Drive
(`~/Library/Mobile Documents/com~apple~CloudDocs/AI/MANGA/<project>/Images/`), and
those files are frequently iCloud placeholders: reads fail with `Unknown system
error -11` / `Resource deadlock avoided` while `ls -lO` shows `compressed,dataless`.
Materialize before uploading (`brctl download <file>`, poll until the flag clears)
and upload from a local scratch copy — the loop is in the recipe file.

One image may be registered under several keys: a dry outfit sheet can fill both
the plain and the rain-soaked variant of the same costume when the fabric in the
sheet already reads damp and the DY prompt carries the rain wording. Separately,
`references manifest` always writes empty `pictures` slots even after the assets
are registered — attach every slot per clip (`--slot N --file ...`) or the submit
is incomplete.

Voice reference audio and an ElevenLabs Voice ID are different resources:

```bash
novel-anime voice status --character CHARACTER_ID
novel-anime voice upload --character CHARACTER_ID --file /absolute/path/voice.mp3
novel-anime voice set-id --character CHARACTER_ID --voice-id ELEVENLABS_VOICE_ID
```

Configure Step 5's external editing workspace once. It is separate from managed
project storage and receives exported Footages/subtitles/BGM:

```bash
novel-anime workspace set --project PROJECT_ID --folder /absolute/path/to/project-folder
novel-anime workspace status --project PROJECT_ID
```

## DY prompts only

```bash
novel-anime dy generate --episode EPISODE_ID --skip-existing
novel-anime dy list --scene SCENE_ID
novel-anime dy get --scene SCENE_ID --clip EP01-S01-C01
```

Read one generated prompt, not just its length: the `<Subject n>` blocks can
describe a character's base appearance instead of the outfit named in the
scene's `dramaBeat.wardrobe` (an outfit with no description in the bible falls
back to the base look). Fix the outfit description in the bible and re-run
`dy generate` before anyone produces reference art from that prompt.

Prompt revision requires a successful source video:

```bash
novel-anime dy revise --scene SCENE_ID --clip CLIP_CODE --comment "requested correction" --version PROMPT_VERSION --source-job RUNNINGHUB_JOB_ID
```

`--version` is the version being revised and `--source-job` must be a succeeded
job; the call returns version N+1. Re-read the new prompt and confirm the
requested blocking beats actually appear before re-rendering. Then rebuild the
manifest for that clip and re-attach every picture slot and audio reference —
the manifest is not carried over to the new prompt version.

Check the `<Subject n>` appearance text, not only the shot beats: a revise
rewrites the whole prompt, so it can silently restyle the character (a loose wet
hair continuity became "tied in a low ponytail") and break the look against
neighbouring clips. Compare the subject block and every hair/wardrobe phrase with
the previous clip's prompt; when it drifted, spend one narrow follow-up revise
that changes only that detail and says the rest stays identical. Two cheap
revises beat one wasted render.

A revise is not durable. `dy generate --scene` — and any UI action that
regenerates prompts, such as editing the scene cast — rebuilds the prompt from the
template and drops every `dy revise` edit, so a detail you corrected returns
verbatim from the bible (a fixed "loose wet hair" came back as "tied-back
ponytail"). After any regeneration, re-read the subject block and re-check the
detail you had fixed before the next paid take. When renders already exist, the
newest take is what the ZIP will ship, so identify which take is current instead
of assuming the approved one still is.

For a clip that must continue the previous one, write the blocking into the
comment: previous clip's final state, who stands on which screen side, where the
vehicle/props sit, and an explicit no-axis-cross / no-entrance / no-exit rule.
The rewriter then emits an `Opening continuity: Previous end state` block. Ask
the user for the real last frame of the previous take when the spatial relation
matters — a described frame is not the same as the rendered one.

## Dialogue and ElevenLabs

Read all Step 7 Dialogue data and Voice-ID readiness before generation:

```bash
novel-anime dialogue status --episode EPISODE_ID
novel-anime dialogue scene --scene SCENE_ID
novel-anime dialogue voiceover --scene SCENE_ID
```

Generation is resume-safe by default: lines that already have generated audio
are skipped. A failed or interrupted call can be run again without regenerating
completed lines. Missing Voice IDs are preflighted before paid generation.

```bash
novel-anime dialogue generate --scene SCENE_ID
novel-anime dialogue generate-voiceover --scene SCENE_ID
novel-anime dialogue generate-all --episode EPISODE_ID --include-voiceover
```

`--force` regenerates and replaces existing line audio and can consume paid
ElevenLabs quota. Use it only when the user explicitly asks to regenerate.

## RunningHub video

Create a manifest template, attach each required picture slot, and optionally
attach voice reference audio to the same character picture index:

```bash
novel-anime references manifest --scene SCENE_ID --clip CLIP_CODE --output /absolute/path/refs.json
novel-anime references attach --manifest /absolute/path/refs.json --slot 1 --file /absolute/path/subject.png
novel-anime references attach --manifest /absolute/path/refs.json --audio-character CHARACTER_ID --image-index 1 --file /absolute/path/voice.mp3
```

Slots are fixed by the clip's `referenceSlots`: `--slot N` is rejected unless `N`
is already a key in the manifest's `pictures`, and `--audio-character ...
--image-index N` needs that picture index too. A character missing from the
scene's `characterIds` therefore gets neither reference art nor a voice binding
in that clip, so fix the cast instead of working around it:

```bash
novel-anime scenes set-characters --scene SCENE_ID --characters CHAR_ID,CHAR_ID
```

The CLI validates that every character belongs to the scene's project, clears
shot approval, and marks the current clip prompts stale — so re-approve shots
and re-run `dy generate --scene` before building a manifest. Re-sending the same
cast also invalidates approval, so call it only when the cast actually changes.
Character outfits drive the slot names: pick the wardrobe the scene uses, and a
character without a registered outfit image still yields an empty slot.

An out-of-focus foreground silhouette with a murmured, unintelligible line is a
valid framing choice on its own merits, not a workaround for a missing ref.

```bash
novel-anime video submit --scene SCENE_ID --clip CLIP_CODE --manifest /absolute/path/refs.json --wait
novel-anime video status --scene SCENE_ID --clip CLIP_CODE
novel-anime video history --scene SCENE_ID --clip CLIP_CODE
```

Do not submit while the current job is queued/running. Submission may consume
paid RunningHub quota and requires user authorization. Save to Step 5 Footages
or stream a specific output directly without buffering the whole video in RAM:

```bash
novel-anime video save --scene SCENE_ID --clip CLIP_CODE --index 1
novel-anime video download --job RUNNINGHUB_JOB_ID --index 1 --output /absolute/path/clip.mp4
novel-anime subtitles export --episode EPISODE_ID --output /absolute/path/EP01-subtitles.srt
```

Downloads use `<output>.partial` and atomically rename only after success.

Every paid take gets verified before the next one is submitted: `ffprobe` the
file for duration, resolution, fps and audio-stream presence, then extract three
frames (`ffmpeg -ss T -frames:v 1`, combine with `hstack`) and look at them for
subject consistency, wardrobe condition and limb/face defects. Report the actual
numbers. This workflow renders **576x1024 / 24 fps** per clip even though the
project's `videoModel.resolution` says 2K — compare against earlier takes in
`videos/runninghub/<jobId>/` before calling the resolution a defect.

Submit one clip per authorization and stop between takes: the user approves each
paid submit separately and wants to see the take before the next one. Open every
finished clip for him (`open -a "QuickTime Player" <absolute path>`) and report
duration, size, taskId, and what the frames actually show against the prompt's
blocking beats — who faces the camera, whether the car stops short, whether feet
are on the ground, who is mid-dialogue. A take that renders but misses the
blocking is a failure the user must be told about, not silently kept.

Voice references for a manifest come from
`data/projects/<projectId>/audio/voice-references/<characterId>/ref.mp3`; attach
only the characters present in that clip, bound to their picture index
(`--audio-character CHARACTER_ID --image-index N`). The generated prompt echoes
`<Audio n>` bindings under AUDIO REFERENCE MAPPING — if they are missing, the
manifest audio attachment did not land. Count them (`grep -c '<Audio '`) and
check the prompt's line structure as well: the whole block can come back split
into single characters, which still submits and wastes the take
(`references/episode-runtime-and-reference-audit.md` §6).

## BGM

```bash
novel-anime bgm status --episode EPISODE_ID
novel-anime bgm analyze --episode EPISODE_ID
novel-anime bgm scene-get --scene SCENE_ID
novel-anime bgm scene-generate --scene SCENE_ID
novel-anime bgm generate-cue --episode EPISODE_ID --cue 1
novel-anime bgm save --episode EPISODE_ID
```

`bgm analyze` is one cheap LLM pass that returns a cue per scene with
`startSec`/`endSec`/`durationSec` plus a provider-ready prompt. Show the cue table
and the price before generating; expect the prompt prose to quote a duration that
disagrees with the cue (a 14 s cue described as "~24s") — the timeline drives the
mix, the prose does not.

`bgm generate-cue` calls the configured provider (Lyria) and may consume paid
quota; generate only when authorized, one cue per call, and report each file as it
lands. Requested audio comes back longer than the cue: an 8 s cue returns 18 s and
a 14 s cue returns 24 s. That is normal — trim on the timeline (0–8 s, 8–22 s,
22–30 s for a three-scene 30 s episode) instead of re-generating.

Verify each cue before calling it done: `ffprobe` for duration and `ffmpeg -af
volumedetect` for `mean_volume`/`max_volume` to prove it is not silence, and
compare files by **md5**, never byte size — two distinct cues can encode to an
identical size. `bgm save` copies generated cues to Footages/BGM (needs the
workspace configured); `export` packs them as `bgm/cueNN_<title>.mp3` once a cue
has an `audioUrl`.

## QA and export

```bash
novel-anime qa --episode EPISODE_ID
novel-anime export --episode EPISODE_ID --format zip --output /absolute/path/EP01-package.zip
```

Resolve QA errors and report warnings before calling a package final. `qa` is
free — run it before export rather than after a failed submit. Export into the
project's own exports folder and the ZIP then becomes the episode's delivery
artifact:

```bash
OUT="data/projects/PROJECT_ID/exports/EP03"; mkdir -p "$OUT"
novel-anime export --episode EPISODE_ID --format zip --output "$OUT/EP03-package.zip"
unzip -l "$OUT/EP03-package.zip"   # videos/EP0N-S0N.mp4 must match the newest take sizes
```

The ZIP packs the current take of each clip, so after a prompt revision check
the byte size of `videos/EP0N-S0N.mp4` against `videos/runninghub/<latest jobId>/1.mp4`
— equal sizes prove the revised take shipped, not the superseded one. Export
streams to disk through a `.partial` file. The package includes generated
Dialogue MP3 files plus `dialogue/prompts/episode-dialogue.json` and Markdown
prompts for manual generation. BGM cues join the package as `bgm/cueNN_<title>.mp3`
as soon as each cue has generated audio, so generate cues first and then re-export
or the ZIP ships videos only. A take the user rendered himself in the UI counts as
the latest take: export can contain a clip you never inspected, so md5 the ZIP's
`videos/EP0N-S0N.mp4` against `videos/runninghub/*/1.mp4` to identify which take
actually shipped.

### Subtitles

`subtitles export` fails the whole episode when one clip's prompt confuses the
timing parser; the error names the clip (`อ่านเวลาบทพูดในพรอมป์ของ CLIP ไม่ได้`)
and `video save` surfaces the same message in `subtitleError`. The `<d>` tags and
the `[Shot n] 00:00.000–00:00.000` headings can both look correct and still
fail, because every line that *starts* with `[Shot n]` counts as a shot heading.
A SPEAKER LOCK line written `[Shot 2] Authorized speaker: …` therefore parses as
a zero-length shot and trips the timing check.

Template fix: emit the label as `Shot 2 — Authorized speaker: …` (no brackets) in
the app's prompt-assembly source (`src/`, `shortDramaH3.ts`), then rebuild and restart. Prompts already stored
keep the old label, and a label swap does not change what the take was rendered
from, so repair the text in place instead of paying for a re-render:

```javascript
db.scenes.updateOne({_id: ObjectId(SCENE_ID)}, {$set: {"clips.0.videoPrompt":
  p.replace(/\[Shot\s+([0-9\/,]+)\]\s+Authorized speaker/g, "Shot $1 — Authorized speaker")}})
```

Never edit prompt text in place for a content change — that needs `dy revise`, or
the version, the renders, and the subtitles drift apart. A clean export is three
cues with absolute times offset by the earlier clips' durations (an 8 s first
clip puts the next clip's lines at 00:00:08,000).

`video save` works once per take: after a successful save the clip holds
`clipAssetId` and a second save answers 404 `ยังไม่มีงาน RunningHub สำหรับคลิปนี้`
while the footage file stays in `Footages/EP0N-S0M-C01.mp4`. Do not read that 404
as a lost take.

## Recovery and retention

- Use `--request-timeout SECONDS` for a long synchronous API call and
  `--wait-timeout SECONDS` for queued LLM/RunningHub waits.
- Rerun Dialogue generation normally to resume; do not add `--force`.
- Inspect `episodes status`, `dialogue status`, and `video history` after an
  interruption before retrying a paid action.
- Cache expires after 7 days; project cache expires within 3 days after package
  export. RunningHub video retention follows export/workspace safety and disk
  thresholds. Use `storage status` to inspect current policy and usage.
- Use `novel-anime help` as the authoritative command list.

## Local convenience wrappers (this Mac)

Two small read-only helpers exist so an agent does not have to parse the large
JSON documents (`episodes list` and `scenes list` return hundreds of KB):

```bash
na                     # service state + project table
na eps <project>       # episodes with stored status
na status <project> <n>   # the 8 step marks, counts, blocking step, next command
na next <project> <n>  # just the blocking step + exact command
na scenes <project> <n>   # scene table: shots, clips, duration, mood
na refs <project> <n>  # reference slots uploaded vs required, missing slot names
na dialogue <project> <n>
na storage <project>   # disk level + retention warning
na raw <novel-anime args...>   # escape hatch for any CLI command
na --json ...          # machine-readable version of any of the above
```

`na-digest` prints the whole pipeline in one screen: service, disk level, and
per project the episode status counts plus the blocking step of the lowest
unfinished episode. Exit 0 ok, 1 service down, 2 disk critical.

Both only read; every write still goes through `novel-anime` directly.
