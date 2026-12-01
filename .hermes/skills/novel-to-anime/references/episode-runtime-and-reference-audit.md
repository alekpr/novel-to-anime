# Episode runtime targeting and reference-slot audit

Depth for two recurring jobs: make an episode land on an exact runtime, and ask
the user for only the reference art that episode actually consumes.

## 1. Where runtime comes from

```
project.targetEpDurationSec  →  episode.targetDurationSec (wins when set)
   →  scene.estDurationSec    (must sum to the episode target)
   →  shot.durationSec        (must sum to the scene duration)
   →  clip.durationSec        (derived per scene from clipDurationsSec)
```

`episode.targetDurationSec` is written by `stage run ... --target-duration N`
(the body field is `targetDurationSec`; the CLI flag is `--target-duration`).
There is no standalone `episodes update` command, so setting the runtime always
happens as part of a stage run.

## 2. Set and verify an exact runtime (minimax-h3)

```bash
novel-anime stage run --stage S1 --episode EPISODE_ID --target-duration 30 --wait
novel-anime episodes get --episode EPISODE_ID   # confirm targetDurationSec
novel-anime stage run --stage S2 --episode EPISODE_ID --wait
```

Constraints the scene model must satisfy, and that you can check afterwards:

| rule | how to check |
|---|---|
| each scene 4–15 s | `scenes list` → `estDurationSec` |
| at least `ceil(target / 15)` scenes | scene count |
| scene durations sum to the target | `totalDurationSec` per scene, summed |
| shots sum to their scene | `shots list` → `durationSec` |
| clips sum to the shot block | `dy list` → `clips[].durationSec` |

A worked 30 s episode came out as scenes 8 + 14 + 8, shots
3.5+4.5+4+5+5+2.5+2.5+3, clips 8 + 14 + 8 — three layers, one total.

Those are the *requested* durations. The rendered file is not obliged to match
them: a 14 s clip came back as 14.375 s, which silently pushed a 30 s episode to
30.375 s even though every planning layer summed to 30. After each `video
submit`, `ffprobe` the mp4 and keep a running total; when the user's target is
hard, report the drift and offer to trim the overshoot (last clip, quiet tail)
instead of quietly shipping over the limit. Overshoot lands on the following
beat, so check continuity at the join too.

Setting the runtime after scenes exist does not retro-fit them: re-run S2, then
S3 (`shots generate`) and `dy generate`, or the old durations stay baked in.

## 3. Audit which reference slots an episode really needs

The `images` step counts every slot the server associates with the episode,
which can include outfits and props used only in other episodes. The set that
blocks this episode's render is the union of `referenceSlots` on its DY clips:

```bash
python3 - <<'PY'
import json, subprocess
EP = "EPISODE_ID"
def call(*a):
    return json.loads(subprocess.run(["novel-anime", *a], capture_output=True, text=True).stdout)["data"]
seen = {}
for scene in call("scenes", "list", "--episode", EP):
    for clip in call("dy", "list", "--scene", scene["_id"])["clips"]:
        for ref in clip.get("referenceSlots") or []:
            seen.setdefault(ref["resourceKey"], (ref["index"], ref["name"], ref["role"], []))[3].append(clip["clipCode"])
for key, (idx, name, role, clips) in seen.items():
    print(f"slot {idx}: {name} [{role}]  used by {', '.join(clips)}")
    print(f"   key: {key}")
print("images needed:", len(seen))
PY
```

Report that list to the user with the exact `key` strings; `references upload
--project P --key '<key>' --file <image>` is what consumes them.

When the user answers "the earlier episodes already have all of that", diff
instead of re-asking: collect `referenceSlots` for those episodes' clips the same
way and mark each of this episode's keys as `new` or `already used in EPn`. Only
the `new` keys are work for him; the rest just need the same files pointed at
them again. Do not treat `references assets --project` returning zero as proof
the art does not exist — earlier episodes can be rendered with images attached
from disk at submit time and never registered, so an empty registry means "not
uploaded", not "not owned".

## 4. Registered assets vs slot definitions

- `references list --episode` → slot definitions (`type`, `entityId`, `key`,
  `prompt`). No asset state at all.
- `references assets --project` → uploaded files with `id`, `key`, `url`.
- `episodes status` → `counts.referenceImages {required, ready, complete}` is the
  readiness authority.

