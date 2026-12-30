import { isDeepStrictEqual } from 'node:util';
import { check, fold, MAX_NOTE } from './guard';
import type { Host, Replacement } from './contract';
import { markedText } from '../hidden';
import { addresses, bodyChanges, invisible, plain } from './markdown';

function bounded(text: string) {
  check(typeof text === 'string' && Buffer.byteLength(text) <= MAX_NOTE &&
    Buffer.from(text).toString() === text && !/[\0\u2028\u2029\u0085]|\r(?!\n)/.test(text),
    'Expected a small UTF-8 note with ordinary line breaks.');
}

const lines = (s: string) => s.match(/[^\n]*\n|[^\n]+$/g) ?? [];
function property(key: string) {
  check(key.trim() && !invisible(key) && !/^['"!#%&*{}>|@]|^[[\]]|^[-?] |:| #/.test(key) &&
    fold(key.trim()) !== 'crosscheck', 'Protected or ambiguous property: ' + key.slice(0, 100));
  return fold(key.trim());
}

// Parse only ordinary, unambiguous property blocks. Preserve the original
// spelling, order and line endings, including multiline list values.
export function note(text: string, parseYaml?: Host['parseYaml']) {
  bounded(text);
  const bom = text.startsWith('\ufeff') ? '\ufeff' : '';
  const content = text.slice(bom.length);
  const fields = new Map<string, string>();
  if (!/^---[ \t]*(?:\r?\n|$)/.test(content)) return { bom, start: '', prefix: '', fields, end: '', body: content };
  const rows = lines(content);
  const start = rows.shift()!;
  check(/^---[ \t]*\r?\n$/.test(start), 'Unrecognized properties.');
  let current = '', prefix = '';
  for (const [i, row] of rows.entries()) {
    if (/^---[ \t]*(?:\r?\n)?$/.test(row)) {
      return { bom, start, prefix, fields, end: row, body: rows.slice(i + 1).join('') };
    }
    if (!current && /^ *(?:#.*)?\r?\n$/.test(row)) { prefix += row; continue; }
    check(!/^\s*(?:\.\.\.|---)(?:\s|$)|\t|(?:^|:\s+|-\s+)[&*!][^\s]+/.test(row),
      'Use plain properties without document markers, tabs, tags or aliases: ' + row.split(':')[0]!.slice(0, 100));
    if (/^(?:[ \t]|- |#|\r?\n)/.test(row)) {
      check(current && !/^\s*(?:crosscheck\s*:|<<:)/i.test(row), 'Unrecognized property continuation: ' + current);
      fields.set(current, fields.get(current)! + row);
      continue;
    }
    const key = /^([^:\r\n]+):(?:[ \t]|\r?\n|$)/.exec(row)?.[1];
    check(key, 'Unrecognized property: ' + row.split(':')[0]!.slice(0, 100));
    let spelling = key;
    // YAML can map a quoted or numeric spelling to a different string.
    if (parseYaml && /^(?:["'+.\d-]|null\b|~)/i.test(key)) {
      let decoded;
      try { decoded = parseYaml(key + ': 1'); } catch { /* refuse below */ }
      check(decoded && typeof decoded === 'object' && Object.keys(decoded).length === 1, 'Ambiguous property: ' + key);
      spelling = Object.keys(decoded)[0]!;
      // Obsidian reads the bare YAML key null as an empty string.
      if (spelling === '' && /^null$/i.test(key)) spelling = 'null';
    }
    current = property(spelling);
    check(!fields.has(current), 'Duplicate property: ' + current);
    fields.set(current, row);
  }
  throw new Error('The properties are not closed.');
}

const invalid = 'Invalid properties. This note was not changed.';

// Use the same YAML reader as the editor, both before and after merging.
export function values(parsed: ReturnType<typeof note>, parseYaml?: Host['parseYaml']) {
  const result = new Map<string, unknown>();
  if (!parsed.fields.size) return result;
  check(parseYaml, invalid);
  let data: unknown;
  try { data = parseYaml([...parsed.fields.values()].join('')); }
  catch {
    for (const [name, field] of parsed.fields) {
      try { parseYaml(field); }
      catch { throw new Error(invalid + ' Check: ' + name); }
    }
    throw new Error(invalid + ' Check: ' + [...parsed.fields.keys()].join(', ').slice(0, 180));
  }
  check(data && typeof data === 'object' && !Array.isArray(data), invalid);
  for (const [key, value] of Object.entries(data)) {
    const name = key === '' && parsed.fields.has('null') ? 'null' : property(key);
    check(parsed.fields.has(name) && !result.has(name), invalid);
    result.set(name, value);
  }
  check(result.size === parsed.fields.size, invalid);
  return result;
}

const common = /^(?:tags?|aliases|alias|owner|people|author|status|priority|dates?|due|created|updated|type|summary|course|source|related|title|description|project|category|categories|start|end|cost|price)$/;
const sensitive = /publish|shar|permalink|plugin|template|cssclass|banner|draft|private|public|visibility|obsidian|kanban|excalidraw|dataview|experimental|sync|export|redirect|position|script|command|garden|deploy|upload|webhook|automation|^dg/;
export function canRemember(name: string) {
  return /^[a-z][a-z0-9 _.-]*$/.test(name) && name === fold(name.trim()) && name !== 'crosscheck' &&
    !common.test(name) && !sensitive.test(name.replace(/[ _.-]/g, ''));
}

function losesValue(name: string, before: unknown, after: unknown) {
  if (after == null || (typeof after === 'string' && !after.trim()) || (Array.isArray(after) && !after.length)) return true;
  if (before == null || before === '') return false;
  if ((name === 'tags' || name === 'aliases') && typeof before === 'string' && Array.isArray(after)) return !after.includes(before);
  if (typeof before !== typeof after || Array.isArray(before) !== Array.isArray(after)) return true;
  if (!Array.isArray(before)) {
    if (isDeepStrictEqual(before, after)) return false;
    if (typeof before !== 'string') return typeof before === 'object';
    // A single owner or status can be reassigned. Do not silently discard
    // a series, a description, or several words of free text.
    return /[,;|&/\n]|\s/.test(before) || /^(?:tags?|aliases|alias|summary|description|title|related)$/.test(name);
  }
  if (!Array.isArray(after)) return true;
  const remaining = new Map<unknown, number>();
  for (const key of after) remaining.set(key, (remaining.get(key) ?? 0) + 1);
  for (const item of before) {
    const count = remaining.get(item);
    if (!count) return true;
    remaining.set(item, count - 1);
  }
  return false;
}

const publicValue = /\b(?:publish(?:ed|ing)?|public|shared?|sharing|visible|live|listed)\b/i;
function risky(value: string) {
  return !plain(value.replace(/^\[([^\[\]]*)\]$/, '$1')) || publicValue.test(value);
}

export function prepare(before: string | null, action: 'append' | 'replace' | 'create', proposed: string,
  remove: string[], parseYaml?: Host['parseYaml'], allowed: readonly string[] = [], resolve?: (name: string) => boolean) {
  bounded(proposed);
  const old = note(before ?? '', parseYaml);
  const rule = action === 'append' && /^---[ \t]*(?:\r?\n)?$/.test(proposed);
  const next = note(rule ? '' : proposed, parseYaml);
  const reasons = new Set<string>(), allowProperties: string[] = [];
  const replacements: Replacement[] = [];
  const fields = new Map(old.fields);
  check(action !== 'append' || !next.start, 'Use a replacement to change properties.');
  for (const [name, field] of next.fields) fields.set(name, field);
  for (const raw of remove) {
    const name = property(raw);
    check(action === 'replace' && !next.fields.has(name) && fields.delete(name), 'Name only existing properties to remove.');
    reasons.add('Remove property: ' + name);
  }
  const nl = before?.includes('\r\n') ? '\r\n' : '\n';
  let body = action === 'append' ? old.body + (old.body && !old.body.endsWith('\n') ? nl : '') + proposed : next.body;
  if (rule && !/\r?\n\r?\n$/.test(old.body)) body = body.slice(0, -proposed.length) + nl + proposed;
  if (action === 'replace' && body && old.body.endsWith('\n') && !body.endsWith('\n')) {
    body += old.body.endsWith('\r\n') ? '\r\n' : '\n';
  }
  let header = '';
  if (old.start || next.start) {
    if (next.prefix && next.prefix !== old.prefix) reasons.add('Check hidden property comments.');
    header = (old.start || next.start) + (next.prefix || old.prefix) + [...fields.values()].join('') + (old.end || next.end);
    if (body && !header.endsWith('\n')) header += nl;
  }
  const text = (old.bom || (before === null ? next.bom : '')) + header + body;
  const result = note(text, parseYaml);
  check(result.body === body && result.fields.size === fields.size, 'The change shifts the property boundary.');
  if (next.fields.size || remove.length) {
    const prior = values(old, parseYaml), patch = values(next, parseYaml), merged = values(result, parseYaml);
    for (const [name, field] of fields) {
      const value = merged.get(name);
      check(isDeepStrictEqual(value, (patch.has(name) ? patch : prior).get(name)), invalid);
      const previous = old.fields.get(name);
      if (previous === field) continue;
      if (previous) replacements.push({ before: previous, after: field, property: name });
      const scalar = (v: unknown) => v != null && ['string', 'number', 'boolean'].includes(typeof v);
      const list = Array.isArray(value) ? value : [value];
      const raw = field.slice(0, field.indexOf(':')).trim();
      if (!list.every(scalar) || field.split(/\r?\n/).slice(0, -1).some((line, i) =>
          risky(i ? line.trim() : line.slice(line.indexOf(':') + 1).trim())) ||
          /(?:^|\s)#/.test(field) || list.some(v => typeof v === 'string' && risky(v))) {
        reasons.add('Check sensitive or complex property: ' + name);
      } else if (losesValue(name, prior.get(name), value) || (previous && /(?:^|\s)#/.test(previous))) {
        reasons.add('Check removed values or changed type: ' + name);
      } else if (!/^[a-zA-Z][a-zA-Z0-9 _.-]*$/.test(raw)) {
        reasons.add('Check property: ' + raw);
      } else if (!common.test(name)) {
        if (!canRemember(name)) reasons.add('Check plugin-sensitive property: ' + name);
        else if (!allowed.includes(name)) {
          reasons.add('Check unfamiliar property: ' + name);
          allowProperties.push(name);
        }
      }
    }
  }
  bodyChanges(old.body, body, reasons, replacements, resolve);
  // One click on an address can send what is in it, whatever its label says. Only what this very note already holds needs no look.
  const known = addresses(before ?? '');
  for (const address of addresses(text)) if (!known.has(address)) {
    // A mail address has an @ and no scheme or path before it.
    reasons.add((/^[^:]+@[^/:?#@]*$/.test(address) ? 'Check the e-mail address: ' : 'Check the web address: ') + markedText(address));
  }
  if (!text.trim()) reasons.add('Empty the note.');
  return { text, reasons: [...reasons], allowProperties, replacements };
}
