// Where memories live, so the note search, chat list and agent file gate can leave them alone.
export const MEMORY_SUBFOLDER = 'Memory';
const clean = (p: string) => p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
export const memoryFolder = (chatFolder: string) => `${clean(chatFolder) || 'Crosscheck'}/${MEMORY_SUBFOLDER}`;
export function isMemoryPath(path: string, chatFolder: string) {
  const p = clean(path).toLowerCase(), f = memoryFolder(chatFolder).toLowerCase();
  return p === f || p.startsWith(f + '/');
}
/** Add to the agent file gate's protected paths: agents can't read, create or change memories. */
export const memoryProtectedPaths = (chatFolder: string) => [memoryFolder(chatFolder)];
