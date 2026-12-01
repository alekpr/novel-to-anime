# Paid actions and how to quote them

Every gate in this pipeline is authorized per action, not per episode. Quote as
`units × unit price`, name the provider and model, then wait for the go-ahead —
the user reads the number before the first request, and stops between takes.

## Video — RunningHub

- One task per clip. An episode's task count is its clip count (`dy list` per
  scene), not its scene count.
- The app stores no price: `runninghub status` reports only `keySet`,
  `workflowId`, `connection`. Cost is per workflow task/unit on RunningHub's side,
  so quote the task count and say the unit price comes from the workflow — never
  invent a per-second figure.
- A revise that changes the prompt requires a fresh take, i.e. a fresh paid task.
  That is why a cheap extra `dy revise` (cents) is worth it before spending a task.

## BGM — Lyria via the Gemini API

`lyria-3-pro-preview` is **$0.08 per song/request**; `lyria-3-clip-preview` is
$0.04 per 30 s clip. Billing is per generated request, not per second, so cue
length does not change the price. A 3-cue episode costs $0.24.

## Dialogue — ElevenLabs

Used only when the user wants separate line MP3s (editing packages, dubbing).
The RunningHub takes already carry spoken audio when voice references were
attached, so `dialogue generate` is optional and should not be run "to complete"
the episode. `--force` re-bills every line; plain rerun resumes and skips finished
lines.

## Images — not the default route

The user produces reference art himself. Generating it is only on request; the
project's `GEMINI_API_KEY` reaches these image models, with Gemini API list
prices per image:

| model | price |
|---|---|
| `gemini-3.1-flash-lite-image` | ~$0.034 (1K) |
| `gemini-3.1-flash-image` | $0.045 (0.5K) / $0.067 (1K) / $0.101 (2K) / $0.151 (4K) |
| `gemini-3-pro-image` | $0.134 (1K–2K) / $0.24 (4K) |
| `gemini-2.5-flash-image` | legacy, cheaper, lower fidelity |

Reference sheets: one 1K image per outfit slot is enough; four missing outfits
cost about $0.27 with `gemini-3.1-flash-image`. Uploading a finished image into
the registry is free.

## Estimating before a batch

1. Count the paid units (`dy list` clips, `bgm status` cues, dialogue lines).
2. Multiply by the unit price above; state the currency total too.
3. Say what is free in the same breath (S1/S2/S3, `dy generate`, `qa`, `export`,
   `references upload`) so the user can see where the cost actually sits.
