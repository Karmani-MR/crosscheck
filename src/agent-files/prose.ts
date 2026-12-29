import { isDeepStrictEqual } from 'node:util';
import { check, fold, MAX_NOTE } from './guard';
import type { Host } from './contract';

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
  if (!/^---[ \t]*(?:\r?\n|$)/.test(content)) return { bom, start: '', fields, end: '', body: content };
  const rows = lines(content);
  const start = rows.shift()!;
  check(/^---[ \t]*\r?\n$/.test(start), 'Unrecognized properties.');
  let current = '';
  for (const [i, row] of rows.entries()) {
    if (/^---[ \t]*(?:\r?\n)?$/.test(row)) {
      return { bom, start, fields, end: row, body: rows.slice(i + 1).join('') };
    }
    check(!/^\s*(?:\.\.\.|---)(?:\s|$)|\t|(?:^|:\s+|-\s+)[&*!][^\s]+/.test(row),
      'Use plain properties without document markers, tabs, tags or aliases.');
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

const invalid = 'Invalid properties. No changes were made.';

// Use the same YAML reader as the editor, both before and after merging.
export function values(parsed: ReturnType<typeof note>, parseYaml?: Host['parseYaml']) {
  const result = new Map<string, unknown>();
  if (!parsed.fields.size) return result;
  check(parseYaml, invalid);
  let data: unknown;
  try { data = parseYaml([...parsed.fields.values()].join('')); }
  catch { throw new Error(invalid); }
  check(data && typeof data === 'object' && !Array.isArray(data), invalid);
  for (const [key, value] of Object.entries(data)) {
    const name = property(key);
    check(parsed.fields.has(name) && !result.has(name), invalid);
    result.set(name, value);
  }
  check(result.size === parsed.fields.size, invalid);
  return result;
}

const common = /^(?:tags?|aliases|alias|owner|people|author|status|priority|dates?|due|created|updated|type|summary|course|source|related|title|description|project|category|categories|start|end|cost|price)$/;
const sensitive = /publish|shar|permalink|plugin|template|cssclass|banner|draft|private|public|visibility|obsidian|kanban|excalidraw|dataview|experimental|sync|export|redirect|position|script|command|garden|deploy|upload|webhook|automation|^dg/;
export function canRemember(name: string) {
  return keyPattern.test(name) && name === fold(name.trim()) && name !== 'crosscheck' &&
    !common.test(name) && !sensitive.test(name.replace(/[ _.-]/g, ''));
}

function losesValue(before: unknown, after: unknown) {
  if (after == null || (typeof after === 'string' && !after.trim()) || (Array.isArray(after) && !after.length)) return true;
  if (!Array.isArray(before)) return false;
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

const hidden = /[\p{Cf}\p{Cc}\p{Zl}\p{Zp}\u034f\u00a0]/u;
const active = /<%|%>|<\/?(?!https?:\/\/)[a-z][\w:.-]*(?:[\s/>]|$)|<!--|%%|(?:^|\s)\$=|`\s*\$?=|!\[\[\s*(?:https?:|\/\/)|(?:^|\s)crosscheck\s*:/i;
const remoteImage = /!\[(?:[^\[\]]|\[[^\[\]]*\])*\]\s*\(\s*<?(?:[a-z][\w+.-]*:|\/\/)[^\s)>]*/i;
const suspicious = (line: string) => hidden.test(line.replace(/\t|(?<=\p{Extended_Pictographic}\ufe0f?)\u200d(?=\p{Extended_Pictographic})/gu, '')) || active.test(line);

function addedOnly(old: string, line: string) {
  if (line.length <= old.length || !old.trim()) return false;
  if (old.endsWith('\n') && (!line.endsWith('\n') || old.endsWith('\r\n') !== line.endsWith('\r\n'))) return false;
  if (line.includes(old.replace(/\r?\n$/, ''))) return true;
  let start = 0;
  while (start < old.length && line[start] === old[start]) start++;
  return line.endsWith(old.slice(start));
}

// Match original lines in order, including duplicates. An added line inside
// executable markup changes that block even if its opening line is unchanged.
function bodyChanges(before: string, after: string, reasons: Set<string>) {
  if (before === after) return;
  const original = lines(before);
  const references = /!\[/.test(after) && /^\s*\[[^\]\r\n]+\]:\s*<?(?:[a-z][\w+.-]*:|\/\/)/im.test(after);
  // A new ! can turn an old link into an image, even across a line break.
  const embeds = (text: string) => text.match(new RegExp(remoteImage, 'gi')) ?? [];
  if (!isDeepStrictEqual(embeds(before), embeds(after))) reasons.add('Check remote embeds.');
  let i = 0, fence = '', template = false, tag = false, attributes = false;
  for (const line of lines(after)) {
    const old = original[i];
    const kept = line === old || (old && !old.endsWith('\n') && line.replace(/\r?\n$/, '') === old);
    const content = line.replace(/\r?\n$/, '');
    const mark = /^[\s>]*(?:(?:[-*+]|\d+[.)])\s+)?(`{3,}|~{3,})(.*)$/.exec(content);
    if (kept) i++;
    else {
      if (old && addedOnly(old, line)) i++;
      if (fence || template || tag || attributes || mark || suspicious(content) ||
          (references && /!\[|^\s*\[[^\]]+\]:/.test(content))) reasons.add('Check active markup or hidden text.');
    }
    if (mark) {
      const token = mark[1]!;
      if (!fence) fence = token;
      else if (token.startsWith(fence) && !mark[2]!.trim()) fence = '';
    }
    if (content.includes('>')) attributes = false;
    if (/<[a-z][\w:.-]*(?:\s[^<>]*)?$/i.test(content)) attributes = true;
    for (const m of content.matchAll(/<%|%>|<script\b|<\/script\s*>|<style\b|<\/style\s*>/gi)) {
      if (m[0] === '<%' || m[0] === '%>') template = m[0] === '<%';
      else tag = !m[0].startsWith('</');
    }
  }
  if (i !== original.length) reasons.add('Replace or remove existing text.');
}

