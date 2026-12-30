import type { Checked, Watched } from '../context/contract';
import type { Preview } from './contract';

/** Built beside the private text, never from the form or from the later reads. */
export function expectedFor(preview: Preview, notes: string[] = [], folders: string[] = [], absent: string[] = []) {
  const expected = new Set([
    ...preview.files.map(f => 'note:' + f.path), ...preview.folders.map(f => 'folder:' + f.path),
    ...notes.map(path => 'note:' + path), ...folders.map(path => 'folder:' + path), ...absent.map(path => 'absent:' + path),
  ]);
  return (checked: Checked[], gone: ReadonlySet<string>): Checked[] | 'nothing' | undefined => {
    const actual = new Set(checked.map(item => 'folder' in item ? 'folder:' + item.folder : 'note:' + item.path));
    for (const path of gone) actual.add('absent:' + path);
    if (actual.size !== expected.size) return;
    for (const key of expected) if (!actual.has(key)) return;
    if (!expected.size) return 'nothing';
    // A verified absence still leaves a name in the message. Its folder must go through the connector.
    if (checked.length) return checked;
  };
}

function listed(items: Checked[]): items is [Checked, ...Checked[]] {
  return Array.isArray(items) && items.length > 0;
}

/** Only expectedFor may say a text has nothing from the vault. Never infer that from an empty list. */
export function lastLook(still: (items: Watched) => string | undefined, items: Checked[] | 'nothing') {
  if (items === 'nothing' || listed(items)) return still(items);
  return 'The list of notes and folders to check is missing.';
}
