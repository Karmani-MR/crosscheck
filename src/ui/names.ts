import type { PageSummary } from '../app/store';

/** The file of a chat whose title another chat has too, with its folder where even the file names are the same. Otherwise empty. */
export function noteName(page: PageSummary, all: PageSummary[]): string {
  const file = (path: string) => path.slice(path.lastIndexOf('/') + 1), name = file(page.path);
  const twins = all.filter(other => other.path !== page.path && other.title === page.title);
  if (!twins.length) return '';
  return twins.some(other => file(other.path) === name) ? page.path : name;
}
