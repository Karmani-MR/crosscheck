import type { Edit, NewTurn, TurnResult } from '../../src/page/contract';
import { engine } from '../../src/page/engine';
import type { ProposalId, RunMark, TurnId } from '../../src/page/model';

// Simulate the store: save the record first, then apply to a current note.
export function memory() {
  const files = new Map<string, string>();
  function save<T>(text: string, edit: Edit<T>) {
    if (!edit.ok) return edit;
    if (edit.record) files.set(edit.record.name, edit.record.body);
    return engine.apply(text, edit, edit.record);
  }
  return {
    ...engine, files,
    create(input: Parameters<typeof engine.create>[0]) {
      const made = engine.create(input);
      if (made.record) files.set(made.record.name, made.record.body);
      return made.text;
    },
    parse: (text: string) => engine.parse(text, files),
    begin: (text: string, turn: NewTurn, run: RunMark) => save(text, engine.begin(text, turn, run, files)),
    finish: (text: string, id: TurnId, turn: NewTurn, result: TurnResult, run?: RunMark) =>
      save(text, engine.finish(text, id, turn, result, run, files)),
    paste: (text: string, chat: { from: string; at: string; chat: string }) => save(text, engine.paste(text, chat, files)),
    settle: (text: string, id: ProposalId, choice: { accept: true; text?: string } | { accept: false }) =>
      save(text, engine.settle(text, id, choice, files)),
    answerChallenge: (text: string, id: ProposalId, choice: 'keep' | 'reopen') =>
      save(text, engine.answerChallenge(text, id, choice, files)),
  };
}
