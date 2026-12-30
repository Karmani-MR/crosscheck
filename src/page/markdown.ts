export const bullet = /^(?:[-*+]|\d+[.)])[ \t]+/;

// Raw replies and hand-written text can contain ordinary Markdown.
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

export function newlines(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

// Retain the meaning of signs such as <, = and $ without writing Markdown.
// Keep addresses out of Markdown links. The view has the original text.
export function noteLine(text: string, goal = false): string {
  let line = text.replace(/\S+/gu, token => {
    const safe = token.replace(/./gu, (ch, i) => {
      if ((ch === '\u200c' || ch === '\u200d') && token.charCodeAt(i - 1) > 127 && token.charCodeAt(i + 1) > 127) return ch;
      if (!/[\p{L}\p{M}\p{N}\p{P}\p{S}]/u.test(ch)) return ' ';
      if (ch.charCodeAt(0) > 127 || /[a-z0-9.,;?()'"\/+-]/i.test(ch)) return ch;
      if ((ch === ':' || ch === '%') && token[i - 1] !== ch) return ch;
      return String.fromCharCode(ch.charCodeAt(0) + 0xfee0);
    });
    return safe.replaceAll('://', '：//').replace(/(www)\./gi, '$1．');
  }).replace(/\s+/g, ' ').trim();
  if (goal) return /[\p{L}\p{N}\p{S}]/u.test(line) ? line : '';
  if (/^[- ]+$/.test(line)) return '…';
  line = line.replace(/^(?:[-+](?: +|$))+/, '').replace(/^(\d+)[.)](?= |$)/, '$1');
  return line || '…';
}

export function noteGoal(goal: string): string {
  return newlines(goal).split('\n').map(line => line.trim() ? noteLine(line, true) : null)
    .filter(line => line !== '').join('\n').trim();
}
