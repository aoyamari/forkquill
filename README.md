# Forkquill

**Forkquill brings OpenUI Lang to RPG Maker.** A model writes a branching visual-novel scene as
OpenUI Lang. The scene streams straight into native RPG Maker MV windows: message window, choice
window, pictures. Monid generates the backgrounds and character portraits. A story you play can
be exported as ordinary RPG Maker MV events.

**Play it:** https://forkquill.netlify.app (recorded demo; click **▶ Try LIVE** in the status bar or press L for live mode; **⛶ Fullscreen** or F for full screen)

**Demo video (80 s):** https://youtu.be/Cou3PSDCH2U

Live mode: up to 200 AI scenes/day, then falls back to the recorded demo.

- Renderer: the official `@openuidev/lang-core` streaming parser runs inside the MV runtime. Each
  statement turns into a native window as soon as it parses.
- Rule Zero: the model's answer is always an OpenUI Lang scene, never chat text. Every recorded
  scene in this repo parses with no errors and no prose lines (`tests/unit.test.mjs`).
- Art: Monid `minimax /v1/image_generation` (MiniMax image-01). The first portrait of a character
  is passed back as `subject_reference`, so later portraits keep the same face.

## OpenUI Lang → RPG Maker MV mapping

| OpenUI Lang | In the game (live renderer) | In the MV export |
|---|---|---|
| `Scene(title, beats, background?)` (root) | Picture #1. It is requested as soon as the root line parses, shows a placeholder, then fades in | Show Picture (231) + comment |
| `Narration(text)` | Window_Message pages | Show Text (101/401) |
| `Speaker(name, line, portrait?)` | Window_Message with the name in a small tab above its left edge, plus the cut-out portrait as Picture #2: it fades in sliding 24 px from the right (250 ms), fades out when the speaker changes, and breathes very slightly while shown (no usable cut-out: no portrait, text only) | Show Picture + Move Picture (fade/slide in, fade out) + Show Text (name line + 3 lines) |
| `ChoiceMenu(prompt, choices)` | The prompt is the last message page (skipped if the scene already ends with it) and stays on screen while you choose. The native command window opens when the **first Choice label parses**, stays dimmed with a "still writing..." row, and becomes active when the stream ends. In the recorded demo a choice whose branch was never recorded is dimmed with a lock icon; with the cursor on it a help line says "Not recorded in this demo. Press OK to generate it live.", and OK does exactly that. | Show Text (the prompt) + Show Choices (102/402/404) |
| `Choice(label, @ToAssistant(msg, {flag}))` | Variable 1 = choice index, variable 2 = depth, switch named `flag` ON, next scene streams | Control Variables (122) + Control Switches (121) + nested scene |
| unknown component, e.g. `Poll(...)` | Red `[Not supported here: Poll]` line in reading order | skipped |

While the model writes, a native "Writing the scene..." window shows the elapsed time. Narration
pages advance on their own while the stream is live, so reading never blocks the stream. The
player can still press OK at any time.

Layout (816x624, `game/js/plugins/ForkquillLayout.js`, also shipped with the MV export):

- one-line status bar, 14 px, semi-transparent, 32 px high;
- message window at the bottom, full width, 3 lines of 22 px text, 114 px high; longer text pages
  with the ▼ arrow;
- choice list on the left, directly above the message window, only as wide as the longest choice
  (at most 45 % of the screen) and as high as the number of choices;
- name tab (20 px text, 38 px high) on top of the message window's left edge for speaker pages; the
  choice list sits on the tab while it is shown;
- portrait on the right, with its face above the message window. Motion respects
  `prefers-reduced-motion` and `?reducedMotion=1` (opacity fades only, no slide, no breathing).
  The MV export has the slide/fade (Move Picture) but no breathing and no reduced-motion switch.

With the demo's choices on screen, windows cover 27-29 % of the screen, down from 60-63 % with the
earlier separate prompt window and 4-line message window. The e2e test checks every window against the
portrait's face and checks these sizes.

Any screen (`game/js/plugins/ForkquillScreen.js`, web game only): the 816x624 game is scaled to the
largest size that fits the window, aspect ratio kept, centred, on every device (MV only stretches on
mobile). It stays sharp: the renderer draws at scale x devicePixelRatio, so the canvas backing store
matches the device pixels it covers, and window contents (text, the status bar buttons, the name tab,
the choice list) are drawn at 2-3x density with an MV-compatible transform. **⛶ Fullscreen** in the
status bar (or F) uses the Fullscreen API with the webkit prefix; the button is hidden where the API is
missing (iPhone Safari). `?sharp=0` keeps the stretch without the density (A/B). Measured by
`tests/screen-fit.mjs` (1920x1080: canvas 1411x1079, edge contrast 112 vs 88.7 with plain stretch).

