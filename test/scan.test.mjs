import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Index } from '../lib/index.mjs';
import { save } from '../lib/save.mjs';
import { format, scan } from '../lib/scan.mjs';
import { transform } from '../lib/transform.mjs';

const CODE = `import { TILE } from './grid';
/** How fast the hero walks. */
export const SPEED = 5.0;
const LIMIT = 100_000, NAME = 'x';
const GLOW = '#FFAA00'; // loot glow
const DARK = 0x3a2410;
export const HALF = SPEED * 0.5 + TILE;
const ON: boolean = true;
export const CFG = {
  // golem health
  hp: 90,
  pos: [1, -2.5, .75],
  tint: '#fa0',
  fn: (t: number) => t * 0.3,
} as const;
const COL = new THREE.Color(0xff8800);
const LONG = [1,2,3,4,5,6,7,8,9,10,11,12,13,14];
function walk(dt: number) {
  const k = 0.25;
  return dt * k - 7;
}
class Cam { zoom = 1.5; static MAX = 9; go() { this.zoom = 2.5; } }
enum E { A = 3 }
type T = 5;
`;
const found = scan(CODE, 'src/a.ts');
const get = (name) => found.entries.find((e) => e.id === `src/a.ts#${name}`);

test('finds module values with their comments', () => {
  assert.equal(get('SPEED').value, 5);
  assert.equal(get('SPEED').about, 'How fast the hero walks.');
  assert.equal(get('GLOW').kind, 'color');
  assert.equal(get('GLOW').comment, 'loot glow');
  assert.equal(get('DARK').kind, 'color');
  assert.equal(get('ON').kind, 'bool');
  assert.equal(get('CFG.hp').comment, 'golem health');
  assert.equal(get('CFG.pos.1').value, -2.5);
  assert.deepEqual(get('COL(0)').segs, [{ call: 'Color', isNew: true, arg: 0 }]);
});

test('finds numbers inside functions, sums and classes', () => {
  assert.equal(get('HALF~0').mode, 'formula');
  assert.equal(get('walk.k~0').mode, 'inline');
  assert.equal(get('walk~0').value, 7);
  assert.equal(get('CFG.fn~0').value, 0.3);
  assert.equal(get('Cam.zoom~0').mode, 'inline');
  assert.equal(get('Cam.MAX~0').mode, 'once');
  assert.equal(get('Cam.go.zoom~0').value, 2.5);
});

test('leaves long lists, enums and types out', () => {
  assert.ok(!found.entries.some((e) => /LONG|^E|^T/.test(e.id.split('#')[1])));
  assert.ok(!found.entries.some((e) => e.value === 3 || e.value === 14));
});

test('a value behind a spread waits for a reload', () => {
  const s = scan('const L = [{ a: 5 }, ...MORE, { a: 6 }];', 'src/b.ts');
  assert.deepEqual(s.entries.map((e) => e.mode), ['path', 'once']);
});

test('a constant that only feeds shader text is not called live', () => {
  const { used } = scan('const PULL = 0.3;\nconst FAST = 2;\nconst patch = (s) => s.replace("x", `float pull = ${PULL.toFixed(3)} * k;`);\nconst step = (t) => t * FAST;\n', 'a.ts');
  assert.equal(used.has('PULL'), false);
  assert.equal(used.has('FAST'), true);
});

test('keeps the way the author writes a value', () => {
  const f = (name, v) => format(get(name), v);
  assert.equal(f('SPEED', 6), '6.0');
  assert.equal(f('SPEED', 6.25), '6.25');
  assert.equal(f('LIMIT', 250000), '250_000');
  assert.equal(f('GLOW', '#12ab34'), "'#12AB34'");
  assert.equal(f('DARK', 0x00ff00), '0x00ff00');
  assert.equal(f('CFG.pos.2', 0.5), '.5');
  assert.equal(f('CFG.tint', '#ffaa00'), "'#fa0'");
  assert.equal(f('CFG.tint', '#ffab00'), "'#ffab00'");
  assert.equal(f('walk~0', -3), '(-3)');
  assert.equal(f('CFG.hp', 0.1 + 0.2), '0.3');
});

