import { execFileSync } from 'node:child_process';

const mac = process.platform === 'darwin';
/** What a Mac adds to a note outside Obsidian. Linux allows only names that start with `user.`. */
export const ATTRIBUTES = {
  'a Finder tag': 'com.apple.metadata:_kMDItemUserTags',
  'when it was last opened': 'com.apple.lastuseddate#PS',
};
const run = (file, ...args) => execFileSync(file, args, { encoding: 'utf8', stdio: 'pipe' }).trim();
const python = code => ['python3', '-c', 'import os, sys; f, n = sys.argv[1], "user." + sys.argv[2]; ' + code];
const names = Object.values(ATTRIBUTES);

/** `name` is one of ATTRIBUTES. Its value is made up, 16 bytes long like a real date. */
export function mark(file, name) {
  if (mac) run('/usr/bin/xattr', '-w', name, 'Crosscheck  test', file);
  else run(...python('os.setxattr(f, n, b"Crosscheck  test")'), file, name);
}
/** The attributes that are on the file with the value `mark` gave them. */
export const marks = file => names.filter(name => {
  try { return (mac ? run('/usr/bin/xattr', '-p', name, file) : run(...python('print(os.getxattr(f, n).decode())'), file, name)) === 'Crosscheck  test'; }
  catch { return false; }
});
/** False where the disk or this computer has no such attributes. Never on a Mac, where they must be tested. */
export function canMark(file) {
  if (mac) return true;
  try { run(...python('os.setxattr(f, n, b"x"); os.removexattr(f, n)'), file, 'probe'); return true; } catch { return false; }
}
