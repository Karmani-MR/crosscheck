import type { Page } from './model';

/** The title of a chat nobody has named yet, and with a number after it the name of its note. */
export const NEW_CHAT = 'New chat';
const LIMIT = 60;
/** English words that leave a cut title hanging, such as "boats over". */
const LOOSE = /[\s,;:]+(?:a|an|the|my|our|your|his|her|its|their|this|that|these|those|and|or|but|nor|so|yet|if|because|although|though|unless|until|while|when|where|which|who|whether|than|as|about|above|across|after|against|along|among|around|at|before|behind|below|between|beyond|by|despite|during|except|for|from|in|inside|into|like|near|of|off|on|onto|out|outside|over|past|per|since|through|to|toward|towards|under|up|upon|via|with|within|without)[\s,;:]*$/i;

/** Whether a note still has the name it was made with. */
export const autoNamed = (name: string) => /^New chat(?: \d+)?$/.test(name);

/** Nothing was asked, pasted, titled or written here yet. */
export function untouched(page: Page) {
  return page.title === NEW_CHAT && !page.goal && !page.sample && !page.problems?.length &&
    ![page.decisions, page.questions, page.next, page.turns].some(list => list.length);
}

/** A chat without a title of its own goes by the name of its note, which the user may have changed. */
export const titleOf = (page: Page | null | undefined, name: string) => !page?.title || page.title === NEW_CHAT ? name : page.title;

/** A short title from the first words of a question, without asking an AI. Empty when there are no words in it. */
export function titleFrom(question: string): string {
  // A pasted file can be very long, and its beginning is enough.
  const lines = question.slice(0, 2000).split(/\r\n?|\n/), prose: string[] = [], code: string[] = [];
  let fenced = false;
  for (const line of lines) if (/^\s*(?:`{3}|~{3})/.test(line)) fenced = !fenced; else (fenced ? code : prose).push(plain(line));
  const line = [...prose, ...code].find(it => /[\p{L}\p{N}]/u.test(it)) ?? '';
  // A greeting is not a subject, so very short sentences take the next one along.
  let end = 0;
  for (const stop of line.matchAll(/[.?!](?=\s+[^\s\p{Ll}])|[。？！]/gu)) {
    end = stop.index + stop[0].length;
    if (end >= 12) break;
    end = 0;
  }
  const title = shorten(end ? line.slice(0, end) : line).replace(/[\s.,;:。，、；：-]+$/u, '');
  return title.charAt(0).toUpperCase() + title.slice(1);
}

/** The words of one line, without Markdown, addresses and signs that cannot be seen. */
function plain(line: string) {
  return line
    .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/(?:www\.)?([^\s/?#]+)\S*/gi, '$1')
    .replace(/^[\s>]*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)?/, '')
    .replace(/`|\*\*|~~|(?<![\p{L}\p{N}])[*_]+(?=\S)|(?<=\S)[*_]+(?![\p{L}\p{N}])/gu, '')
    .replace(/[\p{Cc}\p{Cs}\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]/gu, ' ')
    .replace(/\s+/g, ' ').trim();
}

/** Never inside a word. Where words are not set apart by spaces, never inside a character. */
function shorten(text: string) {
  if (text.length <= LIMIT) return text;
  const space = text.lastIndexOf(' ', LIMIT);
  if (space > LIMIT / 3) {
    let short = text.slice(0, space);
    for (let less = short.replace(LOOSE, ''); less !== short && less.length > LIMIT / 3; less = short.replace(LOOSE, '')) short = less;
    return short;
  }
  let short = '';
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    if (short.length + segment.length > LIMIT) break;
    short += segment;
  }
  return short;
}
