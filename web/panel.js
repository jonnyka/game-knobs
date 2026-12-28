// The panel. Knows nothing about the game: it shows what the hub sends and sends back changes.

const $ = (id) => document.getElementById(id);
const inFrame = new URLSearchParams(location.search).has('frame') && parent !== window;
const list = $('list');

let ws;
let hub = null;
let found = null;
let query = '';
let holding = false;

const send = (m) => ws?.readyState === 1 && ws.send(JSON.stringify(m));

const make = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter(Boolean));
  return n;
};
const icon = (d) => {
  const t = document.createElement('template');
  t.innerHTML = `<svg viewBox="0 0 20 20"><path d="${d}"/></svg>`;
  return t.content;
};

// ---- colours ----

const toHex = (v) => {
  if (typeof v === 'number') return `#${v.toString(16).padStart(6, '0')}`;
  const h = v.slice(1).toLowerCase();
  return `#${h.length === 3 ? [...h].map((c) => c + c).join('') : h.slice(0, 6)}`;
};
const alphaOf = (v) => (typeof v === 'string' && v.length === 9 ? v.slice(7) : '');

const toHsl = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  const s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  const h = !d ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s * 100, l * 100];
};
const fromHsl = ([h, s, l]) => {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
};

// ---- numbers ----

const whole = (it) => Number.isInteger(it.base) && !it.raw.includes('.');
const stepFor = (it, span) => {
  if (whole(it)) return 1;
  return 10 ** Math.floor(Math.log10(span / 150));
};
const rangeFor = (it) => {
  if (it.min !== undefined) return [it.min, it.max];
  const b = it.base;
  if (!b) return whole(it) ? [-10, 10] : [-1, 1];
  const far = whole(it) ? Math.max(5, Math.abs(b) * 3) : Math.abs(b) * 3;
  return b < 0 ? [-far, 0] : [0, far];
};
const show = (n) => String(Number(Number(n).toPrecision(7)));

// ---- one row ----

const rows = new Map();

class Row {
  constructor(it) {
    this.it = it;
    this.busy = false;
    this.name = make('span', { className: 'name' });
    this.undo = make('button', { className: 'icon', title: 'Back to the source value', onclick: () => send({ t: 'reset', ids: [it.id] }) }, icon('M7 5L3 9l4 4M3 9h9a4 4 0 010 8H9'));
    this.undo.setAttribute('aria-label', 'Back to the source value');
    this.pin = make('button', { className: 'icon pin', title: 'Keep on the board', onclick: () => send({ t: 'pin', id: it.id }) }, icon('M7 3h6l-1 6 3 3H5l3-3zM10 12v5'));
    this.pin.setAttribute('aria-label', 'Keep on the board');
    this.control = make('div');
    this.input = null;
    this.note = make('p');
    this.word = make('p', { className: 'word' });
    this.old = make('span');
    this.link = make('a', { title: 'Open in VS Code' });
    this.top = make('div', { className: 'top' }, this.name, this.undo, this.pin);
    this.el = make('section', { className: 'row' }, this.top, this.note, this.control, this.word, make('div', { className: 'foot' }, this.link, this.old));
    ({ number: () => this.asNumber(), color: () => this.asColor(), bool: () => this.asBool() })[it.kind]();
    this.show(it);
  }

  send(value) {
    this.it = { ...this.it, value, changed: true };
    send({ t: 'set', items: [{ id: this.it.id, value }] });
    this.paint();
  }

  grab(n) {
    n.addEventListener('pointerdown', () => (this.busy = true));
    addEventListener('pointerup', () => (this.busy = false));
  }

  asNumber() {
    this.range = make('input', { type: 'range' });
    this.range.setAttribute('aria-label', this.it.name);
    this.box = make('input', { type: 'text', inputMode: 'decimal', className: 'num' });
    this.box.setAttribute('aria-label', `${this.it.name} value`);
    [this.lo, this.hi] = rangeFor(this.it);
    this.range.oninput = () => this.send(Number(this.range.value));
    this.range.onchange = () => {
      const v = Number(this.range.value);
      if (v >= this.hi) this.hi = this.hi > 0 ? this.hi * 2 : 1;
      else if (v <= this.lo) this.lo = this.lo < 0 ? this.lo * 2 : -this.hi / 3;
      this.paint();
    };
    this.grab(this.range);
    const typed = () => {
      const v = Number(this.box.value.replace(',', '.'));
      if (this.box.value.trim() && Number.isFinite(v) && v !== this.it.value) this.send(v);
      else this.box.value = show(this.it.value);
    };
    this.box.onchange = typed;
    this.box.onkeydown = (e) => {
      if (e.key === 'Enter') typed();
      const way = { ArrowUp: 1, ArrowDown: -1 }[e.key];
      if (!way) return;
      e.preventDefault();
      this.send(Number(show(this.it.value + way * Number(this.range.step) * (e.shiftKey ? 10 : 1))));
      this.box.value = show(this.it.value);
    };
    this.box.onfocus = () => this.box.select();
    this.top.insertBefore(this.box, this.undo);
    this.control.append(this.range);
  }

