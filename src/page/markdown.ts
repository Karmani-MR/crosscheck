// Normalize incoming text, never the note we're editing.
export function lines(text: string): string[] {
  return text.replace(/[\u0000\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .split(/\r\n|[\u0085\u2028\u2029\r\n]/);
}

const languages = new Set([
  'bash', 'c', 'cpp', 'cs', 'css', 'diff', 'go', 'html', 'java', 'javascript', 'js',
  'json', 'jsx', 'kotlin', 'php', 'py', 'python', 'r', 'ruby', 'rust', 'sh', 'shell',
  'sql', 'swift', 'text', 'toml', 'ts', 'tsx', 'typescript', 'xml', 'yaml', 'yml', 'zsh',
  'c++', 'csharp', 'c#', 'dockerfile', 'docker', 'markdown', 'md', 'scala', 'lua', 'perl',
  'dart', 'haskell', 'elixir', 'clojure', 'groovy', 'powershell', 'ps1', 'ini',
  'makefile', 'graphql', 'plaintext', 'txt', 'csv', 'jsonc', 'json5', 'scss', 'vue',
]);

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

function inline(text: string): string {
  // Keep simple single-line spans intact, e.g. `List<T>` and `id` = 1.
  // Treat ambiguous or unpaired backticks as potential openings.
  const parts = text.split('`');
  if (parts.length === 1 || parts.length % 2 === 0 || /\\|``/.test(text)) {
    return text.replace(/</g, '&lt;').replace(/`(?=\s*\$?=)/g, '`\\');
  }
  return parts.map((part, i) => {
    if (i % 2 === 0) return part.replace(/</g, '&lt;').replace(/^(\s*)(?=\$=)/, '$1\\');
    return part.replace(/^(\s*)(?=\$?=)/, '$1\\')
      .replace(/<(?=%|\/?(?:img|script|iframe|object|embed|video|audio|source|link)\b)/gi, '&lt;');
  }).join('`');
}

function escape(text: string): string {
  return inline(text)
    .replace(/%{2,}/g, s => '\\%'.repeat(s.length))
    .replace(/!+\[?/g, s => s.endsWith('[') ? '[' : s)
    .replace(/(^|\s)\^([a-zA-Z0-9-]+)(?=\s*$)/, '$1\\^$2')
    // A code span may start on a previous line, including in a nested quotation.
    .replace(/^([\s>]*)(?=\$?=)/, '$1\\')
    .replace(/(`{3,}|~{3,})/g, s => ('\\' + s[0]).repeat(s.length))
    // Quoted lists can still create callouts, headings, tasks and indexed fields.
    .replace(/(^|[\s>])(?=#{1,6}(?:\s|$)|#[\p{L}_]|\[!)/gu, '$1\\')
    .replace(/(^|[\s>])([-*+]|\d+[.)])([ \t]+)(?=\[.\](?:\s|$))/g, '$1$2$3\\')
    // Dataview also reads the rendered text, after Markdown removes escapes.
    .replace(/([\p{L}\p{N}_])::(?=\s|$)/gu, '$1: :')
    .replace(/^(\s*)(?=\$\$)/, '$1\\')
    .replace(/^(\s*)(?=---|-+[ \t]*$)/, '$1\\');
}

/** Single-line fields can never open a block, even after accepting a proposal. */
export function field(text: string): string {
  return escape(lines(text).join(' ').trim())
    .replace(/^(?=\[.\](?:\s|$)|~~|[-*+]\s|\d+[.)]\s|>)/, '\\');
}

export function inert(text: string): string {
  const input = lines(text), output: string[] = [];
  let indent = 0;
  for (let i = 0; i < input.length; ++i) {
    const line = input[i]!;
    const list = bullet.exec(line)?.[0];
    if (list) indent = columns(list);
    else if (continuation(line, indent) === undefined) indent = 0;
    const inner = list ? line.slice(list.length) : continuation(line, indent)!;
    const fence = fenceStart(inner);
    if (!fence) {
      output.push(escape(line));
      continue;
    }
    const info = inner.slice(inner.indexOf(fence) + fence.length).trim();
    const known = !info || languages.has(info.toLowerCase());
    const pad = ' '.repeat(indent);
    const extra = inner.indexOf(fence);
    const body: string[] = [];
    let width = fence.length;
    let nested = false;
    while (i + 1 < input.length) {
      const value = continuation(input[i + 1]!, indent);
      if (value === undefined) break;
      ++i;
      if (fenceEnd(value, fence)) break;
      const code = value.slice(Math.min(extra, /^ */.exec(value)![0].length));
      body.push(code);
      if (/^[\s>]*(?:`{3,}|~{3,})/.test(code)) nested = true;
      for (const m of code.matchAll(/`{3,}|~{3,}/g)) {
        if (m[0][0] === fence[0]) width = Math.max(width, m[0].length + 1);
      }
    }
    const mark = fence[0]!.repeat(width);
    // An unrecognized label may include a filename or a whole sentence. Keep
    // it outside the copyable code, never as a plugin's block processor name.
    if (!known) output.push((list ?? pad) + 'Code: ' + field(info));
    output.push((known ? list ?? pad : pad) + mark + (known ? info : 'text'));
    let first = true;
    for (const value of body) {
      // Templater reads the source. Dataview also inspects the entire code
      // element, including its first nonblank character, in both views.
      let code = value.replace(/<%/g, '< %');
      if (first && code.trim()) {
        code = code.replace(/^(\s*)(?=\$?=)/, '$1\\');
        first = false;
      }
      // Nested fence markers can confuse Dataview's own inline scanner even
      // though Obsidian renders just one code block.
      if (nested) code = code.replace(/`(?=\s*\$?=)/g, '`\\').replace(/^([\s>]*)(?=\$?=)/, '$1\\');
      output.push(pad + code);
    }
    output.push(pad + mark);
  }
  return output.join('\n');
}
