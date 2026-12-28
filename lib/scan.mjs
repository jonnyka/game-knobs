// Finds every number, colour and on/off value in one source file and works out how to
// change it in the running page. Used by the dev server, the save step and `knobs find`.

import ts from 'typescript';

/** Number lists longer than this are data (paths, curves), so they stay out of the index. */
const LIST_MAX = 12;

const HEX_STRING = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const HEX_NUMBER = /^0x[0-9a-f]{6}$/i;
const ARITHMETIC = new Set([
  ts.SyntaxKind.PlusToken, ts.SyntaxKind.MinusToken, ts.SyntaxKind.AsteriskToken, ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken, ts.SyntaxKind.AsteriskAsteriskToken,
]);

const unwrap = (n) => {
  while (ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isParenthesizedExpression(n) || ts.isNonNullExpression(n)) n = n.expression;
  return n;
};

/** The literal behind a node: `5`, `-0.4`, `0xff8800`, `'#fa0'` or `true`. */
const literal = (n) => {
  if (n.kind === ts.SyntaxKind.TrueKeyword) return { kind: 'bool', value: true };
  if (n.kind === ts.SyntaxKind.FalseKeyword) return { kind: 'bool', value: false };
  if (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) return HEX_STRING.test(n.text) ? { kind: 'color', value: n.text } : null;
  if (ts.isNumericLiteral(n)) {
    const raw = n.getText();
    return { kind: HEX_NUMBER.test(raw) ? 'color' : 'number', value: Number(raw.replaceAll('_', '')) };
  }
  if (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(n.operand)) {
    return { kind: 'number', value: -Number(n.operand.getText().replaceAll('_', '')) };
  }
  return null;
};

const keyOf = (name) => {
  if (!name) return null;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isPrivateIdentifier(name)) return name.text;
  return null;
};

const cleanComment = (s) => s.replace(/^\/\*+|\*+\/$/g, '').replace(/^\s*(?:\/\/+|\*)\s?/gm, '').replace(/\s+/g, ' ').trim();