test('rewrites a module without moving a line', () => {
  const out = transform(CODE, found, { drafts: new Map([['src/a.ts#CFG.hp', 63]]), wrap: new Set(['src/a.ts#walk.k~0']) });
  assert.match(out, /export let {3}SPEED = 5\.0/);
  assert.match(out, /export const CFG/);
  assert.match(out, /hp: 63,/);
  assert.match(out, /const k = \(globalThis\.__knobs\?\.x\["src\/a\.ts#walk.k~0"\]\?\?0\.25\)/);
  assert.equal(out.split('\n').findIndex((l) => l.startsWith('class Cam')), CODE.split('\n').findIndex((l) => l.startsWith('class Cam')));
  assert.equal(scan(out, 'src/a.ts').broken, 0);
});

const project = (code) => {
  const root = mkdtempSync(join(tmpdir(), 'knobs-'));
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src/a.ts'), code);
  return root;
};
const change = (name, to) => {
  const e = get(name);
  return { id: e.id, file: e.file, mode: e.mode, root: e.root, kind: e.kind, snippet: e.snippet, from: e.value, to };
};

test('saves only the changed values', () => {
  const root = project(CODE);
  const res = save(root, [change('CFG.hp', 63), change('CFG.pos.1', -3), change('GLOW', '#112233'), change('walk.k~0', 0.4), change('ON', false)]);
  assert.equal(res.refused.length, 0);
  assert.equal(res.saved.length, 5);
  const want = CODE.replace('hp: 90', 'hp: 63').replace('-2.5', '-3').replace('#FFAA00', '#112233').replace('k = 0.25', 'k = 0.4').replace('= true', '= false');
  assert.equal(readFileSync(join(root, 'src/a.ts'), 'utf8'), want);
});

test('refuses a value someone else changed, and follows one that moved', () => {
  const root = project(CODE.replace('hp: 90', 'hp: 80').replace('  const k', '  const z = 0.9;\n  const k'));
  const res = save(root, [change('CFG.hp', 63), change('walk.k~0', 0.4)]);
  assert.equal(res.refused.length, 1);
  assert.equal(res.refused[0].now, 80);
  const out = readFileSync(join(root, 'src/a.ts'), 'utf8');
  assert.match(out, /hp: 80/);
  assert.match(out, /z = 0\.9;\n  const k = 0\.4;/);
});

test('search understands names, comments, values and lines', () => {
  const ix = new Index(project(CODE)).build();
  const first = (q) => ix.search(q).items[0]?.id.split('#')[1];
  assert.equal(first('golem health'), 'CFG.hp');
  assert.equal(first('hero pace'), 'SPEED');
  assert.equal(first('0.25'), 'walk.k~0');
  assert.equal(first('a.ts:6'), 'DARK');
  assert.equal(ix.search('nonsense').total, 0);
  assert.deepEqual(ix.resolve('CFG.pos').map((e) => e.value), [1, -2.5, 0.75]);
});

test('scripts inside HTML', () => {
  const html = `<!-- <head> --><head data-x="a > b"></head>
<script data-label="a > b" type="module">const SPEED = 3; go(() => SPEED);</script>
<script type="text/x-shader">const FAKE = 1;</script>
<script src="x.js"></script>
<script type=module>\r  // top speed\r  const SPEED = 9;\r  go(() => SPEED);\r</script>`;
  const f = scan(html, 'index.html');
  assert.deepEqual(f.entries.map((e) => [e.id, e.value, e.unit, html.slice(e.start, e.end)]), [
    ['index.html#SPEED', 3, 'index.html', '3'],
    ["index.html#SPEED'2", 9, 'index.html#1', '9'],
  ]);
  assert.equal(f.entries[0].line, 2);
  const out = transform(html, f, { drafts: new Map([["index.html#SPEED'2", 7]]), wrap: new Set() });
  assert.match(out, /let {3}SPEED = 3;[\s\S]*mod\("index\.html",/);
  assert.match(out, /let {3}SPEED = 7;[\s\S]*mod\("index\.html#1",/);
});
