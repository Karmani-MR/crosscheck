export const bullet = /^(?:[-*+]|\d+[.)])[ \t]+/;

// Markdown list indentation is measured in columns, not bytes.
export function columns(prefix: string) {
  let n = 0;
  for (const c of prefix) n += c === '\t' ? 4 - n % 4 : 1;
  return n;
}

export function continuation(line: string, indent: number): string | undefined {
  if (!indent) return line;
  let n = 0, i = 0;
  while (n < indent && (line[i] === ' ' || line[i] === '\t')) {
    n += line[i++] === '\t' ? 4 - n % 4 : 1;
  }
  if (n >= indent) return ' '.repeat(n - indent) + line.slice(i);
  if (i === line.length) return '';
}

export function fenceStart(line: string): string | undefined {
  const m = /^ {0,3}(`{3,}|~{3,})/.exec(line);
  // A backtick in the info string means this is inline code, not a fence.
  if (!m || (m[1]![0] === '`' && line.includes('`', m[0].length))) return;
  return m[1];
}

export function fenceEnd(line: string, fence: string): boolean {
  const mark = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
  return !!mark && mark[0] === fence[0] && mark.length >= fence.length;
}

export const firstLine = 'Stored as plain text by Crosscheck.';
export const language = 'crosscheck-answer';

export function newlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

// Preserve literal marks: an existing run of backslashes gains one more.
export function store(text: string): string {
  text = newlines(text);
  let width = 4;
  for (const m of text.matchAll(/`+/g)) width = Math.max(width, m[0].length + 1);
  const fence = '`'.repeat(width);
  const body = text.replace(/`(\\*)(?=\$?=)/g, '`\\$1')
    .replace(/<(\\*)(?=%)/g, '<\\$1').replace(/:(\\*)(?=:)/g, ':\\$1');
  return [fence + language, firstLine, body, fence].join('\n');
}

export function restore(rows: string[]): string | undefined {
  if (rows[1] !== firstLine) return;
  const text = rows.slice(2, -1).join('\n').replace(/:\\(\\*)(?=:)/g, ':$1')
    .replace(/<\\(\\*)(?=%)/g, '<$1').replace(/`\\(\\*)(?=\$?=)/g, '`$1');
  if (store(text) === rows.join('\n')) return text;
}

// Dataview can read a field across lines and render its value again.
function line(text: string) {
  return text.replace(/[\u0000\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ').trim().replace(/:(?=:)/g, ': ');
}

// Last step: a percent sign is now escaped. Keep it apart from a literal
// less-than sign even if earlier formatting brought them together.
function finishField(text: string) {
  return text.replace(/<(?=\\%)/g, '< ').replace(/</g, '&lt;');
}

export function field(text: string): string {
  return finishField(line(text).replace(/^#{1,6}(?= )|[\\`&>!%#~^$]/g, '\\$&')
    .replace(/^(?=\[.\](?:\s|$)|[-*+]\s|---|-+$|=)/, '\\')
    .replace(/^(\d+)([.)])(?=\s)/, '$1\\$2'));
}

export function externalField(text: string): string {
  return finishField(line(text).replace(/[!-\/:-@[-`{-~]/g, c => c === '<' ? c : '\\' + c));
}

// Undo escapes once, not recursively. Unescaped code was written by hand.
export function plain(text: string): string {
  let fence: string | undefined;
  return text.split('\n').map(row => {
    if (fence) {
      if (fenceEnd(row, fence)) fence = undefined;
      return row;
    }
    fence = fenceStart(row);
    if (fence) return row;
    return row.replace(/\\([!-\/:-@[-`{-~])|&lt;|(?<!`)(`+)(?!`).*?\2(?!`)/g,
      (match, escaped) => escaped ?? (match === '&lt;' ? '<' : match));
  }).join('\n');
}
