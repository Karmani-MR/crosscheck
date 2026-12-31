import { readText } from './read-text';

/** Long pieces take long to stop. */
const LONGEST = 220;

/** What an answer sounds like: one entry for each paragraph, list item or table row, without marks, code and web addresses. */
export function spokenLines(text: string): string[] {
  const lines: string[] = [];
  let line = '', code = false;
  const end = () => { if (/[\p{L}\p{N}]/u.test(line)) lines.push(...pieces(line)); line = ''; };
  for (const part of readText(text)) {
    if ('from' in part) { if (!code) line += text.slice(part.from, part.to); continue; }
    if ('open' in part) {
      if (part.open === 'code-block') { end(); code = true; lines.push('There is a block of code here.'); }
      else if (['p', 'heading', 'li', 'tr', 'plain'].includes(part.open)) end();
    } else if (part.close === 'code-block') code = false;
    else if (part.close === 'td' || part.close === 'th') line += ', ';
    else if (['p', 'heading', 'li', 'tr', 'plain'].includes(part.close)) end();
  }
  end();
  return lines;
}

function pieces(line: string): string[] {
  const words = line.replace(/https?:\/\/(?:www\.)?([^\s/?#]+)\S*/gi, 'a link to $1').replace(/\s+/g, ' ').replace(/[, ]+$/, '').trim();
  const out: string[] = [];
  for (const sentence of words.match(/[^.!?]+(?:[.!?]+(?=\s|$)|[.!?])*\s*/g) ?? [words]) {
    const last = out.at(-1);
    if (last !== undefined && last.length + sentence.length <= LONGEST) out[out.length - 1] = last + sentence; else out.push(sentence);
  }
  return out.map(it => it.trim()).filter(Boolean);
}
