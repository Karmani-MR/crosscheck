// Where memories live, so the note search, chat list and agent file gate can leave them alone.
export const MEMORY_SUBFOLDER = 'Memory';
/** Same spelling rules as the file gate: backslashes are slashes, and each part loses trailing spaces and dots. */
const clean = (p: string) => {
  const out: string[] = [];
  // Hidden and control characters are dropped so a disguised name still counts as the memory folder (over-blocking is safe).
  for (const raw of p.normalize('NFKC').replace(/[\u0000-\u001F\u007F\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]/g, '').replace(/\\/g, '/').split('/')) {
    const s = raw.replace(/[ .]+$/, '');
    if (raw === '..') out.pop(); else if (s && raw !== '.') out.push(s);
  }
  return out.join('/');
};
export const memoryFolder = (chatFolder: string) => `${clean(chatFolder) || 'Crosscheck'}/${MEMORY_SUBFOLDER}`;
export function isMemoryPath(path: string, chatFolder: string) {
  const p = clean(path).toLowerCase(), f = memoryFolder(chatFolder).toLowerCase();
  return p === f || p.startsWith(f + '/');
}
/** Add to the agent file gate's protected paths: agents can't read, create or change memories. */
export const memoryProtectedPaths = (chatFolder: string) => [memoryFolder(chatFolder)];
