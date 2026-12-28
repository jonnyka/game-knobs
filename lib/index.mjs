// The list of every value in a game, with search.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { isUtf8 } from 'node:buffer';
import { join, relative, resolve } from 'node:path';
import { slash } from './paths.mjs';
import { isHtml, minified, scan } from './scan.mjs';

const SOURCE = /\.[mc]?[jt]sx?$/;
const SKIP_FILE = /\.(test|spec|d|config)\.[mc]?[jt]sx?$/;
const SKIP_DIR = new Set(['node_modules', 'dist', 'build', 'tools', 'test', 'tests', '__tests__', 'docs', 'coverage', 'marketing', 'release', 'vendor', 'vendors', 'third_party']);
/** With Vite these hold files that never run in the page. A plain game may keep its code there. */
const SKIP_VITE = new Set(['public', 'scripts']);
/** Libraries that sit next to the code of a game without a build step. */
const LIBRARY = /\.min\.[mc]?js$|^(three|phaser|pixi|babylon|matter|planck|cannon(-es)?|ammo|rapier|howler|p5|gsap|jquery|react(-dom)?|lodash|socket\.io|peerjs|dat\.gui|lil-gui|OrbitControls|GLTFLoader)([.-](core|module|webgpu|esm|umd|iife|global|legacy|r?\d[\d.]*))*\.[mc]?js$/i;

/** Words people use for the same thing when they describe what they see. */
const ALIKE = [
  ['speed', 'velocity', 'pace', 'fast', 'slow', 'rate'],
  ['colour', 'color', 'tint', 'hue', 'shade'],
  ['size', 'scale', 'big', 'small', 'girth'],
  ['hp', 'health', 'life'],
  ['damage', 'dmg', 'hit', 'power', 'attack'],
  ['time', 'ms', 'seconds', 'secs', 'duration', 'ticks', 'delay', 'cooldown'],
  ['light', 'bright', 'intensity', 'glow', 'brightness', 'exposure'],
  ['volume', 'gain', 'loud', 'quiet'],
  ['transparent', 'opacity', 'alpha', 'fade'],
  ['distance', 'range', 'reach', 'radius', 'far', 'near'],
  ['money', 'cost', 'price', 'gold'],
  ['height', 'tall', 'rise'],
  ['chance', 'odds', 'probability'],
];
const alike = new Map();
for (const g of ALIKE) for (const w of g) alike.set(w, g.filter((x) => x !== w));

const CODE_FILE = /\.([mc]?[jt]sx?|html?)$/;
/** `view.ts:120` */
const LINE = /^(\S+?\.(?:[mc]?[jt]sx?|html?)):(\d+)$/;

const words = (s) => (s.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+(?:\.\d+)?/g) ?? []).map((w) => w.toLowerCase());
const stem = (w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w);

const hit = (list, t, exact, prefix, inside) => {
  let best = 0;
  for (const w of list) {
    if (w === t || stem(w) === t) return exact;
    if (w.startsWith(t)) best = Math.max(best, prefix);
    else if (t.length > 2 && w.includes(t)) best = Math.max(best, inside);
  }
  return best;
};

export class Index {
  constructor(root, vite = true) {
    this.root = root;
    this.vite = vite;
    this.src = vite && existsSync(join(root, 'src'));
    this.files = new Map();
    this.byId = new Map();
  }

  build() {
    if (this.src) {
      this.walk(join(this.root, 'src'));
      const page = join(this.root, 'index.html');
      if (existsSync(page)) this.read(page);
    } else this.walk(this.root);
    return this;
  }

  /** Whether a file that was just added belongs in the index. */
  covers(file) {
    return this.files.has(file) || ((!this.src || file.startsWith('src/')) && !this.outside(file));
  }

  /** Whether a file sits in a folder of libraries, tools or built code. */
  outside(file) {
    return file.split('/').slice(0, -1).some((d) => (d.startsWith('.') && d !== '..') || this.skips(d));
  }

  skips(dir) {
    return SKIP_DIR.has(dir) || (this.vite && SKIP_VITE.has(dir));
  }