  asColor() {
    this.swatch = make('input', { type: 'color', className: 'swatch' });
    this.swatch.setAttribute('aria-label', this.it.name);
    this.box = make('input', { type: 'text', className: 'num', spellcheck: false });
    this.box.setAttribute('aria-label', `${this.it.name} hex`);
    const put = (hex) => this.send(typeof this.it.base === 'number' ? Number.parseInt(hex.slice(1), 16) : hex + alphaOf(this.it.value));
    this.swatch.oninput = () => {
      this.hsl = null;
      put(this.swatch.value);
    };
    this.box.onchange = () => {
      const h = this.box.value.trim().replace(/^(#|0x)?/i, '#');
      this.hsl = null;
      if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(h)) put(toHex(h));
      else this.paint();
    };
    this.bars = ['Hue', 'Saturation', 'Lightness'].map((label, i) => {
      const b = make('input', { type: 'range', min: 0, max: i ? 100 : 360, step: i ? 0.5 : 1, title: label });
      b.setAttribute('aria-label', `${this.it.name} ${label.toLowerCase()}`);
      b.oninput = () => {
        this.hsl ??= toHsl(toHex(this.it.value));
        this.hsl[i] = Number(b.value);
        put(fromHsl(this.hsl));
      };
      this.grab(b);
      return b;
    });
    this.top.insertBefore(this.swatch, this.undo);
    this.top.insertBefore(this.box, this.undo);
    this.control.className = 'hsl';
    this.control.append(...this.bars);
  }

  asBool() {
    this.flip = make('button', { className: 'switch', onclick: () => this.send(!this.it.value) });
    this.top.insertBefore(this.flip, this.undo);
  }

  show(it) {
    if (this.busy) it = { ...it, value: this.it.value };
    this.it = it;
    const label = it.note && it.note[0].toUpperCase() + it.note.slice(1);
    this.el.dataset.name = it.name;
    this.name.textContent = label || it.name;
    this.name.classList.toggle('label', Boolean(label));
    this.note.textContent = label ? it.name : it.comment || it.snippet;
    this.note.className = label || (!it.comment && it.snippet) ? 'code' : '';
    this.note.title = [it.about, it.snippet].filter(Boolean).join('\n');
    this.note.hidden = !this.note.textContent;
    this.link.textContent = `${it.file.replace(/^src\//, '')}:${it.line}`;
    this.link.href = `vscode://file${it.path}:${it.line}`;
    this.pin.setAttribute('aria-pressed', String(Boolean(hub?.board?.items.some((i) => i.id === it.id))));
    this.word.replaceChildren();
    if (it.moved !== undefined) this.word.append(`Source is now ${it.raw}`, make('button', { textContent: 'Keep mine', onclick: () => send({ t: 'keepMine', id: it.id }) }));
    else if (it.changed && it.state === 'reload') this.word.append('Shows after a reload');
    else if (it.changed && it.state === 'waiting') this.word.append('The game has not read this since you changed it. It shows the next time it does, or after a reload.');
    else if (it.changed && it.state === 'unloaded') this.word.append('This part of the game is not loaded yet');
    this.word.hidden = !this.word.childNodes.length;
    this.paint();
  }

  paint() {
    const { it } = this;
    const typing = document.activeElement === this.box;
    this.el.classList.toggle('turned', it.changed);
    this.undo.style.visibility = it.changed ? '' : 'hidden';
    this.old.textContent = it.changed ? `was ${it.raw.replaceAll(/['"`]/g, '')}` : '';
    if (it.kind === 'number') {
      this.lo = Math.min(this.lo, it.value);
      this.hi = Math.max(this.hi, it.value);
      this.range.min = this.lo;
      this.range.max = this.hi;
      this.range.step = stepFor(it, this.hi - this.lo || 1);
      this.range.value = it.value;
      if (!typing) this.box.value = show(it.value);
    } else if (it.kind === 'color') {
      const hex = toHex(it.value);
      this.swatch.value = hex;
      if (!typing) this.box.value = hex;
      if (this.hsl && fromHsl(this.hsl) !== hex) this.hsl = null;
      const [h, s, l] = this.hsl ?? toHsl(hex);
      [h, s, l].forEach((v, i) => (this.bars[i].value = v));
      this.bars[0].style.setProperty('--track', 'linear-gradient(90deg,red,#ff0,lime,cyan,blue,#f0f,red)');
      this.bars[1].style.setProperty('--track', `linear-gradient(90deg,hsl(${h} 0% ${l}%),hsl(${h} 100% ${l}%))`);
      this.bars[2].style.setProperty('--track', `linear-gradient(90deg,#000,hsl(${h} ${s}% 50%),#fff)`);
    } else {
      this.flip.textContent = it.value ? 'On' : 'Off';
      this.flip.setAttribute('aria-pressed', String(it.value));
    }
  }
}

