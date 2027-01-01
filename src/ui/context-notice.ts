import type { Notes } from '../app/notes-contract';

/** A setup result is not proof of current access. Ask again on every redraw,
 * including after restart and when an AI is turned off. */
export function contextNotice(notes: Pick<Notes, 'get' | 'permission' | 'questions'> | undefined, offer: boolean, problem = '') {
  const disclosure = 'Search stays local. When you press Send, the note text Crosscheck picks and any included memories leave this device and go to the selected AI.';
  if (offer) return 'Let Codex and Claude use relevant notes from your whole vault and approved memories? Exclusions apply. ' + disclosure;
  try {
    const state = notes?.get();
    if (notes && state?.ready && !state.problem && state.choice.scope === 'whole' && !notes.questions().length) {
      const names = ['Codex', 'Claude'].filter(name => notes.permission(name.toLowerCase()) === 'on');
      if (names.length) return [`Whole-vault note access is on for ${names.join(' and ')}. Exclusions apply.`, disclosure, problem].filter(Boolean).join(' ');
    }
  } catch { /* Do not claim access when the current permissions cannot be read. */ }
  return problem;
}