## Streaming proof (real measurements)

Measured on 2026-12-16 with `npm run measure`. That is 7 free OpenUI Gateway models × 3 runs, same
premise. All 21 runs were valid OpenUI Lang, with 0 parse errors and 0 prose lines.

| model (OpenUI Gateway, free) | TTFB ms (3 runs) | chunks/s | chars/chunk |
|---|---|---|---|
| google/gemini-3.1-flash-lite-free (**default**) | 803 / 680 / 751 | 10.1–12.3 | 90–91 |
| google/gemini-3.6-flash-free (fallback 1) | 732 / 817 / 868 | 8.1–9.7 | 88–93 |
| google/gemini-3.5-flash-free | 890 / 854 / 938 | 5.8–7.0 | 90–92 |
| google/gemini-4-carbon-free | 4249 / 13849 / 3558 | 2.1–2.8 | 95–101 |
| google/gemini-4-neon-free | 8313 / 9101 / 9552 | 4.6–7.7 | 83–99 |
| google/gemini-4-hydrogen-free (last fallback) | 9780 / 15608 / 5084 | 6.1–7.1 | 87–99 |
| google/gemini-3.1-pro-free | 11826 / 13095 / 12666 | 3.5–5.5 | 83–97 |

No free model streams token by token: chunks arrive at about 90 characters each. With the same
key, a plain-text prompt streamed at 24 chars/chunk, so the batching comes from the upstream model,
not from OpenUI Lang. Forkquill is built for that. The choice window opens on the first parsed
label, which is 112–480 ms **before** the stream ends in the recorded live runs. The
recorded demo scenes ran at TTFB 611–1007 ms, 9–12 chunks, and 9.1–10.8 chunks/s.

Provider chain (default, override with `FORKQUILL_CHAIN`): gemini-3.1-flash-lite-free →
gemini-3.6-flash-free → DeepSeek (only if a key is configured) → gemini-4-hydrogen-free.
Forkquill falls back automatically if a provider errors or sends no first token within 25 s. It
never switches models in the middle of a scene.

## Modes

The status bar always says which mode is running:

- **LIVE**: the local server streams from a real model and records every stream with its real chunk timing.
- **RECORDED**: replays those real streams with the **original timing** and labels the model and
  date. This is what the static site runs. It never pretends to be live.
- **SIMULATED fixture**: hand-written scenes for tests only.

## Live mode on the static site

Two Netlify Functions (`netlify/functions/`) put the local server's live mode on the static site:
`POST /api/scene` streams a new scene from the free Gemini models through the OpenUI Gateway, and
`GET /api/live-status` says whether live mode is available. Switch with the status bar button
(**▶ Try LIVE** / **◀ Recorded demo**) or the L key, no page reload; OK on a locked choice switches to live mode
and generates that branch; `?mode=live` starts in live mode. Recorded branches still replay, unrecorded
choices are generated live (art: the cached Monid picture of the same
character). Only the demo story can be generated (premise and cast come from the bundle). Limits: a
per-IP burst limit at Netlify's edge (6 scenes a minute), 15 scenes per IP per day, 200 scenes and 900
function seconds per day for everyone; a 429 or a rate-limited model sends the player back to the last
recorded scene of the path with a notice. Every line of the stream must be an OpenUI Lang statement.
Environment variable: `THESYS_API_KEY` (required), `FORKQUILL_LIVE=off` switches it off;
`FORKQUILL_LIVE_DAILY_CAP` (200), `FORKQUILL_LIVE_IP_CAP` (15) and `FORKQUILL_LIVE_COMPUTE_SEC` (900) set the caps.
The status bar shows **LIVE** or **RECORDED** and how many live scenes are left today.
Local check without Netlify: `npm run build:static && npm run serve:live-harness`
(`LIVE_UPSTREAM=real` for the real models; the default is a SIMULATED upstream), then
`node tests/live-fn.test.mjs` and `node tests/live-client.mjs live`.

## Writer mode

In live mode the writer panel sits next to the game. The recorded demo hides it; add `?writer=1`
(or `?debug=1`) to the URL to open it read-only. It has a premise, the cast (name + look), "Prepare cast art", "Start
story", the list of recorded branches, and "Export to RPG Maker MV". In live mode, branches that
were already recorded replay. Only unexplored choices go to the model, so the story tree stays
stable. The first recording of a branch is canonical.

