// Writes changed values into the source files. Each file is read and parsed again first,
// because other sessions may have edited it since the page loaded.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { format, same, scan } from './scan.mjs';

/** The entry in the file as it is now. A numbered value inside a function may have moved, so its line has to match too. */
const locate = (now, want) => {
  const e = now.entries.find((n) => n.id === want.id);
  if (want.mode === 'path') return e ?? null;
  if (e && e.snippet === want.snippet) return e;
  const twins = now.entries.filter((n) => n.mode === want.mode && n.root === want.root && n.snippet === want.snippet && same(n.kind, n.value, want.from));
  return twins.length === 1 ? twins[0] : null;
};

/**
 * `changes`: [{ id, file, mode, root, kind, snippet, from, to }]. Writes only values the file still holds as `from`.
 * Returns { saved: [{ id, file, line, from, to }], refused: [{ id, why, now }] }.
 */
export function save(root, changes) {
  const saved = [];
  const refused = [];
  for (const [file, list] of Map.groupBy(changes, (c) => c.file)) {
    const path = join(root, file);
    let code;
    try {
      code = readFileSync(path, 'utf8');
    } catch {
      list.forEach((c) => refused.push({ id: c.id, why: 'The file is gone' }));
      continue;
    }
    const now = scan(code, file);
    const edits = [];
    for (const c of list) {
      const e = locate(now, c);
      if (!e) refused.push({ id: c.id, why: 'This value moved or was removed in the source' });
      else if (!same(e.kind, e.value, c.from)) refused.push({ id: c.id, why: 'The source changed since', now: e.value });
      else edits.push({ e, c, text: format(e, c.to) });
    }
    if (!edits.length) continue;

    let out = code;
    for (const { e, text } of [...edits].sort((a, b) => b.e.start - a.e.start)) out = out.slice(0, e.start) + text + out.slice(e.end);

    const after = scan(out, file);
    const ok = after.broken === now.broken && after.entries.length === now.entries.length
      && edits.every(({ e, c }) => same(e.kind, after.entries.find((n) => n.id === e.id)?.value, c.to));
    if (!ok) {
      edits.forEach(({ c }) => refused.push({ id: c.id, why: 'Writing it would break the file' }));
      continue;
    }
    writeFileSync(path, out);
    for (const { e, c, text } of edits) saved.push({ id: e.id, file, line: e.line, mode: e.mode, root: e.root, kind: e.kind, from: c.from, to: c.to, was: e.raw, now: text });
  }
  return { saved, refused };
}