const SHADER = /\b(uniform|varying|gl_\w+|(float|vec[234]|mat[34])\s+\w+\s*[=;(])/;

/** Everything the rest of knobs needs to know about one file. An HTML file counts as the scripts written inside it. */
export function scan(code, file) {
  if (!isHtml(file)) return scanScript(code, file);
  const ctx = { seen: new Set(), counts: new Map() };
  const all = { file, used: new Set(), entries: [], toLet: [], scalars: [], roots: [], derived: [], broken: 0, blocks: [] };
  for (const { start, end } of inlineScripts(code)) {
    const f = scanScript(code.slice(start, end), file, ctx);
    f.unit = all.blocks.length ? `${file}#${all.blocks.length}` : file; // two modules may use the same names
    const line = code.slice(0, start).split('\n').length - 1;
    for (const e of f.entries) {
      e.start += start;
      e.end += start;
      e.line += line;
      e.unit = f.unit;
    }
    for (const d of f.derived) {
      d.start += start;
      d.end += start;
    }
    f.toLet = f.toLet.map((at) => at + start);
    f.used.forEach((n) => all.used.add(n));
    for (const k of ['entries', 'toLet', 'scalars', 'roots', 'derived']) all[k].push(...f[k]);
    all.broken += f.broken;
    all.blocks.push({ start, end, found: f });
  }
  return all;
}

export const isHtml = (file) => /\.html?$/i.test(file);

const RUNS = /^(module|text\/javascript|application\/javascript)?$/i;

/** Where the code of each inline script starts and ends. */
const inlineScripts = (html) => {
  const out = [];
  for (const m of html.matchAll(/<!--[\s\S]*?-->|(<script\b(?:"[^"]*"|'[^']*'|[^"'>])*>)([\s\S]*?)<\/script\s*>/gi)) {
    if (m[2] === undefined || /\ssrc\s*=/i.test(m[1])) continue;
    const type = /\stype\s*=\s*["']?([^"'\s>]*)/i.exec(m[1])?.[1] ?? '';
    const start = m.index + m[1].length;
    if (RUNS.test(type) && m[2].trim() && !minified(m[2])) out.push({ start, end: start + m[2].length });
  }
  return out;
};

/** Built or minified code has long lines. Embedded images and sounds do not count. */
export const minified = (code) => {
  const c = code.replace(/[\w+/=]{500,}/g, '');
  return c.length > 5000 && c.length / c.split('\n').length > 300;
};

function scanScript(code, file, { seen, counts } = { seen: new Set(), counts: new Map() }) {
  const kind = /x$/.test(file) ? ts.ScriptKind.TSX : /\.([mc]?js|html?)$/i.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS;
  const src = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind);
  const lines = code.split(/\r\n|[\n\r\u2028\u2029]/); // the line breaks TypeScript counts

  const entries = [];
  const taken = new Set();
  const toLet = [];
  const scalars = [];
  const roots = new Set();
  const derived = [];

  const lineOf = (pos) => src.getLineAndCharacterOfPosition(pos).line;

  const leading = (node) => {
    const ranges = ts.getLeadingCommentRanges(code, node.getFullStart()) ?? [];
    const last = ranges.at(-1);
    if (!last) return '';
    const gap = lineOf(node.getStart()) - lineOf(last.end);
    if (gap > 1) return '';
    let from = ranges.length - 1;
    while (from > 0 && ranges[from].kind === ts.SyntaxKind.SingleLineCommentTrivia && lineOf(ranges[from].pos) - lineOf(ranges[from - 1].end) === 1) from--;
    // a comment on the line of the previous code belongs to that code
    const head = code.slice(code.lastIndexOf('\n', ranges[from].pos - 1) + 1, ranges[from].pos);
    if (head.trim() && lineOf(ranges[from].pos) !== lineOf(node.getStart())) from++;
    return from < ranges.length ? cleanComment(code.slice(ranges[from].pos, last.end)) : '';
  };

  const trailing = (end) => {
    const m = /^[^'"`/]*\/\/\s*(.*)$/.exec(lines[lineOf(end)].slice(src.getLineAndCharacterOfPosition(end).character));
    return m ? m[1].trim() : '';
  };

  const add = (node, lit, id, extra) => {
    let unique = id;
    for (let n = 2; seen.has(unique); n++) unique = `${id}'${n}`;
    seen.add(unique);
    taken.add(node);
    const start = node.getStart();
    const line = lineOf(start);
    entries.push({
      id: `${file}#${unique}`, file, line: line + 1, start, end: node.end, raw: code.slice(start, node.end),
      kind: lit.kind, value: lit.value, snippet: lines[line].trim().slice(0, 160), ...extra,
    });
    return entries.at(-1);
  };

  /** Names whose value can be worked out again from other constants. */
  const known = new Set(['Math']);
  for (const st of src.statements) {
    if (ts.isImportDeclaration(st)) {
      const b = st.importClause?.namedBindings;
      if (b && ts.isNamedImports(b)) for (const e of b.elements) if (/^[A-Z]/.test(e.name.text)) known.add(e.name.text);
    }
  }

  const pure = (n) => {
    n = unwrap(n);
    if (ts.isNumericLiteral(n)) return true;
    if (ts.isIdentifier(n)) return known.has(n.text) && n.text !== 'Math';
    if (ts.isPropertyAccessExpression(n)) return ts.isIdentifier(n.expression) && n.expression.text === 'Math' ? true : pure(n.expression);
    if (ts.isElementAccessExpression(n)) return pure(n.expression) && pure(n.argumentExpression);
    if (ts.isPrefixUnaryExpression(n)) return n.operator !== ts.SyntaxKind.PlusPlusToken && n.operator !== ts.SyntaxKind.MinusMinusToken && pure(n.operand);
    if (ts.isBinaryExpression(n)) return ARITHMETIC.has(n.operatorToken.kind) && pure(n.left) && pure(n.right);
    if (ts.isCallExpression(n)) {
      const f = n.expression;
      return ts.isPropertyAccessExpression(f) && ts.isIdentifier(f.expression) && f.expression.text === 'Math' && f.name.text !== 'random' && n.arguments.every(pure);
    }
    return false;
  };

  /** `BASE * 0.5`: the numbers inside become knobs and the whole sum is worked out again on change. */
  const formula = (node, idPath, target, meta) => {
    const parts = [];
    let n = 0;
    const visit = (x) => {
      const lit = ts.isNumericLiteral(x) ? literal(x) : null;
      if (lit) {
        const e = add(x, lit, `${idPath}~${n++}`, { mode: 'formula', name: idPath, ...meta });
        parts.push(e);
      } else ts.forEachChild(x, visit);
    };
    visit(node);
    const names = new Set();
    const refs = (x) => {
      if (ts.isIdentifier(x)) names.add(x.text);
      ts.forEachChild(x, refs);
    };
    refs(node);
    if (meta.mode !== 'once') derived.push({ target, start: node.getStart(), end: node.end, parts, names });
  };

  const numericShare = (els) => els.filter((e) => literal(unwrap(e))).length;

  /** Walks a module-level initialiser. `segs` is the path the page follows to reach the value. */
  const walk = (raw, idPath, segs, meta) => {
    const node = unwrap(raw);
    const lit = literal(node);
    if (lit) return void add(node, lit, idPath, { mode: 'path', name: idPath, segs, ...meta });

    if (ts.isObjectLiteralExpression(node)) {
      for (const p of node.properties) {
        const key = ts.isPropertyAssignment(p) ? keyOf(p.name) : null;
        if (key === null) continue;
        walk(p.initializer, `${idPath}.${key}`, [...segs, key], { ...meta, comment: [leading(p), trailing(p.end)].filter(Boolean).join(' ') });
      }
      return;
    }
    if (ts.isArrayLiteralExpression(node)) {
      if (numericShare(node.elements) > LIST_MAX) return void node.elements.forEach((e) => literal(unwrap(e)) && taken.add(unwrap(e)));
      // after a spread the position in the source is not the position in the page
      let at = meta;
      node.elements.forEach((e, i) => {
        if (ts.isSpreadElement(e)) at = { ...meta, mode: 'once' };
        else walk(e, `${idPath}.${i}`, [...segs, i], at);
      });
      return;
    }
    if (ts.isNewExpression(node) || ts.isCallExpression(node)) {
      const callee = node.expression.getText().split('.').at(-1);
      if (pure(node)) return void formula(node, idPath, segs, meta);
      node.arguments?.forEach((a, i) => walk(a, `${idPath}(${i})`, [...segs, { call: callee, isNew: ts.isNewExpression(node), arg: i }], meta));
      return;
    }
    if (pure(node)) formula(node, idPath, segs, meta);
  };

  for (const st of src.statements) {
    if (!ts.isVariableStatement(st) || st.modifiers?.some((m) => m.kind === ts.SyntaxKind.DeclareKeyword)) continue;
    if (!(st.declarationList.flags & ts.NodeFlags.Const)) continue;
    const about = leading(st);
    let rebind = false;
    for (const d of st.declarationList.declarations) {
      if (!d.initializer || !ts.isIdentifier(d.name)) continue;
      const name = d.name.text;
      const before = entries.length;
      const formulas = derived.length;
      walk(d.initializer, name, [], { root: name, about, comment: trailing(d.end) });
      const init = unwrap(d.initializer);
      const isBox = ts.isObjectLiteralExpression(init) || ts.isArrayLiteralExpression(init);
      if (literal(init) || (!isBox && pure(init)) || isBox) known.add(name);
      if (entries.length === before && derived.length === formulas) continue;
      for (const f of derived.slice(formulas)) f.root = name;
      if (isBox) roots.add(name);
      else {
        roots.add(name);
        scalars.push(name);
        rebind = true;
      }
    }
    if (rebind) toLet.push(st.declarationList.getStart());
  }

  // everything else: numbers inside functions, classes and top-level calls
  const deep = (node, scope, inFn) => {
    if (ts.isTypeNode(node) || ts.isEnumDeclaration(node) || ts.isImportDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isCaseClause(node) && literal(node.expression)) {
      if (ts.isCaseClause(node)) node.statements.forEach((s) => deep(s, scope, inFn));
      return;
    }
    if (taken.has(node)) return;
    const lit = literal(node);
    if (lit && lit.kind !== 'bool') {
      const n = counts.get(scope) ?? 0;
      counts.set(scope, n + 1);
      add(node, lit, `${scope}~${n}`, { mode: inFn ? 'inline' : 'once', name: scope, root: scope, about: '', comment: trailing(node.end) });
      return;
    }
    let inner = scope;
    const named = keyOf(node.name);
    const join = (n) => (scope === '(top)' ? n : `${scope}.${n}`);
    if (named && (ts.isFunctionLike(node) || ts.isClassLike(node) || ts.isPropertyDeclaration(node) || ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node))) inner = join(named);
    else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(node.left)) inner = join(node.left.name.text);
    const fn = inFn || ts.isFunctionLike(node) || (ts.isPropertyDeclaration(node) && !node.modifiers?.some((m) => m.kind === ts.SyntaxKind.StaticKeyword));
    ts.forEachChild(node, (c) => {
      if (c === node.name) return;
      if (ts.isElementAccessExpression(node) && c === node.argumentExpression && literal(c)) return;
      deep(c, inner, fn);
    });
  };
  deep(src, '(top)', false);

  // Names read inside functions, so a constant that only feeds load-time code is not called live.
  // Shader text is compiled once, so a name inside it does not count either.
  const used = new Set();
  const uses = (node, inFn) => {
    if (ts.isTypeNode(node)) return;
    if (ts.isTemplateExpression(node) && SHADER.test(node.getText())) return;
    if (inFn && ts.isIdentifier(node)) used.add(node.text);
    const fn = inFn || ts.isFunctionLike(node) || ts.isPropertyDeclaration(node);
    ts.forEachChild(node, (c) => uses(c, fn));
  };
  uses(src, false);
  const renamed = new Map();
  for (const st of src.statements) {
    const b = ts.isImportDeclaration(st) && st.importClause?.namedBindings;
    if (b && ts.isNamedImports(b)) for (const e of b.elements) if (e.propertyName) renamed.set(e.name.text, e.propertyName.text);
  }
  for (const [as, name] of renamed) if (used.has(as)) used.add(name);

  entries.sort((a, b) => a.start - b.start);
  return { file, used, entries, toLet, scalars, roots: [...roots], derived, broken: src.parseDiagnostics.length };
}

/** Writes `value` the way the author wrote the old one: same base, quotes, case and leading zero. */
export function format(entry, value) {
  const { raw, kind } = entry;
  if (kind === 'bool') return String(Boolean(value));

  if (kind === 'color') {
    const hex = colorHex(value);
    if (/^0x/i.test(raw)) return matchCase(raw.slice(2), hex.slice(0, 6), raw.slice(0, 2));
    const quote = raw[0];
    const old = raw.slice(2, -1);
    let out = old.length === 8 && hex.length === 6 ? hex + old.slice(6) : hex;
    if (old.length === 3 && out.length === 6 && out[0] === out[1] && out[2] === out[3] && out[4] === out[5]) out = out[0] + out[2] + out[4];
    return `${quote}#${matchCase(old, out)}${quote}`;
  }

  const n = tidy(value);
  if (/^-?0x/i.test(raw) && Number.isInteger(n) && n >= 0) return `0x${n.toString(16).padStart(raw.replace(/^-?0x/i, '').length, '0')}`;
  let out = String(n);
  if (raw.includes('_') && Number.isInteger(n)) out = out.replace(/\B(?=(\d{3})+(?!\d))/g, '_');
  if (/^-?\./.test(raw)) out = out.replace(/^(-?)0\./, '$1.');
  if (/^-?\d+\.\d*0$|^-?\d+\.$/.test(raw) && Number.isInteger(n) && !out.includes('e')) out += '.0';
  return n < 0 && entry.mode !== 'path' && !raw.startsWith('-') ? `(${out})` : out;
}

const matchCase = (like, hex, prefix = '') => prefix + (/[A-F]/.test(like) ? hex.toUpperCase() : hex.toLowerCase());

/** Drops float noise such as 0.30000000000000004. */
export const tidy = (n) => Number(Number(n).toPrecision(12));

/** Any stored colour as rrggbb or rrggbbaa. */
export const colorHex = (v) => {
  if (typeof v === 'number') return Math.max(0, Math.min(0xffffff, Math.round(v))).toString(16).padStart(6, '0');
  const h = String(v).replace('#', '').toLowerCase();
  return h.length === 3 ? [...h].map((c) => c + c).join('') : h;
};

export const same = (kind, a, b) => (kind === 'color' ? colorHex(a) === colorHex(b) : kind === 'number' ? tidy(a) === tidy(b) : a === b);
