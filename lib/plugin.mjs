// Vite plugin and hub. Sits between the panel (iframe, second window or phone) and every open
// copy of the game, and owns the unsaved values.

import { readFileSync, watchFile } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Index } from './index.mjs';
import { slash } from './paths.mjs';
import { save } from './save.mjs';
import { colorHex, isHtml, same, scan, tidy } from './scan.mjs';
import { transform } from './transform.mjs';

const WEB = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css' };

/** Only this machine and plain LAN addresses, so a web page elsewhere cannot reach the save step. */
export const localHost = (host = '') => /^(localhost|\[::1\]|\d+\.\d+\.\d+\.\d+)(:\d+)?$/.test(host);

const cleanValue = (e, v) => {
  if (e.kind === 'bool') return typeof v === 'boolean' ? v : undefined;
  if (e.kind === 'number') return Number.isFinite(v) ? tidy(v) : undefined;
  const hex = colorHex(v);
  if (!/^([0-9a-f]{6}|[0-9a-f]{8})$/.test(hex)) return undefined;
  return /^0x/i.test(e.raw) ? Number.parseInt(hex.slice(0, 6), 16) : `#${hex}`;
};

export function knobs({ store, root, vite, title, onIdle }) {
  const index = new Index(root, vite).build();
  /** id -> { value, base, state } */
  const drafts = new Map();
  for (const d of store.drafts) {
    const e = index.byId.get(d.id);
    if (e && !same(e.kind, e.value, d.value)) drafts.set(d.id, { value: d.value, base: d.base, state: 'reload' });
  }
  const loaded = new Set();
  const stale = new Set();
  const games = new Set();
  const panels = new Set();
  let board = store.boards.at(-1)?.name ?? null;
  let lastSave = null;
  /** The values of the latest change, so an error right after it can be put back. */
  let lastIds = [];
  let server = null;

  const boardNow = () => store.boards.find((b) => b.name === board) ?? null;
  const say = (set, m) => {
    const text = JSON.stringify(m);
    for (const s of set) if (s.readyState === 1) s.send(text);
  };

  // ---- what the panel sees ----

  const view = (e) => {
    const d = drafts.get(e.id);
    return {
      id: e.id, file: e.file, line: e.line, path: slash(join(root, e.file)).replace(/^\/?/, '/'), name: e.id.slice(e.file.length + 1), kind: e.kind, mode: e.mode, raw: e.raw,
      base: e.value, value: d ? d.value : e.value, changed: Boolean(d), state: d?.state ?? null,
      moved: d && !same(e.kind, d.base, e.value) ? d.base : undefined,
      comment: e.comment || (e.segs?.length ? '' : e.about), about: e.about,
      snippet: e.mode === 'path' ? '' : e.snippet, loaded: loaded.has(e.file),
    };
  };

  const state = () => {
    const b = boardNow();
    return {
      t: 'state', title, count: index.size, games: games.size, stale: [...stale],
      changed: [...drafts.keys()].map((id) => index.byId.get(id)).filter(Boolean).map(view),
      boards: store.boards.map((x) => x.name),
      board: b && { name: b.name, items: b.items.filter((i) => index.byId.has(i.id)).map((i) => ({ ...view(index.byId.get(i.id)), min: i.min, max: i.max, note: i.note })) },
      lastSave: lastSave && { count: lastSave.saved.length },
    };
  };
  let timer = null;
  const tell = () => {
    timer ??= setTimeout(() => {
      timer = null;
      say(panels, state());
    }, 40);
  };

  const keep = () => {
    store.drafts = [...drafts].map(([id, d]) => ({ id, value: d.value, base: d.base }));
  };
  let keepTimer = null;
  const keepSoon = () => {
    clearTimeout(keepTimer);
    keepTimer = setTimeout(keep, 300);
  };

  // ---- the page ----

  /** The next reload has to rebuild this module with the new values in it. */
  const forget = (files) => {
    for (const f of new Set(files)) for (const m of server?.moduleGraph.getModulesByFile(slash(join(root, f))) ?? []) server.moduleGraph.invalidateModule(m);
  };

  /** A plain constant nothing reads inside a function only matters while the game loads. */
  const loadOnly = (e) => {
    if (e.mode !== 'path' || e.segs.length) return false;
    for (const f of index.files.values()) if (f.used.has(e.root) || f.derived.some((d) => d.names.has(e.root))) return false;
    return true;
  };

  const wire = (e, value) => ({ id: e.id, file: e.unit ?? e.file, root: e.root, mode: e.mode, segs: e.segs ?? [], base: e.value, value, loadOnly: loadOnly(e) || undefined });

  const push = (ids, { quiet = false, old = false, to = games } = {}) => {
    const items = ids.map((id) => index.byId.get(id)).filter(Boolean).map((e) => wire(e, old || !drafts.has(e.id) ? e.value : drafts.get(e.id).value));
    if (items.length) say(to, { t: 'set', items, quiet });
  };

  const change = (list) => {
    const ids = [];
    for (const { id, value } of list) {
      const e = index.byId.get(id);
      const v = e && cleanValue(e, value);
      if (v === undefined) continue;
      if (same(e.kind, v, e.value)) drafts.delete(id);
      else drafts.set(id, { base: e.value, state: null, ...drafts.get(id), value: v });
      ids.push(id);
    }
    lastIds = ids;
    forget(ids.map((id) => index.byId.get(id).file));
    push(ids);
    keepSoon();
    tell();
  };

  const reset = (ids) => {
    const known = ids.filter((id) => drafts.delete(id));
    forget(known.map((id) => index.byId.get(id)?.file).filter(Boolean));
    push(known);
    keepSoon();
    tell();
  };

  const write = (changes, { undo = false } = {}) => {
    const res = save(root, changes);
    for (const f of new Set(changes.map((c) => c.file))) index.read(join(root, f));
    for (const s of res.saved) drafts.delete(s.id);
    if (res.saved.length) {
      lastSave = undo ? null : res;
      store.addSave({ at: new Date().toISOString(), board, undo, saved: res.saved.map(({ file, line, id, was, now }) => ({ file, line, id, was, now })) });
    }
    forget(changes.map((c) => c.file));
    push(changes.map((c) => c.id), { quiet: true });
    keep();
    tell();
    return res;
  };

  let boardsText = JSON.stringify(store.boards);
  const editBoards = (fn) => {
    const all = store.boards;
    fn(all);
    store.boards = all;
    boardsText = JSON.stringify(all);
    tell();
  };
  /** `knobs board` writes the file while the game runs, and the panel switches to that board. */
  const onBoards = () => {
    const all = store.boards;
    if (JSON.stringify(all) === boardsText) return;
    boardsText = JSON.stringify(all);
    board = all.at(-1)?.name ?? null;
    forget(all.flatMap((b) => b.items.map((i) => index.byId.get(i.id)?.file)).filter(Boolean));
    tell();
  };

  const onPanel = (ws, m) => {
    if (m.t === 'search') {
      const { total, items } = index.search(m.q, { loaded });
      ws.send(JSON.stringify({ t: 'results', q: m.q, total, items: items.map(view) }));
    } else if (m.t === 'set') change(m.items);
    else if (m.t === 'reset') reset(m.ids);
    else if (m.t === 'resetLast') reset(lastIds);
    else if (m.t === 'resetAll') reset([...drafts.keys()]);
    else if (m.t === 'compare') push([...drafts.keys()], { quiet: true, old: m.on });
    else if (m.t === 'reload') {
      stale.clear();
      say(games, { t: 'reload' });
      tell();
    } else if (m.t === 'save') {
      const list = [...drafts].map(([id, d]) => [index.byId.get(id), d]).filter(([e]) => e);
      const res = write(list.map(([e, d]) => ({ id: e.id, file: e.file, mode: e.mode, root: e.root, kind: e.kind, snippet: e.snippet, from: d.base, to: d.value })));
      say(panels, { t: 'saved', count: res.saved.length, refused: res.refused });
    } else if (m.t === 'undoSave' && lastSave) {
      const res = write(lastSave.saved.map((s) => ({ id: s.id, file: s.file, mode: s.mode, root: s.root, kind: s.kind, snippet: index.byId.get(s.id)?.snippet, from: s.to, to: s.from })), { undo: true });
      say(panels, { t: 'undone', count: res.saved.length, refused: res.refused });
    } else if (m.t === 'keepMine') {
      const e = index.byId.get(m.id);
      if (e && drafts.has(m.id)) drafts.get(m.id).base = e.value;
      keepSoon();
      tell();
    } else if (m.t === 'board') {
      board = m.name;
      tell();
    } else if (m.t === 'pin') {
      editBoards((all) => {
        let b = all.find((x) => x.name === board);
        if (!b) all.push((b = { name: 'Pinned', items: [] }));
        board = b.name;
        const at = b.items.findIndex((i) => i.id === m.id);
        if (at < 0) b.items.push({ id: m.id });
        else b.items.splice(at, 1);
      });
      forget([index.byId.get(m.id)?.file].filter(Boolean));
    }
  };

  const onGame = (ws, m) => {
    if (m.t === 'mods') {
      const files = new Set(m.files.map((f) => f.replace(/#\d+$/, ''))); // index.html#1 is its second script
      files.forEach((f) => loaded.add(f));
      push([...drafts.keys()].filter((id) => files.has(index.byId.get(id)?.file)), { to: [ws] });
      tell();
    } else if (m.t === 'applied') {
      for (const [id, s] of Object.entries(m.states)) if (drafts.has(id)) drafts.get(id).state = s;
      tell();
    } else if (m.t === 'error' && lastIds.some((id) => drafts.has(id))) {
      say(panels, { t: 'error', message: m.message, names: lastIds.map((id) => id.split('#')[1]) });
    }
  };

  // ---- idle stop ----

  let idle = null;
  const checkIdle = () => {
    clearTimeout(idle);
    if (!games.size && !panels.size) idle = setTimeout(() => onIdle?.(), 3 * 3600_000).unref();
  };
  checkIdle();

  const wrapSet = () => new Set(store.boards.flatMap((b) => b.items.map((i) => i.id)));

  /** The served version of a source file, or null when it holds nothing to change. */
  const settable = (code, path) => {
    const file = index.rel(path);
    if (!index.files.has(file) && !index.outside(file)) index.read(path);
    if (!index.files.has(file)) return null;
    return transform(code, scan(code, file), { drafts: new Map([...drafts].map(([k, d]) => [k, d.value])), wrap: wrapSet() });
  };

  /** Adds the page script ahead of every other script, and makes the inline ones settable. */
  const page = (html, { filename }) => {
    const out = (index.takes(filename) && settable(html, filename)) || html;
    const bare = out.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
    const best = [/<head\b(?:"[^"]*"|'[^']*'|[^"'>])*>/i, /<html\b(?:"[^"]*"|'[^']*'|[^"'>])*>/i, /<!doctype[^>]*>/i].map((r) => r.exec(bare)).find(Boolean);
    const cut = best ? best.index + best[0].length : 0;
    return `${out.slice(0, cut)}<script>${readFileSync(join(WEB, 'game.js'), 'utf8')}</script>${out.slice(cut)}`;
  };

  return {
    name: 'knobs',
    enforce: 'pre',
    apply: 'serve',

    configureServer(s) {
      server = s;
      watchFile(store.file('boards.json'), { interval: 500 }, onBoards);
      const wss = new WebSocketServer({ noServer: true });
      s.httpServer?.on('upgrade', (req, socket, head) => {
        const url = URL.parse(req.url, 'http://x');
        if (url?.pathname !== '/__knobs/ws') return;
        const origin = URL.parse(req.headers.origin ?? '')?.host ?? '';
        if (origin !== req.headers.host || !localHost(origin)) return void socket.destroy();
        wss.handleUpgrade(req, socket, head, (ws) => {
          const role = url.searchParams.get('role') === 'game' ? 'game' : 'panel';
          const set = role === 'game' ? games : panels;
          ws.outside = url.searchParams.has('outside');
          set.add(ws);
          const count = () => say(games, { t: 'panels', remote: [...panels].filter((p) => p.outside).length });
          ws.on('message', (d) => {
            try {
              (role === 'game' ? onGame : onPanel)(ws, JSON.parse(d));
            } catch (err) {
              s.config.logger.error(`knobs: ${err.stack}`);
            }
          });
          ws.on('close', () => {
            set.delete(ws);
            count();
            checkIdle();
            tell();
          });
          count();
          checkIdle();
          tell();
        });
      });

      s.middlewares.use('/__knobs', (req, res, next) => {
        const path = req.url.split('?')[0];
        if (path === '/ping') return void res.end(JSON.stringify({ name: store.name, pid: process.pid }));
        const name = path === '/' || path === '' ? 'panel.html' : path.slice(1);
        if (!/^panel\.(html|js|css)$/.test(name)) return next();
        res.setHeader('Content-Type', `${TYPES[name.split('.')[1]]}; charset=utf-8`);
        res.setHeader('Cache-Control', 'no-store');
        res.end(readFileSync(join(WEB, name)));
      });

      const onFile = (path) => {
        if (!index.takes(path)) return;
        const file = index.rel(path);
        if (!index.covers(file)) return;
        const had = JSON.stringify(index.files.get(file)?.entries.map((e) => [e.id, e.raw]));
        const own = had === JSON.stringify(index.read(path)?.entries.map((e) => [e.id, e.raw]));
        for (const [id, d] of drafts) {
          const e = index.byId.get(id);
          if (e?.file === file && same(e.kind, e.value, d.value)) drafts.delete(id);
        }
        if (!own && loaded.has(file)) stale.add(file);
        tell();
      };
      s.watcher.on('change', onFile).on('add', onFile).on('unlink', onFile);
    },

    // Vite 2 and 3 read `enforce` and `transform`, later versions read `order` and `handler`
    transformIndexHtml: { order: 'pre', enforce: 'pre', handler: page, transform: page },

    transform(code, id, opts) {
      if (opts?.ssr || id.startsWith('\0')) return null;
      const [path, query = ''] = id.split('?');
      if (/(^|&)(raw|url)\b/.test(query) || isHtml(path) || !index.takes(path) || !isAbsolute(path)) return null;
      const out = settable(code, path);
      return out && { code: out, map: null };
    },

    // other sessions edit the same checkout, so their changes wait for a reload instead of ending the run
    handleHotUpdate: () => [],
  };
}
