import type { PageEngine } from './contract';

const todo = (): never => { throw new Error('Not built yet'); };

export const engine: PageEngine = {
  create: todo, parse: todo, begin: todo, finish: todo, paste: todo, settle: todo,
  answerChallenge: todo, stillHolds: todo, readReply: todo, restingOn: todo,
};
