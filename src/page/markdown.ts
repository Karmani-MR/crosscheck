// Normalize incoming text, never the note we're editing.
export function lines(text: string): string[] {
  return text.replace(/[\u0000\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .split(/\r\n|[\u0085\u2028\u2029\r\n]/);
}

const languages = new Set([
  'bash', 'c', 'cpp', 'cs', 'css', 'diff', 'go', 'html', 'java', 'javascript', 'js',
  'json', 'jsx', 'kotlin', 'php', 'py', 'python', 'r', 'ruby', 'rust', 'sh', 'shell',
  'sql', 'swift', 'text', 'toml', 'ts', 'tsx', 'typescript', 'xml', 'yaml', 'yml', 'zsh',
]);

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

function inactive(text: string): string {
  return text
    .replace(/%{2,}/g, s => '\\%'.repeat(s.length))
    .replace(/!+\[?/g, s => s.endsWith('[') ? '[' : s)
    .replace(/(^|\s)\^([a-zA-Z0-9-]+)(?=\s*$)/, '$1\\^$2')
    .replace(/`(?=\s*\$?=)/g, '`\\')
    // A code span may start on a previous line, including in a nested quotation.
    .replace(/^([\s>]*)(?=\$?=)/, '$1\\');
}

function escape(text: string): string {
  return inactive(text).replace(/</g, '&lt;')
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
  for (let i = 0; i < input.length; ++i) {
    const line = input[i]!;
    const fence = fenceStart(line);
    if (!fence) {
      output.push(escape(line));
      continue;
    }
    const info = line.slice(line.indexOf(fence) + fence.length).trim();
    const known = languages.has(info.toLowerCase());
    const lang = !info || known ? info.toLowerCase() : 'text';
    // Unknown info may be the user's actual words. Show it, never execute it.
    const body = info && !known ? [info] : [];
    while (++i < input.length && !fenceEnd(input[i]!, fence)) body.push(input[i]!);
    let width = fence.length;
    for (const value of body) {
      // Emit unindented, matching delimiters longer than every potential closer
      // in the body, even one Obsidian recognizes but CommonMark does not.
      for (const m of value.matchAll(/`{3,}|~{3,}/g)) {
        if (m[0][0] === fence[0]) width = Math.max(width, m[0].length + 1);
      }
    }
    const mark = fence[0]!.repeat(width);
    output.push(mark + lang);
    for (const value of body) {
      // Templater reads source. Also neutralize remote media and Dataview inside
      // programming examples, without changing ordinary comparisons or local strings.
      const code = value.replace(/<%/g, '< %');
      const program = known && lang !== 'text' && width === fence.length;
      const cleaned = program ? code
        .replace(/(?<!!)!+(?=\[\[|\[[^\]\[]*\](?:\[|\(\s*(?:[a-z]+:|\/\/)))/gi, '')
        .replace(/`(?=\s*\$?=)/g, '`\\')
        .replace(/^([\s>]*)(?=\$?=(?!=))/, '$1\\')
        .replace(/<(?=\/?(?:img|script|iframe|object|embed|video|audio|source|link)\b)/gi, '&lt;')
        : inactive(code).replace(/<(?=[a-zA-Z!/?])/g, '&lt;');
      output.push(cleaned);
    }
    output.push(mark);
  }
  return output.join('\n');
}