// ---- scale a whole list ----

const scaler = (items) => {
  const nums = items.filter((i) => i.kind === 'number' && i.base);
  if (nums.length < 2) return null;
  const out = make('output', { textContent: '100%' });
  const bar = make('input', { type: 'range', min: 0, max: 300, step: 1, value: 100 });
  bar.setAttribute('aria-label', 'Scale all');
  bar.oninput = () => {
    const f = Number(bar.value) / 100;
    out.textContent = `${bar.value}%`;
    const set = nums.map((i) => {
      const v = i.base * f;
      return { id: i.id, value: whole(i) ? Math.sign(i.base) * Math.max(f ? 1 : 0, Math.round(Math.abs(v))) : Number(v.toPrecision(4)) };
    });
    send({ t: 'set', items: set });
  };
  return make('div', { className: 'scale' }, make('span', { textContent: `Scale all ${nums.length}` }), bar, out);
};

// ---- the page ----

let shape = '';

const draw = () => {
  if (!hub) return;
  $('title').textContent = hub.title;
  document.title = `${hub.title} knobs`;
  $('q').placeholder = `Search ${hub.count.toLocaleString('en')} values`;

  const live = new Map([...hub.changed, ...(hub.board?.items ?? [])].map((i) => [i.id, i]));
  const groups = [];
  if (query && found) {
    const items = found.items.map((i) => live.get(i.id) ?? { ...i, value: i.base, changed: false, state: null });
    groups.push({ key: `q:${found.q}`, title: found.total > items.length ? `First ${items.length} of ${found.total}` : `${found.total} found`, items, scale: true });
  } else if (!query) {
    if (hub.board) groups.push({ key: `b:${hub.board.name}`, board: true, title: hub.board.name, items: hub.board.items, scale: true });
    const shown = new Set(hub.board?.items.map((i) => i.id));
    const rest = hub.changed.filter((i) => !shown.has(i.id));
    if (rest.length) groups.push({ key: 'changed', title: hub.board ? 'Also changed' : 'Changed', items: rest });
  }

  const next = JSON.stringify([groups.map((g) => [g.key, g.title, g.items.map((i) => (g.scale ? [i.id, i.base] : i.id))]), hub.boards, hub.count]);
  if (next !== shape) {
    shape = next;
    const kept = new Map(rows);
    rows.clear();
    list.replaceChildren();
    for (const g of groups) {
      const head = make('h2');
      if (g.board && hub.boards.length > 1) {
        const pick = make('select', { onchange: () => send({ t: 'board', name: pick.value }) }, ...hub.boards.map((n) => make('option', { value: n, textContent: n, selected: n === g.title })));
        pick.setAttribute('aria-label', 'Board');
        head.append(pick);
      } else head.append(make('span', { textContent: g.title }));
      list.append(head);
      const s = g.scale && scaler(g.items);
      if (s) list.append(s);
      for (const it of g.items) {
        const r = kept.get(it.id) ?? new Row(it);
        rows.set(it.id, r);
        list.append(r.el);
      }
    }
    if (!groups.length && !query) list.append(make('p', { className: 'empty', textContent: 'Nothing changed yet. Search for a name, a word from a comment, a value or file.ts:120.' }));
  }
  for (const g of groups) for (const it of g.items) rows.get(it.id).show(it);

  const n = hub.changed.length;
  $('save').disabled = !n;
  $('save').textContent = n ? `Save ${n}` : 'Save';
  $('compare').disabled = !n;
  if (!holdAlert) stale();
};