  walk(dir) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.')) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!this.skips(e.name)) this.walk(p);
      } else if (e.isFile() && this.takes(p)) this.read(p);
    }
  }

  takes(path) {
    const p = slash(path);
    const name = p.slice(p.lastIndexOf('/') + 1);
    return (SOURCE.test(name) || isHtml(name)) && !SKIP_FILE.test(name) && !LIBRARY.test(name) && !p.includes('/node_modules/');
  }

  rel(path) {
    return slash(relative(this.root, path));
  }

  read(path) {
    const file = this.rel(path);
    for (const e of this.files.get(file)?.entries ?? []) this.byId.delete(e.id);
    if (!existsSync(path)) return void this.files.delete(file);
    const bytes = readFileSync(path);
    if (!isUtf8(bytes)) return void this.files.delete(file); // saving would damage the other letters
    const code = bytes.toString();
    if (!isHtml(file) && minified(code)) return void this.files.delete(file);
    const found = scan(code, file);
    this.files.set(file, found);
    for (const e of found.entries) this.byId.set(e.id, e);
    return found;
  }

  get size() {
    let n = 0;
    for (const e of this.byId.values()) if (e.mode === 'path' || e.mode === 'formula') n++;
    return n;
  }

  wordsOf(e) {
    e.words ??= {
      name: words(e.id.slice(e.file.length + 1).replace(/~\d+$/, '')),
      last: words(e.name.split('.').at(-1)),
      note: words(`${e.comment} ${e.about}`),
      file: words(e.file.replace(/^src\//, '').replace(/\.\w+$/, '')),
      code: e.mode === 'path' ? [] : words(e.snippet),
    };
    return e.words;
  }

  /** Best matches first. Every word has to match something: the name, its comment, the file or the value. */
  search(query, { limit = 80, loaded = null } = {}) {
    const q = slash(query.trim());
    if (!q) return { total: 0, items: [] };

    const at = LINE.exec(q);
    if (at) {
      const items = this.atLine(at[1], Number(at[2]));
      return { total: items.length, items: items.slice(0, limit) };
    }

    const tokens = q.split(/\s+/).flatMap((t) => (/^-?\.?\d/.test(t) || /^(#|0x)/i.test(t) || CODE_FILE.test(t) ? [t] : words(t).map(stem)));
    const scored = [];
    for (const e of this.byId.values()) {
      const deep = e.mode === 'inline' || e.mode === 'once';
      if (deep && (e.value === 0 || e.value === 1)) continue;
      const w = this.wordsOf(e);
      let score = 0;
      for (const t of tokens) {
        let s = 0;
        if (CODE_FILE.test(t)) s = e.file.endsWith(t) ? 5 : 0;
        else if (/^(#|0x)/i.test(t)) s = e.raw.toLowerCase().includes(t.toLowerCase()) ? 10 : 0;
        else {
          if (/^-?\.?\d/.test(t)) s = e.value === Number(t) ? 9 : 0;
          s = Math.max(s, hit(w.name, t, 10, 7, 4) + (w.last.includes(t) ? 3 : 0), hit(w.note, t, 4, 3, 0), hit(w.file, t, 4, 3, 2), hit(w.code, t, 3, 2, 0));
          for (const other of alike.get(t) ?? []) s = Math.max(s, 0.6 * hit(w.name, other, 10, 4, 0), 0.5 * hit(w.note, other, 4, 0, 0));
        }
        if (!s) {
          score = 0;
          break;
        }
        score += s;
      }
      if (!score) continue;
      if (deep) score *= 0.5;
      if (loaded?.has(e.file)) score += 2;
      scored.push([score, e]);
    }
    scored.sort((a, b) => b[0] - a[0] || (a[1].file < b[1].file ? -1 : a[1].file > b[1].file ? 1 : a[1].start - b[1].start));
    return { total: scored.length, items: scored.slice(0, limit).map((s) => s[1]) };
  }

  atLine(name, line) {
    const tail = slash(name);
    const abs = slash(resolve(tail));
    const out = [];
    for (const [file, f] of this.files) {
      if (file !== tail && !file.endsWith(`/${tail}`) && slash(resolve(this.root, file)) !== abs && !abs.endsWith(`/${file}`)) continue;
      out.push(...f.entries.filter((e) => e.line === line));
    }
    return out;
  }

  /** Turns what someone typed (`SCALE.wand`, `view.ts#SCALE.wand`, `view.ts:253`) into ids. */
  resolve(typed) {
    const spec = slash(typed);
    if (this.byId.has(spec)) return [this.byId.get(spec)];
    const at = LINE.exec(spec);
    if (at) return this.atLine(at[1], Number(at[2]));
    const [tail, name] = spec.includes('#') ? spec.split('#') : ['', spec];
    const fits = [...this.byId.values()].filter((e) => {
      if (tail && e.file !== tail && !e.file.endsWith(`/${tail}`)) return false;
      const n = e.id.slice(e.file.length + 1);
      return n === name || n.startsWith(`${name}.`) || n.startsWith(`${name}(`) || n.startsWith(`${name}~`);
    });
    const exact = fits.filter((e) => e.id.endsWith(`#${name}`));
    return exact.length ? exact : fits;
  }
}
