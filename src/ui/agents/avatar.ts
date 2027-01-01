import type { AgentsView } from '../../app/agents-contract';

/** Colours of the theme. Amber stays for what waits for the user, so it is not one of them. */
const COLOURS = 6;

export interface Face { name: string; colour: number }
/** By place in the saved list, so agents next to each other differ. A removed agent has no colour. */
export function faceOf(view: AgentsView, agent: string, name: string): Face {
  const at = view.agents.findIndex(a => a.id === agent);
  return { name: view.agents[at]?.name ?? name, colour: at < 0 ? -1 : at % COLOURS };
}

const initials = (name: string) => {
  const words = name.trim().split(/\s+/);
  const letters = words.length > 1 ? [words[0]!, words.at(-1)!].map(w => Array.from(w)[0]) : Array.from(words[0] ?? '').slice(0, 2);
  return letters.join('').toUpperCase() || '?';
};

/** Decoration only: the name always stands beside it. */
export function avatar(el: HTMLElement, { name, colour }: Face) {
  el.addClass('crosscheck-avatar');
  el.setAttr('aria-hidden', 'true');
  el.dataset.colour = String(colour);
  el.setText(initials(name));
  return el;
}