## Export to RPG Maker MV

```
npm run export          # demo story -> exports/<storyKey>/ (a complete MV project folder)
```

The export writes `data/CommonEvents.json` (the whole story tree: Show Text, Show Choices, Control
Switches, Control Variables, Show Picture) and named switches in `System.json`. It also adds an
autorun event on Map001 that calls the story, converts the art to PNG, and writes
`Game.rpgproject` so the MV editor can open the folder. The story uses stock event commands only.
The one plugin in the export, `ForkquillLayout.js`, only sets window sizes: the lean 3-line message
window and the compact choice list. It has no Forkquill runtime, and you can switch it off in the
Plugin Manager. `tests/export.test.mjs` checks that the event list matches MV's command format, that
pages have at most 3 lines and that portraits are cut-outs only. It then runs the export in RPG Maker
MV in headless Chrome, plays it to the end, and checks the choices, variables, switches and window
sizes, and that every line fits the message window. The writer panel's export button downloads the
same CommonEvents.json.

## Monid usage and real cost

- Tool: `minimax /v1/image_generation`, image-01, 3:4 portraits and 4:3 backgrounds. Price from
  `/v1/inspect`: $0.0035 per image.
- Real spend, read from the run responses (`cost.value`) in `cache/monid-ledger.json`: **44 runs,
  $0.1505 in total**. That is 9 runs ($0.028) for the spike, 17 runs ($0.0595) to build the demo story
  and the final live test, 7 runs ($0.0245) for a first chroma-green try at the demo portraits, and
  11 runs ($0.0385) for the magenta portraits (7 portraits + 4 retries). One provider error (HTTP 502
  inside a COMPLETED run) was not billed and was retried once automatically. Wallet balance
  afterwards: $0.8495 (from `/v1/wallet/balance`).
- Latency: 19.9–34.7 s per image. To hide it, Forkquill asks for the background the moment the root
  line parses, shows a placeholder, and fades the art in. "Prepare cast art" generates portraits
  before you play.
- Cost controls: a hash cache (the same prompt is never paid twice), in-flight dedupe, and a spend
  cap (`MONID_CAP_USD`, default 0.40) checked before every run.
- Background removal: Monid's cheapest remover (topaz `/image/remove-background`) costs $0.10 per
  image, more than the whole art budget per scene, so portraits are cut out locally.

## Portraits: magenta chroma key, locked costumes

