// Runs at the top of <head>, before any game module. Holds the live end of every knob and
// the frame the panel sits in.

(() => {
  if (globalThis.__knobs) return;

  const mods = new Map();
  const cur = new Map();
  const x = Object.create(null);
  let ws = null;
  let queue = [];
  let remotePanels = 0;

  const send = (m) => {
    if (ws?.readyState === 1) ws.send(JSON.stringify(m));
    else queue.push(m);
  };

  const attempt = (f) => {
    try {
      return f();
    } catch {
      return undefined;
    }
  };

  // ---- was the new value read? ----

  const watched = new Map();
  let quietReads = 0;
  const unread = new Set();
  let waitTimer = null;

  /** Swaps a table value for a getter until the game reads it, then puts a plain value back. */
  const watch = (id, holder, key, value) => {
    watched.get(id)?.drop();
    let v = value;
    const drop = () => {
      watched.delete(id);
      attempt(() => Object.defineProperty(holder, key, { value: v, writable: true, enumerable: true, configurable: true }));
    };
    const ok = attempt(() => Object.defineProperty(holder, key, {
      enumerable: true,
      configurable: true,
      get() {
        if (!quietReads) {
          drop();
          send({ t: 'applied', states: { [id]: 'live' } });
        }
        return v;
      },
      set(n) {
        v = n;
      },
    }));
    if (ok) watched.set(id, { drop });
    return Boolean(ok);
  };

  /** Sets a value on a three.js object, then waits for the renderer or the game to read `key`. */
  const put = (id, holder, key, act) => {
    watched.get(id)?.drop();
    act();
    const own = Object.getOwnPropertyDescriptor(holder, key);
    if (!own?.writable || !own.configurable) return true;
    return watch(id, holder, key, holder[key]) ? 'waiting' : true;
  };

  /** Reads done by this file do not count. */
  const unseen = (f) => {
    quietReads++;
    try {
      return f();
    } finally {
      quietReads--;
    }
  };

  // ---- setting values ----

  const recalc = () => {
    for (const m of mods.values()) {
      for (const c of m.calc) {
        const n = attempt(() => c.sum(x));
        if (n === undefined || Object.is(n, c.last)) continue;
        c.last = n;
        attempt(() => c.put(n));
      }
    }
  };

  const plain = (v) => (typeof v === 'string' ? v.toLowerCase() : v);

  /** Follows the path to a value and sets it. Returns false when the page only reads it at load. */
  const setPath = (m, { id, root, segs, value, base }) => {
    if (!m.get[root]) return false;
    if (!segs.length) {
      m.set[root]?.(value);
      return Boolean(m.set[root]);
    }
    const before = [cur.get(id), base, value].map(plain);
    const isOld = (v) => before.includes(plain(v));

    let obj = m.get[root]();
    let holder = null;
    let key = null;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const last = i === segs.length - 1;
      if (typeof s !== 'object') {
        if (obj === null || typeof obj !== 'object' || !(s in obj)) return false;
        holder = obj;
        key = s;
        obj = obj[s];
        continue;
      }
      if (s.call === 'uniform' && obj && 'value' in obj) {
        if (!last) {
          obj = obj.value;
          continue;
        }
        if (obj.value?.isColor) return put(id, obj.value, 'r', () => obj.value.set(value));
        return put(id, obj, 'value', () => (obj.value = value));
      }
      if (s.isNew && last && /Color$/.test(s.call) && s.arg === 0 && obj?.isColor) {
        return put(id, obj, 'r', () => obj.set(value));
      }
      if (s.isNew && last && /^Vector[234]$/.test(s.call) && obj?.setComponent) {
        return put(id, obj, 'xyzw'[s.arg], () => obj.setComponent(s.arg, value));
      }
      if (s.isNew && /Material$/.test(s.call) && i === segs.length - 2 && obj?.isMaterial) {
        const prop = segs[i + 1];
        if (obj[prop]?.isColor) return put(id, obj[prop], 'r', () => obj[prop].set(value));
        return typeof obj[prop] === typeof value ? put(id, obj, prop, () => (obj[prop] = value)) : false;
      }
      if (last) {
        if (!isOld(obj)) return false;
        if (holder) break;
        m.set[root]?.(value);
        return Boolean(m.set[root]);
      }
    }
    // anything else here means the game sorted, filtered or changed the list since it loaded
    if (typeof obj !== typeof value || !isOld(obj)) return false;
    if (Object.isFrozen(holder)) return false;
    return watch(id, holder, key, value) ? 'waiting' : false;
  };

  const setOne = (item) => {
    const m = mods.get(item.file);
    if (!m) return 'unloaded';
    if (item.mode === 'inline') {
      x[item.id] = item.value;
      return m.inline.has(item.id) ? 'live' : 'reload';
    }
    if (item.mode === 'formula') {
      x[item.id] = item.value;
      return m.calc.some((c) => c.ids.includes(item.id)) ? 'live' : 'reload';
    }
    if (item.mode !== 'path') return 'reload';
    if (item.loadOnly) {
      attempt(() => setPath(m, item));
      return 'reload';
    }
    const done = attempt(() => setPath(m, item));
    return done === true ? 'live' : done || 'reload';
  };

  const setAll = (items, quiet) => {
    const states = {};
    unseen(() => {
      for (const it of items) {
        states[it.id] = setOne(it);
        cur.set(it.id, it.value);
      }
      recalc();
    });
    dispatchEvent(new CustomEvent('knobs', { detail: items.map((i) => i.id) }));
    if (quiet) return;
    lastSet = performance.now();
    // most values are read again within a frame or two, so only the ones still unread get reported
    const open = Object.keys(states).filter((id) => states[id] === 'waiting');
    for (const id of open) delete states[id];
    send({ t: 'applied', states });
    clearTimeout(waitTimer);
    open.forEach((id) => unread.add(id));
    waitTimer = setTimeout(() => {
      const still = [...unread].filter((id) => watched.has(id));
      unread.clear();
      if (still.length) send({ t: 'applied', states: Object.fromEntries(still.map((id) => [id, 'waiting'])) });
    }, 700);
  };

  let fresh = [];
  const mod = (file, reg) => {
    const m = {
      set: reg.set,
      get: reg.get,
      inline: new Set(reg.inline),
      calc: reg.calc.map(([ids, sum, put]) => ({ ids, sum, put, last: attempt(() => sum(x)) })),
    };
    mods.set(file, m);
    if (!fresh.length) {
      setTimeout(() => {
        send({ t: 'mods', files: fresh });
        fresh = [];
      }, 50);
    }
    fresh.push(file);
  };

  globalThis.__knobs = { x, mod, mods };

  // ---- link to the server ----

  const connect = () => {
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/__knobs/ws?role=game`);
    ws.onopen = () => {
      const waiting = queue;
      queue = [];
      if (mods.size) send({ t: 'mods', files: [...mods.keys()] });
      waiting.forEach(send);
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === 'set') setAll(m.items, m.quiet);
      else if (m.t === 'reload') location.reload();
      else if (m.t === 'panels') remotePanels = m.remote;
    };
    ws.onclose = () => setTimeout(connect, 1500);
  };
  connect();

  // a count raised past what the game built can break its loop, so the panel hears about it
  let lastSet = -Infinity;
  let lastError = -Infinity;
  addEventListener('error', (e) => {
    const now = performance.now();
    if (now - lastSet > 3000 || now - lastError < 1500) return;
    lastError = now;
    send({ t: 'error', message: String(e.message).slice(0, 200) });
  });

  // ---- the panel frame ----

  const STORE = 'knobs.panel';
  const pref = { open: false, side: 'right', ...attempt(() => JSON.parse(sessionStorage.getItem(STORE))) };
  const ask = new URLSearchParams(location.search).get('knobs');
  if (ask !== null) pref.open = ask !== '0';
  let frame = null;

  const place = () => {
    if (!frame) return;
    attempt(() => sessionStorage.setItem(STORE, JSON.stringify(pref)));
    frame.style.cssText = `position:fixed;top:0;bottom:0;${pref.side}:0;width:min(420px,100vw);height:100%;border:0;z-index:2147483646;background:#15171b;box-shadow:0 0 24px #000a;color-scheme:dark;display:${pref.open ? 'block' : 'none'}`;
  };

  const toGame = () => {
    if (document.activeElement === frame) frame.blur();
    window.focus();
  };

  const show = (open) => {
    pref.open = open;
    if (open && !frame) {
      frame = document.createElement('iframe');
      frame.src = '/__knobs/?frame';
      frame.title = 'Knobs';
      document.documentElement.append(frame);
    }
    if (open) document.exitPointerLock?.();
    place();
    if (!open) toGame();
  };

  addEventListener('message', (e) => {
    if (!frame || e.source !== frame.contentWindow) return;
    if (e.data === 'knobs:close') show(false);
    if (e.data === 'knobs:side') {
      pref.side = pref.side === 'right' ? 'left' : 'right';
      place();
    }
  });

  for (const type of ['keydown', 'keyup']) {
    addEventListener(type, (e) => {
      if (e.code !== 'F10') return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (type === 'keydown' && !e.repeat) show(!pref.open);
    }, true);
  }

  // a click on the game takes the keyboard back from the panel, even when the game cancels the event
  addEventListener('pointerdown', () => document.activeElement === frame && frame && toGame(), true);

  // many games pause on blur, and tuning needs them running
  addEventListener('blur', (e) => {
    if (e.target === window && ((frame && document.activeElement === frame) || remotePanels)) e.stopImmediatePropagation();
  }, true);

  if (pref.open) show(true);
})();
