import { homedir } from 'node:os';
import { KEY_SHAPE } from '../providers/types';

/** The longest answer that is taken, in characters. Far more than a person would read, and it fits in an answer file. */
export const MAX_ANSWER = 512 * 1024;

/** Short, single-purpose error text: no colour codes, keys, tokens or home folder. */
export function tidy(text: string, home = homedir()): string {
  return text
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
    .replace(new RegExp(KEY_SHAPE.source, 'g'), '[hidden]')
    .replace(/(bearer\s+|(?:api[-_ ]?key|token|secret|password)["']?\s*[=:]\s*["']?)[^\s"',]+/gi, '$1[hidden]')
    .split(home.length > 1 ? home : '\0').join('~')
    .trim().slice(0, 500);
}
