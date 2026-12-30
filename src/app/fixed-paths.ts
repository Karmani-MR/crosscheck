import { Gate } from '../context/gate';

/**
 * What may never be read as a note, whatever the user chooses. The memory stands beside his chats, wherever he keeps those.
 * Two of these come from the settings. One that cannot be read would protect nothing, so it fails with the setting to correct:
 * the gate could only stop everything, and he would find nothing to correct in the list of what he excluded.
 */
export function fixedPaths({ config, chats, answers, more }: { config: string; chats: string; answers: string; more: string[] }) {
  const readable = (path: string) => {
    const gate = new Gate({ whole: true, folders: [], excluded: [], missing: [], chats: false, fixed: [path] });
    // It says so only after it has looked.
    gate.unsure([], []);
    return !gate.unreadable.size;
  };
  const check = (path: string, setting: string) => { if (!readable(path)) throw new Error(`The ${setting} cannot be left out as it is written in the settings. Correct it there.`); return path; };
  // An empty chat folder is the vault itself, so only the memory in it is left out.
  const chat = chats.trim().replace(/^[\\/\s]+|[\\/\s]+$/g, '');
  return [config, check(answers.trim() || 'Crosscheck answers', 'answers folder'), check(chat ? `${chat}/Memory` : 'Memory', 'chat folder'), ...more];
}
