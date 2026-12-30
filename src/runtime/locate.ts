import { accessSync, closeSync, constants, openSync, readSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import type { Provider } from '../providers/types';
import { exec, posix } from './process';

export type Located =
  | { found: true; file: string; from: 'setting' | 'PATH' | 'common folder' | 'login shell' | 'app' }
  | { found: false; reason: 'missing' | 'bad-setting'; message: string };

export interface Host {
  env: NodeJS.ProcessEnv;
  home: string;
  /** PATH as the user's terminal sees it. Apps opened from the Dock do not inherit it. */
  shellPath(): Promise<string>;
}

/** The shell runs the user's startup files, so it is asked once for each variable, and only when that is needed. */
const cached = new Map<string, Promise<string>>();
export function shellValue(name: string): Promise<string> {
  let value = cached.get(name);
  if (!value) cached.set(name, value = readShell(name, process.env, homedir()));
  return value;
}
export const host: Host = {
  env: process.env,
  home: homedir(),
  shellPath: () => shellValue('PATH'),
};
export function forgetShell(name = 'PATH') { cached.delete(name); }

/** One variable as the user's terminal has it. Its value is returned and never put in a message. */
export async function readShell(name: string, env: NodeJS.ProcessEnv, home: string): Promise<string> {
  const shell = env.SHELL;
  if (!posix || !shell || !path.isAbsolute(shell) || !/^[A-Z_][A-Z0-9_]*$/.test(name)) return '';
  // Only the checked name is added to the script. Markers skip anything the user's startup files print.
  // `printenv` gives what programs get, however this shell writes and joins its variables. csh takes -l only on its own.
  const flags = /csh$/.test(shell) ? '-ic' : '-ilc';
  const { stdout } = await exec(shell, [flags, `echo "<<VALUE"; /usr/bin/printenv ${name}; echo "VALUE>>"`], childEnv(env, []), home, 5000);
  return /<<VALUE\r?\n(.*)\r?\nVALUE>>/.exec(stdout)?.[1] ?? '';
}

export function childEnv(env: NodeJS.ProcessEnv, folders: string[]): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(env)) {
    if (!/^(ELECTRON_|CHROME_|NODE_OPTIONS$)/.test(key)) clean[key] = value;
  }
  const current = clean.PATH ?? clean.Path ?? '';
  delete clean.Path;
  clean.PATH = [...new Set([...folders, ...current.split(path.delimiter)].filter(Boolean))].join(path.delimiter);
  clean.NO_COLOR = '1';
  return clean;
}

export function commonFolders(home: string, env: NodeJS.ProcessEnv): string[] {
  const at = (...parts: string[]) => path.join(home, ...parts);
  if (!posix) return [at('.local', 'bin'), path.join(env.LOCALAPPDATA ?? at('AppData', 'Local'), 'Programs')];
  const versions = (root: string, ...tail: string[]) => {
    try { return readdirSync(root).sort().reverse().map(name => path.join(root, name, ...tail)); } catch { return []; }
  };
  return [
    at('.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', at('.npm-global', 'bin'), at('.bun', 'bin'),
    at('.volta', 'bin'), at('.cargo', 'bin'), at('.claude', 'local'), at('Library', 'pnpm'), at('.local', 'share', 'pnpm'),
    at('.asdf', 'shims'), at('.local', 'share', 'mise', 'shims'), at('bin'),
    ...versions(at('.nvm', 'versions', 'node'), 'bin'),
    '/usr/bin', '/bin',
  ];
}

export function runnable(file: string): boolean {
  try {
    if (!statSync(file).isFile()) return false;
    if (posix) accessSync(file, constants.X_OK);
    return true;
  } catch { return false; }
}

const search = (folders: string[], names: string[]) => {
  for (const folder of folders) {
    if (!path.isAbsolute(folder)) continue;
    for (const name of names) {
      const file = path.join(folder, posix ? name : `${name}.exe`);
      if (runnable(file)) return file;
    }
  }
  return undefined;
};
const split = (value = '') => value.split(path.delimiter).filter(Boolean);

export async function locate(provider: Pick<Provider, 'name' | 'binaries' | 'macApp'>, setting = '', on: Host = host): Promise<Located> {
  const chosen = setting.trim().replace(/^~(?=[/\\])/, on.home);
  if (chosen) {
    if (path.isAbsolute(chosen) && runnable(chosen) && (posix || /\.exe$/i.test(chosen))) {
      return { found: true, file: chosen, from: 'setting' };
    }
    // Do not fall back silently: the user asked for this exact program.
    return { found: false, reason: 'bad-setting', message: `The path set for ${provider.name} is not a program that can run: ${chosen}` };
  }
  const steps = [
    ['PATH', () => split(on.env.PATH ?? on.env.Path)],
    ['common folder', () => commonFolders(on.home, on.env)],
    ['login shell', async () => split(await on.shellPath())],
    // Last, so a normal install always wins.
    ['app', () => provider.macApp ? ['/Applications', path.join(on.home, 'Applications')].map(folder => path.join(folder, provider.macApp!)) : []],
  ] as const;
  for (const [from, folders] of steps) {
    const file = search(await folders(), provider.binaries);
    if (file) return { found: true, file, from };
  }
  return { found: false, reason: 'missing', message: `${provider.name} was not found on this computer.` };
}

/** The full path of a program the user named or gave a path to. Looked up once, when it is saved, so what runs later is what was shown. */
export async function findProgram(typed: string, on: Host = host): Promise<string | undefined> {
  const text = typed.trim();
  if (!text) return;
  const named = !/[\\/]/.test(text);
  const found = await locate({ name: text, binaries: [text.replace(/\.exe$/i, '')] }, named ? '' : text, on);
  return found.found ? found.file : undefined;
}

function isScript(file: string): boolean {
  try {
    const from = openSync(file, 'r'), start = Buffer.alloc(2);
    try { readSync(from, start, 0, 2, 0); } finally { closeSync(from); }
    return start.toString('latin1') === '#!';
  } catch { return false; }
}

/** A script such as `#!/usr/bin/env node` starts other programs, so it needs the terminal's PATH as well. */
export async function envFor(file: string, on: Host = host): Promise<NodeJS.ProcessEnv> {
  return childEnv(on.env, [path.dirname(file), ...split(isScript(file) ? await on.shellPath() : ''), ...commonFolders(on.home, on.env)]);
}