// ---- alerts ----

let holdAlert = null;
const alert = (text, button, act, { bad = false, keep = 0 } = {}) => {
  const a = $('alert');
  a.hidden = !text;
  a.className = bad ? 'bad' : '';
  a.firstElementChild.textContent = text;
  a.lastElementChild.textContent = button ?? '';
  a.lastElementChild.hidden = !button;
  a.lastElementChild.onclick = act;
  clearTimeout(holdAlert);
  holdAlert = keep ? setTimeout(() => ((holdAlert = null), stale()), keep) : null;
};
const stale = () => {
  if (!hub.games) alert('The game is not open', 'Open', () => window.open('/?knobs=0', '_blank'));
  else if (hub.stale.length) alert(`Code changed on disk: ${hub.stale.slice(0, 3).map((f) => f.split('/').at(-1)).join(', ')}${hub.stale.length > 3 ? ` and ${hub.stale.length - 3} more` : ''}`, 'Reload', () => send({ t: 'reload' }));
  else alert('');
};
const values = (n) => `${n} value${n === 1 ? '' : 's'}`;
const refusals = (r) => r.map((x) => `${x.id.split('#')[1]}: ${x.why}${x.now === undefined ? '' : ` (${x.now})`}`).join('. ');

// ---- link ----

const connect = () => {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/__knobs/ws?role=panel${inFrame ? '' : '&outside'}`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'state') {
      hub = m;
      draw();
    } else if (m.t === 'results' && m.q === query) {
      found = m;
      draw();
    } else if (m.t === 'saved') {
      if (m.refused.length) alert(`Saved ${m.count}. ${refusals(m.refused)}`, null, null, { bad: true, keep: 12000 });
      else alert(`Saved ${values(m.count)} to the source`, 'Undo', () => send({ t: 'undoSave' }), { keep: 10000 });
    } else if (m.t === 'error') {
      const what = m.names.length > 2 ? `${m.names.length} values` : m.names.join(' and ');
      alert(`The game broke after you changed ${what}: ${m.message}`, 'Put it back', () => (send({ t: 'resetLast' }), alert('')), { bad: true, keep: 20000 });
    } else if (m.t === 'undone') alert(m.refused.length ? refusals(m.refused) : `Put ${values(m.count)} back`, null, null, { bad: Boolean(m.refused.length), keep: 5000 });
  };
  ws.onclose = () => {
    alert('The knobs server stopped', null, null, { bad: true });
    setTimeout(connect, 1500);
  };
};
connect();

let wait = null;
$('q').oninput = () => {
  query = $('q').value.trim();
  clearTimeout(wait);
  if (!query) {
    found = null;
    draw();
  } else wait = setTimeout(() => send({ t: 'search', q: query }), 90);
};

const hold = (on) => {
  if (holding === on) return;
  holding = on;
  $('compare').classList.toggle('on', on);
  send({ t: 'compare', on });
};
$('compare').onpointerdown = (e) => {
  $('compare').setPointerCapture(e.pointerId);
  hold(true);
};
$('compare').onpointerup = $('compare').onpointercancel = () => hold(false);
$('compare').onkeydown = (e) => [' ', 'Enter'].includes(e.key) && (e.preventDefault(), hold(true));
$('compare').onkeyup = $('compare').onblur = () => hold(false);

$('reload').onclick = () => send({ t: 'reload' });
$('save').onclick = () => send({ t: 'save' });

for (const id of ['side', 'out', 'close']) $(id).hidden = !inFrame;
$('close').onclick = () => parent.postMessage('knobs:close', location.origin);
$('side').onclick = () => parent.postMessage('knobs:side', location.origin);
$('out').onclick = () => {
  window.open('/__knobs/', 'knobs', 'width=460,height=900');
  parent.postMessage('knobs:close', location.origin);
};
addEventListener('keydown', (e) => {
  if (e.code === 'F10' && inFrame) {
    e.preventDefault();
    parent.postMessage('knobs:close', location.origin);
  }
});
