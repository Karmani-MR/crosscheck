import { check, fold, MAX_NOTE } from './guard';

function bounded(text: string) {
  check(typeof text === 'string' && Buffer.byteLength(text) <= MAX_NOTE &&
    Buffer.from(text).toString() === text && !/[\0\u2028\u2029\u0085]|\r(?!\n)/.test(text),
    'Expected a small UTF-8 note with ordinary line breaks.');
}

const lines = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
const keyPattern = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.-]*$/u;
function property(key: string) {
  check(keyPattern.test(key) && fold(key.trim()) !== 'crosscheck', 'Crosscheck pages and ambiguous properties are protected.');
  return fold(key.trim());
}

// Parse only ordinary, unambiguous property blocks. Preserve the original
// spelling, order and line endings, including multiline list values.
export function note(text: string) {
  bounded(text);
  const bom = text.startsWith('\ufeff') ? '\ufeff' : '';
  const content = text.slice(bom.length);
  const fields = new Map<string, string>();
  if (!/^---(?:\s|$)/.test(content)) return { bom, start: '', fields, end: '', body: content };
  const rows = lines(content);
  const start = rows.shift()!;
  check(/^---[ \t]*\r?\n$/.test(start), 'Unrecognized properties.');
  let current = '';
  for (const [i, row] of rows.entries()) {
    if (/^---[ \t]*(?:\r?\n)?$/.test(row)) {
      return { bom, start, fields, end: row, body: rows.slice(i + 1).join('') };
    }
    if (/^(?:[ \t]|- |#|\r?\n)/.test(row)) {
      check(current && !/^\s*(?:crosscheck\s*:|<<:)/i.test(row), 'Unrecognized property continuation.');
      fields.set(current, fields.get(current)! + row);
      continue;
    }
    const key = /^([^:\r\n]+):(?:[ \t]|\r?\n|$)/.exec(row)?.[1];
    check(key, 'Use ordinary note properties without aliases or quoted keys.');
    current = property(key);
    check(!fields.has(current), 'Duplicate property.');
    fields.set(current, row);
  }
  throw new Error('The properties are not closed.');
}

function ordinary(field: string) {
  const name = fold(field.slice(0, field.indexOf(':')).trim());
  if (/^(?:cssclass(?:es)?|publish|permalink|alias(?:es)?|tags?|template|templater|position|banner|share|draft|excalidraw-plugin)$/.test(name)) return false;
  const value = field.slice(field.indexOf(':') + 1);
  return !/::|%%|:\/\/|www\.|[\p{Cf}]/iu.test(value) &&
    /^[\p{L}\p{M}\p{N} \r\n.,;:?!'"()/-]*$/u.test(value) &&
    value.trim().length > 0 && !/^(null|~)$/i.test(value.trim());
}

function prose(line: string) {
  if (!line) return true;
  const words = line.replace(/^(?:#{1,6}|-|\d{1,9}\.) /, '');
  return !words.startsWith(' ') && /[\p{L}\p{N}]/u.test(words) &&
    /^[\p{L}\p{M}\p{N} .,;:!?()'"/+%–—‘’“”…-]+$/u.test(words) &&
    !/::|%%|:\/\/|www\.|^crosscheck\s*:/i.test(words);
}

// Preserve every old line in order, including duplicates. Adding a final
// newline to append prose is harmless; shortening a line is not.
function retains(before: string, after: string) {
  if (before === after || !before) return true;
  if (after.startsWith(before) && (before.endsWith('\n') || /^\r?\n/.test(after.slice(before.length)))) return true;
  const original = lines(before);
  let i = 0;
  for (const line of lines(after)) if (line === original[i]) ++i;
  return i === original.length;
}

export function prepare(before: string | null, action: 'append' | 'replace' | 'create', proposed: string, remove: string[]) {
  bounded(proposed);
  const old = note(before ?? '');
  const next = note(proposed);
  const reasons = new Set<string>();
  const fields = new Map(old.fields);
  check(action !== 'append' || !next.start, 'Use a replacement to change properties.');
  for (const [name, field] of next.fields) {
    const prior = fields.get(name);
    if (prior !== field && (!ordinary(field) || (prior && !ordinary(prior)))) reasons.add('Check plugin-sensitive properties.');
    fields.set(name, field);
  }
  for (const raw of remove) {
    const name = property(raw);
    check(action === 'replace' && !next.fields.has(name) && fields.delete(name), 'Name only existing properties to remove.');
    reasons.add('Remove properties.');
  }
  const nl = before?.includes('\r\n') ? '\r\n' : '\n';
  const body = action === 'append' ? old.body + (old.body && !old.body.endsWith('\n') ? nl : '') + proposed : next.body;
  let header = '';
  if (old.start || next.start) {
    header = (old.start || next.start) + [...fields.values()].join('') + (old.end || next.end);
    if (body && !header.endsWith('\n')) header += nl;
  }
  const text = (old.bom || (before === null ? next.bom : '')) + header + body;
  const result = note(text);
  check(result.body === body && result.fields.size === fields.size, 'The change shifts the property boundary.');
  if (!retains(old.body, body)) reasons.add('Replace or remove existing text.');
  if (body !== old.body && !body.split(/\r?\n/).every(prose)) reasons.add('Check code or markup before allowing this change.');
  if (!text.trim()) reasons.add('Empty the note.');
  return { text, reasons: [...reasons] };
}
