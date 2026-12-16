// Builds the MIT-licensed RPG Maker MV corescript (github.com/rpgtkoolmv/corescript)
// into game/js. Pinned commit; the clone lives in vendor/ (gitignored).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const REPO = 'https://github.com/rpgtkoolmv/corescript.git';
const COMMIT = '182e31449707ba7e406db0485c44c2a9d11e2dcd';
const root = new URL('..', import.meta.url).pathname;
const src = join(root, 'vendor/corescript');
const out = join(root, 'game');

if (!existsSync(src)) {
  mkdirSync(join(root, 'vendor'), { recursive: true });
  execFileSync('git', ['clone', '-q', REPO, src], { stdio: 'inherit' });
}
execFileSync('git', ['-C', src, 'checkout', '-q', COMMIT], { stdio: 'inherit' });

for (const mod of ['rpg_core', 'rpg_managers', 'rpg_objects', 'rpg_scenes', 'rpg_sprites', 'rpg_windows']) {
  const order = JSON.parse(readFileSync(join(src, `${mod}.json`), 'utf8'));
  const body = order.map((f) => readFileSync(join(src, f), 'utf8')).join('\n');
  writeFileSync(join(out, 'js', `${mod}.js`), body);
}
for (const f of readdirSync(join(src, 'js/libs'))) copyFileSync(join(src, 'js/libs', f), join(out, 'js/libs', f));
copyFileSync(join(src, 'js/main.js'), join(out, 'js/main.js'));
copyFileSync(join(src, 'LICENSE'), join(root, 'licenses/rpgmaker-mv-corescript.LICENSE.txt'));
console.log(`corescript ${COMMIT.slice(0, 7)} -> game/js`);