export function prepare(before: string | null, action: 'append' | 'replace' | 'create', proposed: string,
  remove: string[], parseYaml?: Host['parseYaml'], allowed: readonly string[] = []) {
  bounded(proposed);
  const old = note(before ?? '');
  const next = note(proposed);
  const reasons = new Set<string>(), allowProperties: string[] = [];
  const fields = new Map(old.fields);
  check(action !== 'append' || !next.start, 'Use a replacement to change properties.');
  for (const [name, field] of next.fields) fields.set(name, field);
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
  if (next.fields.size || remove.length) {
    const prior = values(old, parseYaml), patch = values(next, parseYaml), merged = values(result, parseYaml);
    for (const [name, field] of fields) {
      const value = merged.get(name);
      check(isDeepStrictEqual(value, (patch.has(name) ? patch : prior).get(name)), invalid);
      if (old.fields.get(name) === field) continue;
      const plain = (v: unknown) => v == null || ['string', 'number', 'boolean'].includes(typeof v);
      const list = Array.isArray(value) ? value : [value];
      if (!list.every(plain) || field.split(/\r?\n/).some(suspicious) ||
          list.some(v => typeof v === 'string' && (suspicious(v) || remoteImage.test(v)))) {
        reasons.add('Check active or complex properties.');
      } else if (losesValue(prior.get(name), value)) {
        reasons.add('Remove property values.');
      } else if (!common.test(name)) {
        if (!canRemember(name)) reasons.add('Check plugin-sensitive properties.');
        else if (!allowed.includes(name)) {
          reasons.add('Check unfamiliar properties.');
          allowProperties.push(name);
        }
      }
    }
  }
  bodyChanges(old.body, body, reasons);
  if (!text.trim()) reasons.add('Empty the note.');
  return { text, reasons: [...reasons], allowProperties };
}
