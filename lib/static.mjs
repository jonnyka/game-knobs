// A small file server for games without a build step. It has the parts of a Vite dev server the
// knobs plugin uses, and leaves import maps, classic scripts and paths to the browser.

import { createReadStream, existsSync, readFileSync, statSync, watch } from 'node:fs';
import { isUtf8 } from 'node:buffer';
import { createServer } from 'node:http';
import { extname, join, sep } from 'node:path';
import { localHost } from './plugin.mjs';
import { isHtml } from './scan.mjs';

const TYPES = {
  html: 'text/html', htm: 'text/html', js: 'text/javascript', mjs: 'text/javascript', cjs: 'text/javascript', css: 'text/css', json: 'application/json', map: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon',
  mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', flac: 'audio/flac', opus: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', wasm: 'application/wasm', glb: 'model/gltf-binary', gltf: 'model/gltf+json', txt: 'text/plain', xml: 'text/xml',
};
const TEXT = /^text\/|json|svg|xml/;

export function serveStatic({ root, port, lan, plugin }) {
  const uses = [];
  const heard = { add: [], change: [], unlink: [] };
  const watcher = {
    on(what, fn) {
      heard[what].push(fn);
      return watcher;
    },
  };

  /** The file behind a URL, or null when it is missing, hidden or outside the game. */
  const fileFor = (url) => {
    let path;
    try {
      path = decodeURIComponent(url);
    } catch {
      return null;
    }
    if (path.includes('\0') || path.split(/[\\/]/).some((p) => p.startsWith('.') && p !== '.well-known')) return null;
    let file = join(root, path);
    if (file !== root && !file.startsWith(root.endsWith(sep) ? root : root + sep)) return null;
    if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
    if (!existsSync(file) || !statSync(file).isFile()) return null;
    return file;
  };

  const sendFile = (req, res, file) => {
    const { size } = statSync(file);
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
    let start = 0;
    let end = size - 1;
    if (range && (range[1] || range[2])) {
      if (range[1]) [start, end] = [Number(range[1]), range[2] ? Math.min(Number(range[2]), end) : end];
      else start = Math.max(0, size - Number(range[2]));
      if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` });
        return void res.end();
      }
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    }
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Length', size ? end - start + 1 : 0);
    if (req.method === 'HEAD' || !size) return void res.end();
    createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  };

  const answer = async (req, res) => {
    if (!localHost(req.headers.host)) {
      res.writeHead(403);
      return void res.end('knobs only answers this machine and the local network');
    }
    const [asked, query] = req.url.split('?');
    const path = asked.replace(/^\/+/, '/');
    for (const { at, fn } of uses) {
      if (path !== at && !path.startsWith(`${at}/`)) continue;
      let passed = false;
      req.url = req.url.slice(at.length) || '/';
      fn(req, res, () => (passed = true));
      if (!passed) return;
    }
    const file = fileFor(path);
    if (!file) {
      res.writeHead(path === '/favicon.ico' ? 204 : 404);
      return void res.end();
    }
    if (!path.endsWith('/') && statSync(join(root, decodeURIComponent(path))).isDirectory()) {
      res.writeHead(302, { Location: `${path}/${query === undefined ? '' : `?${query}`}` });
      return void res.end();
    }
    const type = TYPES[extname(file).slice(1).toLowerCase()] ?? 'application/octet-stream';
    const bytes = TEXT.test(type) && readFileSync(file);
    const utf8 = bytes && isUtf8(bytes);
    res.setHeader('Content-Type', utf8 ? `${type}; charset=utf-8` : type);
    res.setHeader('Cache-Control', 'no-store');
    if (isHtml(file)) {
      const enc = utf8 ? 'utf8' : 'latin1'; // latin1 keeps the bytes of any other encoding
      return void res.end(plugin.transformIndexHtml.handler(bytes.toString(enc), { filename: file }), enc);
    }
    const code = utf8 && type === 'text/javascript' && plugin.transform(bytes.toString(), file)?.code;
    if (code) return void res.end(code);
    sendFile(req, res, file);
  };

  const httpServer = createServer((req, res) => {
    answer(req, res).catch((e) => {
      console.error(e.stack);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });

  // editors write a file in several steps, so wait until it is quiet
  const waiting = new Map();
  const watching = watch(root, { recursive: true }, (_, name) => {
    if (!name || /(^|[\\/])(node_modules|\.git)([\\/]|$)/.test(name)) return;
    clearTimeout(waiting.get(name));
    waiting.set(name, setTimeout(() => {
      waiting.delete(name);
      const file = join(root, name);
      heard[existsSync(file) ? 'change' : 'unlink'].forEach((fn) => fn(file));
    }, 60));
  });
  watching.on('error', (e) => console.error(`knobs cannot watch the folder: ${e.message}`));

  plugin.configureServer({
    httpServer,
    watcher,
    config: { logger: { error: (m) => console.error(m) } },
    middlewares: { use: (at, fn) => uses.push({ at, fn }) },
    moduleGraph: { getModulesByFile: () => [], invalidateModule() {} },
  });

  return {
    listen: () => new Promise((ok, no) => {
      httpServer.once('error', no);
      httpServer.listen(port, lan ? undefined : 'localhost', ok);
    }),
    httpServer,
    async close() {
      watching.close();
      httpServer.closeAllConnections();
      httpServer.close();
    },
  };
}
