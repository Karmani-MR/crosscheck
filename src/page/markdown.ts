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
  return /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
}

export function fenceEnd(line: string, fence: string): boolean {
  const mark = fenceStart(line);
  return !!mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark;
}

function escape(text: string): string {
  return text.replace(/</g, '&lt;')
    .replace(/%{2,}/g, s => '\\%'.repeat(s.length))
    .replace(/!+\[?/g, s => s.endsWith('[') ? '[' : s)
    .replace(/(^|\s)\^([a-zA-Z0-9-]+)(?=\s*$)/, '$1\\^$2')
    .replace(/(`{3,}|~{3,})/g, s => ('\\' + s[0]).repeat(s.length))
    .replace(/`(?=\s*\$?=)/g, '`\\')
    .replace(/^(\s*)(?=#{1,6}(?:\s|$)|\[!|---|===)/, '$1\\');
}

/** Single-line fields can never open a block, even after accepting a proposal. */
export function field(text: string): string {
  return escape(lines(text).join(' ').trim())
    .replace(/^(?=\[.\](?:\s|$)|~~|[-*+]\s|\d+[.)]\s|>)/, '\\');
}

export function inert(text: string): string {
  let fence: string | undefined;
  const output = lines(text).map(line => {
    if (fence) {
      if (fenceEnd(line, fence)) fence = undefined;
      // Templater reads source, even inside a code block.
      return line.replace(/<%/g, '< %');
    }
    fence = fenceStart(line);
    if (!fence) return escape(line);
    const lang = line.trim().slice(fence.length).trim();
    return fence + (!lang || languages.has(lang.toLowerCase()) ? lang : 'text');
  });
  if (fence) output.push(fence);
  return output.join('\n');
}