Every portrait is requested on a flat magenta (#FF00FF) background, with the character's first
portrait as `subject_reference` so the face stays the same. Each cast member can carry a locked
costume (`costume` in the story file): the prompt is then the costume plus only the expression from
the scene text, e.g. *"Bram, anime style, black spiky hair, charcoal grey coat, light grey scarf,
nervous, wide eyes, no green, teal, sage, pink or purple anywhere on the character, anime cel-shaded
bust portrait, same art style as reference, on a flat solid pure magenta (#FF00FF) background, no
shadows, no gradient, no magenta or pink on the character"*. Green was tried first and dropped:
image-01 kept putting green on the clothes.

The keyer is local, with no flood fill and no erosion. Alpha comes from the distance along the key
axis (min(R,B) - G for magenta) with a soft threshold. Edge pixels are un-mixed against the key
colour, spill is suppressed and the alpha gets a 1 px feather, so silver hair and light scarves keep
their soft edges. Each cut-out is measured for halo (edge vs. inner brightness), key-colour spill,
holes, see-through areas inside the character, the share of semi-transparent pixels, and an opaque
torso (a bust reaches the bottom of the frame, so clothing in the key colour cannot pass by being
keyed away). A portrait that fails gets one retry (demo tool; live mode tries once). If it still
fails, the game uses a passing cut-out of the same character from another scene. If there is none,
it shows **no portrait**: the line is text only. There is no box or framed fallback anywhere (game,
live mode, MV export). Tests fail if any active asset is a framed, `_bust` or `_navy` picture.

In the demo, 3 of 7 portraits passed (2 Isolde, 1 Bram).
The 4 that failed twice had pink blush, purple rim light in dark hair, or a gradient backdrop, all of
which partly key away (4-40 % of the interior see-through, limit 2 %). Those use a passing portrait of
the same character. All attempts and their measurements are kept in `cache/assets.json`
(`attempts`, `decision`, `aliasOf`). Re-run the decisions with `node tools/apply-portrait-fallback.mjs`
(no Monid calls). `tests/magenta-shots.mjs` takes the screenshots.

## Setup

Requirements: Node 20+ and Chrome/Chromium (only for the tests).

```
npm install            # .npmrc sets ignore-scripts=true
npm run build          # MV corescript (MIT) + CC0 data/art + parser bundle
npm run serve          # http://127.0.0.1:4317 (live mode)
```

Keys are read from the environment or from `~/.config/btc-rpgmaker/*.env` (chmod 600, outside
the repo). They never reach the browser.

| file | variables |
|---|---|
| `openui.env` | `THESYS_API_KEY` (OpenUI Gateway, free models) |
| `monid.env` | `MONID_API_KEY` |
| `deepseek.env` (optional) | `DEEPSEEK_API_KEY`, optional `DEEPSEEK_BASE_URL` (default https://api.deepseek.com), `DEEPSEEK_MODEL` (default deepseek-chat) |

Other settings: `FORKQUILL_CHAIN`, `FORKQUILL_TTFB_LIMIT_MS`, `MONID_CAP_USD`, `FORKQUILL_MONID=off`, `PORT`.

Static site (recorded mode, no keys, no functions):

```
npm run build:static   # dist/ = game + recorded streams + cached art
npm run serve:static   # check it at http://127.0.0.1:4319
```

`netlify.toml` publishes `dist/`. Generated art is not in git, so deploy the prebuilt folder with the
functions (`netlify deploy --prod --no-build --dir dist --functions netlify/functions`).

Tests:

```
npm test                         # unit + Monid cache + MV export (runs the export in MV headless) + live functions
node tests/lean-shots.mjs lean   # layout screenshots + window sizes / screen coverage (needs npm run serve)
node tests/e2e.mjs fixture       # renderer e2e (needs npm run serve; FORKQUILL_MONID=off for no spend)
node tests/e2e.mjs live          # same with a real model
node tests/e2e.mjs recorded      # replay with original timing
node tests/live-site.mjs https://forkquill.netlify.app   # deployed site: recorded play, locked help, ONE live scene, key-pattern scan (KEY_ENV_FILE)
node tests/screen-fit.mjs [url]  # scale to fit at 1920x1080, 1280x800, 800x1280, 390x844: canvas size, fill %, sharpness, fullscreen
```

## Demo video

`demo/` builds the ~80 s demo video on a headless machine, with no screen recording and no human voice:
`capture-site.mjs` (the real site, with MV's `?canvas` renderer so headless Chromium renders 60 fps),
`capture-monid.mjs` (one Monid portrait run on the local server), `capture-export.mjs` (the MV export in
vanilla MV), `tts.py` (local Kokoro voice), `build.mjs` (cuts, layout, subtitles; skipped time is
labelled on screen). The video itself and the captures are not in git; `demo/subtitles.srt` is.

## Generated art and licensing

- Monid Terms (https://monid.ai/legal/terms, last updated November 23, 2026). §3.1 lets the
  customer use Results in its own products and make them available to end users while it has an
  account. §7.1: Monid claims no ownership of Results. §7.2 and §17.1: Results may be stored only as
  the provider's terms allow, and must be deleted when asked.
- MiniMax Open Platform terms (https://platform.minimax.io/protocol/terms-of-service, effective
  December 2, 2026): "you retain your ownership rights in Client input and generated content".
  MiniMax may also use them to improve its services. General terms:
  https://www.minimax.io/terms-of-service-v2.html.
- Showing generated images on a public demo site is covered by Monid §3.1. Putting them in a
  public repository is **not clearly covered**: the licence is tied to the account, and deletion
  requests must be honoured. So generated images are **kept out of git** (`.gitignore`:
  `game/img/pictures/fq_*`, `cache/originals/`). They exist only in local caches, `dist/` and
  `exports/`. The repo holds only prompts, run metadata and recorded scene text.

## Licenses

Forkquill code: MIT. RPG Maker MV corescript: MIT (KADOKAWA / YOJI OJIMA). pixi.js and the other
bundled libraries: MIT. `@openuidev/lang-core`: MIT. Noto Sans: SIL OFL 1.1 (full text in
`licenses/NotoSans-OFL.txt` and `game/fonts/OFL.txt`). Window skin, system sheets and placeholders
are original CC0 art from `tools/gen-assets.mjs`. No RPG Maker RTP art, music or data is included.
See `licenses/README.md`.
