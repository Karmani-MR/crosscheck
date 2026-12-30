import { createHash } from 'node:crypto';
import { TFile, TFolder, normalizePath, type Vault } from 'obsidian';
import { MAX_RECORD_BYTES, type AnswerFile, type Records } from '../page/contract';

/** A file is named after its content, so it is never changed once it is written. */
export const isAnswer = (name: string) => /^[0-9a-f]{64}\.json$/.test(name);

const intact = (name: string, body: string) => `${createHash('sha256').update(body).digest('hex')}.json` === name;

/** Reads and writes the answer files. It never overwrites, moves or deletes one. */
export class Answers {
  private seen = new WeakMap<TFile, { mtime: number; size: number; body: string }>();

  constructor(private vault: Vault, private folder: () => string) {}

  /**
   * The files behind a page, by name. They may be anywhere in the vault, so the folder can be moved.
   * A name without a file is left out. One that cannot be read is null. The engine checks the rest.
   * A sync tool can leave a broken copy beside a good one, so every file of that name is tried.
   */
  async load(names: string[], fresh = false): Promise<Records> {
    const found = new Map<string, string | null>();
    let all: TFile[] | undefined;
    await Promise.all([...new Set(names)].filter(isAnswer).map(async name => {
      const near = this.vault.getAbstractFileByPath(this.path(name));
      let body = near instanceof TFile ? await this.read(near, fresh) : undefined;
      if (typeof body !== 'string' || !intact(name, body)) {
        for (const file of (all ??= this.vault.getFiles().filter(f => isAnswer(f.name)))) {
          if (file.name !== name || file === near) continue;
          const other = await this.read(file, fresh);
          if (other !== null && intact(name, other)) { body = other; break; }
          body ??= other;
        }
      }
      if (body !== undefined) found.set(name, body);
    }));
    return found;
  }

  /** Written and read back before any note points to it. */
  async save({ name, body }: AnswerFile): Promise<AnswerFile> {
    const path = this.path(name), folder = path.slice(0, -name.length - 1);
    // One that is too long to be read again is not kept, so nobody may be told that it was.
    if (Buffer.byteLength(body) > MAX_RECORD_BYTES) throw new Error('It is too long to keep.');
    if (folder.split('/').some(part => part.startsWith('.'))) throw new Error('The answers folder cannot be a hidden folder. Change it in the settings.');
    const made = () => !folder || this.vault.getAbstractFileByPath(folder) instanceof TFolder;
    // Two pages can need it at the same moment.
    if (!made()) await this.vault.createFolder(folder).catch(error => { if (!made()) throw error; });
    let file = this.vault.getAbstractFileByPath(path);
    if (!file) file = await this.vault.create(path, body);
    if (!(file instanceof TFile) || await this.vault.read(file) !== body) throw new Error(`"${path}" does not hold what was written.`);
    return { name, body };
  }

  path(name: string) { return normalizePath(`${this.folder()}/${name}`); }

  private async read(file: TFile, fresh: boolean): Promise<string | null> {
    const { mtime, size } = file.stat, before = this.seen.get(file);
    if (size > MAX_RECORD_BYTES) return null;
    if (!fresh && before?.mtime === mtime && before.size === size) return before.body;
    try {
      const body = await this.vault.read(file);
      this.seen.set(file, { mtime, size, body });
      return body;
    } catch { return null; }
  }
}
