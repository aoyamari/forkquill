// Generates a minimal, original RPG Maker MV database (no RTP content).
import { writeFileSync, mkdirSync } from 'node:fs';
const dir = new URL('../game/data/', import.meta.url).pathname;
mkdirSync(dir, { recursive: true });
const w = (name, obj) => writeFileSync(dir + name, JSON.stringify(obj));
const se = () => ({ name: '', pan: 0, pitch: 100, volume: 90 });
const audio = () => ({ name: '', pan: 0, pitch: 100, volume: 90 });
const vehicle = () => ({ bgm: audio(), characterIndex: 0, characterName: '', startMapId: 0, startX: 0, startY: 0 });

for (const f of ['Actors', 'Classes', 'Skills', 'Items', 'Weapons', 'Armors', 'Enemies', 'Troops', 'States', 'Animations', 'CommonEvents']) w(`${f}.json`, [null]);
w('Tilesets.json', [null, { id: 1, flags: new Array(8192).fill(0), mode: 1, name: 'Blank', note: '', tilesetNames: new Array(9).fill('') }]);
w('MapInfos.json', [null, { id: 1, expanded: false, name: 'Stage', order: 1, parentId: 0, scrollX: 0, scrollY: 0 }]);
const W = 17, H = 13;
w('Map001.json', {
  autoplayBgm: false, autoplayBgs: false, battleback1Name: '', battleback2Name: '', bgm: audio(), bgs: audio(),
  disableDashing: true, displayName: '', encounterList: [], encounterStep: 30, height: H, note: '',
  parallaxLoopX: false, parallaxLoopY: false, parallaxName: '', parallaxShow: true, parallaxSx: 0, parallaxSy: 0,
  scrollType: 0, specifyBattleback: false, tilesetId: 1, width: W, data: new Array(W * H * 6).fill(0), events: [null],
});
const words = (n, p) => Array.from({ length: n }, (_, i) => `${p}${i}`);
w('System.json', {
  airship: vehicle(), boat: vehicle(), ship: vehicle(),
  armorTypes: [''], attackMotions: [], battleBgm: audio(), battleback1Name: '', battleback2Name: '', battlerHue: 0, battlerName: '',
  currencyUnit: 'G', defeatMe: audio(), editMapId: 1, elements: [''], equipTypes: [''],
  gameTitle: 'OpenUI Stream (spike)', gameoverMe: audio(), locale: 'en_US', magicSkills: [], menuCommands: [true, true, true, true, true, true],
  optDisplayTp: false, optDrawTitle: false, optExtraExp: false, optFloorDeath: false, optFollowers: false, optSideView: false, optSlipDeath: false, optTransparent: true,
  partyMembers: [], skillTypes: [''], sounds: Array.from({ length: 24 }, se), startMapId: 1, startX: 8, startY: 6,
  switches: ['', 'Trust', 'Fled', 'AskedFire', ...new Array(17).fill('')], variables: ['', 'LastChoice', 'BranchDepth', ...new Array(18).fill('')],
  terms: {
    basic: ['Level', 'Lv', 'HP', 'HP', 'MP', 'MP', 'TP', 'TP', 'EXP', 'EXP'],
    commands: ['Fight', 'Escape', 'Attack', 'Guard', 'Item', 'Skill', 'Equip', 'Status', 'Formation', 'Save', 'Game End', 'Options', 'Weapon', 'Armor', 'Key Item', 'Equip', 'Optimize', 'Clear', 'New Game', 'Continue', null, 'To Title', 'Cancel', null, 'Buy', 'Sell'],
    params: ['Max HP', 'Max MP', 'Attack', 'Defense', 'M.Attack', 'M.Defense', 'Agility', 'Luck', 'Hit', 'Evasion'],
    messages: {
      actionFailure: '', actorDamage: '', actorDrain: '', actorGain: '', actorLoss: '', actorNoDamage: '', actorNoHit: '', actorRecovery: '',
      alwaysDash: 'Always Dash', bgmVolume: 'BGM Volume', bgsVolume: 'BGS Volume', buffAdd: '', buffRemove: '', commandRemember: 'Command Remember',
      counterAttack: '', criticalToActor: '', criticalToEnemy: '', debuffAdd: '', defeat: '', emerge: '', enemyDamage: '', enemyDrain: '',
      enemyGain: '', enemyLoss: '', enemyNoDamage: '', enemyNoHit: '', enemyRecovery: '', escapeFailure: '', escapeStart: '', evasion: '',
      expNext: '', expTotal: '', file: 'File', levelUp: '', loadMessage: 'Load which file?', magicEvasion: '', magicReflection: '',
      meVolume: 'ME Volume', obtainExp: '', obtainGold: '', obtainItem: '', obtainSkill: '', partyName: '', possession: '', preemptive: '',
      saveMessage: 'Save to which file?', seVolume: 'SE Volume', substitute: '', surprise: '', useItem: '', victory: '',
    },
  },
  testBattlers: [], testTroopId: 0, title1Name: '', title2Name: '', titleBgm: audio(), victoryMe: audio(), weaponTypes: [''],
  windowTone: [0, 0, 0, 0], versionId: 1, hasEncryptedImages: false, hasEncryptedAudio: false, encryptionKey: '',
});
console.log('data -> game/data');
