# Forkquill: submission

## One-liner

Forkquill streams OpenUI Lang into native RPG Maker MV windows: AI visual novels with Monid art, exportable to MV.

## Short description

A model writes each visual-novel scene as OpenUI Lang. The official streaming parser runs inside the RPG Maker MV runtime, so every statement becomes a native window as it parses: message pages with a name tab, a choice list that opens dimmed while the model is still writing, portraits that slide in. Monid generates the backgrounds and the cut-out portraits. The public demo replays real recorded streams; "▶ Try LIVE" (or OK on a locked choice) generates new branches live with a free model, up to 200 a day. Any story exports to plain MV events.

## Track

Renderer. Forkquill is an OpenUI Lang renderer whose target is a game engine's native UI (RPG Maker MV windows), not HTML. Rule Zero: the model's answer is always an OpenUI Lang scene, and every streamed line must parse as one.

## How Monid is used (Best Use of Monid)

All generated art goes through Monid: minimax `/v1/image_generation` (MiniMax image-01), with discover, inspect, run and polling. Backgrounds come from the scene's description. Portraits are generated on a flat magenta key and cut out locally, with a strict matte check; a failed cut-out falls back to a passing portrait of the same character, never a box. The first portrait of a character goes back to Monid as `subject_reference`, so later portraits keep the same face, and each character has a locked costume palette. Every run is cached by content hash and logged with its real cost from Monid's response; a spend cap is checked before each run. Total so far: 48 runs, $0.1645.

## Links

- Live: https://forkquill.netlify.app (recorded demo; click "▶ Try LIVE" or press L for live mode)
- GitHub: https://github.com/aoyamari/forkquill
- Demo video (80 s, 1920x1080, AI voice-over, headless capture): https://youtu.be/Cou3PSDCH2U (mp4 + subtitles mirror: https://github.com/aoyamari/forkquill/releases/tag/demo-v1)
