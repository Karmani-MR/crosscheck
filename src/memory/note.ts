// A memory note: plain Markdown Marc can read in Obsidian. Properties share one prefix.
export const PREFIX = 'crosscheck-memory';
export function renderNote(text: string, sourceLabel: string, approved: string) {
  const q = (s: string) => JSON.stringify(s);
  return `---\n${PREFIX}: true\ncrosscheck-context: false\n${PREFIX}-source: ${q(sourceLabel)}\n${PREFIX}-approved: ${q(approved)}\n---\n${text.trim()}\n`;
}
/** The fact itself, without properties. */
export function noteBody(note: string) {
  const m = /^---\n[\s\S]*?\n---\n?/.exec(note.replace(/\r\n/g, '\n'));
  return (m ? note.replace(/\r\n/g, '\n').slice(m[0].length) : note).trim();
}
/** A file name from an id only, so old wording never stays in a name after a correction. */
export const noteName = (id: string) => `Memory ${id}.md`;
/** For the agent file gate and the note search: any note marked as a memory is refused, wherever it is. */
export function isMemoryNote(text: string) {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(\r?\n|$)/.exec(text.slice(0, 8192));
  return !!m && /^\s*["']?crosscheck-memory["']?\s*:/m.test(m[1]!);
}
