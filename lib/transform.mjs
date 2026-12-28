// Rewrites one module for the dev page: applies unsaved values, turns `const X = 5` into a
// variable the page can set, and appends one registration call. Lines never move, so stack
// traces still match the source.

import { format } from './scan.mjs';

const str = JSON.stringify;

export function transform(code, found, opts) {
  if (!found.blocks) return rewrite(code, found, opts);
  let out = code;
  for (const { start, end, found: f } of [...found.blocks].reverse()) {
    const text = rewrite(code, f, opts, start, end);
    if (text) out = out.slice(0, start) + text + out.slice(end);
  }
  return out === code ? null : out;
}

function rewrite(code, found, { drafts, wrap }, from = 0, to = code.length) {
  const { file, unit = file, entries, toLet, scalars, roots, derived } = found;
  if (!entries.length) return null;

  const textOf = (e) => (drafts.has(e.id) ? format(e, drafts.get(e.id)) : e.raw);
  const edits = toLet.map((at) => ({ start: at, end: at + 5, text: 'let  ' }));
  const inline = [];
  for (const e of entries) {
    if (e.mode === 'inline' && (wrap.has(e.id) || drafts.has(e.id))) {
      inline.push(e.id);
      edits.push({ start: e.start, end: e.end, text: `(globalThis.__knobs?.x[${str(e.id)}]??${textOf(e)})` });
    } else if (drafts.has(e.id)) edits.push({ start: e.start, end: e.end, text: textOf(e) });
  }

  const calc = derived
    .filter((d) => d.target.every((s) => typeof s !== 'object'))
    .map((d) => {
      let sum = code.slice(d.start, d.end);
      for (const p of [...d.parts].sort((a, b) => b.start - a.start)) {
        sum = `${sum.slice(0, p.start - d.start)}(x[${str(p.id)}]??${textOf(p)})${sum.slice(p.end - d.start)}`;
      }
      const target = d.root + d.target.map((s) => `[${str(s)}]`).join('');
      return `[${str(d.parts.map((p) => p.id))},(x)=>(${sum}\n),(v)=>{${target}=v}]`;
    });

  const reg = [
    `set:{${scalars.map((n) => `${n}:(v)=>{${n}=v}`).join(',')}}`,
    `get:{${roots.map((n) => `${n}:()=>${n}`).join(',')}}`,
    `calc:[${calc.join(',')}]`,
    `inline:${str(inline)}`,
  ].join(',');

  let out = code.slice(from, to);
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start - from) + e.text + out.slice(e.end - from);
  return `${out}\n;globalThis.__knobs?.mod(${str(unit)},{${reg}});`;
}