Match an asset to a slot by JSON-decoding both `key` strings. Outfit slots carry
four elements (`["outfit", characterId, outfitName, 1]`) while a character-level
asset may carry two; comparing the first two elements is the reliable join, and
exact equality is the strict one. Never infer readiness from `references list`
alone — every slot looks equally present there.

## 5. Getting the art files in (iCloud Drive, macOS)

The user's per-project reference art lives outside the repo, usually at
`~/Library/Mobile Documents/com~apple~CloudDocs/AI/MANGA/<project title>/Images/`
with a sibling `Footages/`, `voices/` and `EP0x-package/`. Files there are often
iCloud placeholders, and every consumer of them (node, `cp`, `sips`, python)
fails identically: `Unknown system error -11` from the API, `fcopyfile failed:
Resource deadlock avoided` from `cp`. `ls -lO` on the file shows
`compressed,dataless`.

`brctl download` materializes them, but slowly and a few files at a time, so
request the whole folder and poll the flags rather than one file per attempt:

```bash
SRC="$HOME/Library/Mobile Documents/com~apple~CloudDocs/AI/MANGA/<project>/Images"
DST="$HERMES_HOME/cache/scratch/refs"; mkdir -p "$DST"
find "$SRC" -maxdepth 1 -type f \( -name '*.png' -o -name '*.jpg' \) -print0 \
  | while IFS= read -r -d '' f; do brctl download "$f" >/dev/null 2>&1; done
for i in $(seq 1 30); do
  n=$(find "$SRC" -maxdepth 1 -type f \( -name '*.png' -o -name '*.jpg' \) -exec ls -lO {} \; | grep -c dataless)
  echo "attempt $i: dataless=$n"; [ "$n" -eq 0 ] && break; sleep 3
done
for f in "$SRC"/*.png "$SRC"/*.jpg; do cp "$f" "$DST/" || echo "FAIL $(basename "$f")"; done
```

Upload from `$DST`, not from the iCloud path: an upload can take long enough for
iCloud to evict the file again. Verify every uploaded asset with its byte size in
the response — a 0-byte copy from a still-dataless file uploads "successfully"
otherwise.

Slot keys are the exact strings from `references list --episode` (JSON with inner
quotes, so pass them as one argv element, not through shell interpolation). One
file may be uploaded to several keys — a dry costume sheet legitimately fills
the rain-soaked variant of the same outfit when the fabric already reads damp and
the DY prompt says rain-soaked.

`references manifest --scene S --clip C --output f.json` writes `pictures` as
empty strings no matter how many assets are registered; fill every slot by hand:

```bash
novel-anime references attach --manifest f.json --slot 1 --file "$DST/ฟ้า-ชุดไว้ทุกข์.png"
```

Read the finished manifest back — it echoes the resolved path per slot, which is
the cheapest proof the submit will have complete references.

## 6. Check the generated prompt before spending money

`dy get --scene S --clip C` returns `videoPrompt` (thousands of characters) with
`<Subject n>: <Picture n>[appearance]` blocks. Read them against the scene's
`dramaBeat.wardrobe`: when an outfit has no description in the story bible the
prompt falls back to the character's base appearance, so a scene costumed for
driving can still be described in an apron and a floral blouse. Fix the outfit
description in the bible, re-run `dy generate`, and only then ask for or upload
reference images — otherwise the render is driven by the wrong costume.

Check structural integrity with two numbers before submitting:

```bash
novel-anime dy get --scene S --clip C | python3 -c "import json,sys;p=json.load(sys.stdin)['data']['videoPrompt'];print('len',len(p),'newlines',p.count(chr(10)),'single-char lines',sum(1 for l in p.split(chr(10)) if len(l.strip())==1),'audio',p.count('<Audio '))"
```

A healthy prompt is ~50–60 newlines with one `<Audio n>` per bound voice and no
single-character lines. Thousands of newlines with ~1,300 single-character lines
means a joined string was spread into an array literal somewhere upstream —
the pattern is `...something.map(...).filter(Boolean).join("\n")` inside a
`[ ... ].join("\n\n")` parent, so each character becomes its own element and the
parent join inserts blank lines between letters. It happened in
`src/templates/shortDramaH3.ts` AUDIO REFERENCE MAPPING; the fix is to drop the
leading `...`, then `npm run build:server`, restart the LaunchAgent, regenerate
and re-check. A prompt broken this way still submits successfully, so this grep
is the only thing standing between the defect and a wasted paid render.
