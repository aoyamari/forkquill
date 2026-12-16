# Third-party licenses

| Component | Source | License | File |
|---|---|---|---|
| RPG Maker MV corescript (rpg_*.js, main.js) | github.com/rpgtkoolmv/corescript @ 182e314 | MIT, (c) 2015 KADOKAWA CORPORATION./YOJI OJIMA | rpgmaker-mv-corescript.LICENSE.txt |
| pixi.js 4.5.4 | bundled with corescript | MIT (header in file) | game/js/libs/pixi.js |
| pixi-tilemap, pixi-picture | bundled with corescript | MIT | game/js/libs/ |
| fpsmeter 0.3.1 | bundled with corescript | MIT (header in file) | game/js/libs/fpsmeter.js |
| lz-string | bundled with corescript | MIT / WTFPL | game/js/libs/lz-string.js |
| iphone-inline-video | bundled with corescript | MIT | game/js/libs/iphone-inline-video.browser.js |
| @openuidev/lang-core 1.3.0 | npm | MIT | bundled into game/js/libs/forkquill-core.js |
| zod 4 | npm | MIT | bundled into game/js/libs/forkquill-core.js |
| jpeg-js 0.4.4 | npm (server/tools only, not shipped to the browser) | BSD-3-Clause | node_modules/jpeg-js/LICENSE |
| Noto Sans Regular | Debian fonts-noto-core | SIL OFL 1.1 | NotoSans-OFL.txt (also shipped as game/fonts/OFL.txt) |

Original images in game/img (window skin, system sheets, placeholders) are drawn by
tools/gen-assets.mjs and dedicated to the public domain (CC0). No RPG Maker RTP art, audio or
data is included.

Generated art (Monid -> MiniMax image-01) is NOT in this repository. See the README section
"Generated art and licensing".
