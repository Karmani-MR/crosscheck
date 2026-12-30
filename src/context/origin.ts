import { opening } from './gate';

/** What the properties say about where a note comes from. */
const SOURCE = /^(?:source|url|link|author|created-by|created_by|via|from|quelle)\s*:.*(?:\r?\n[ \t]*- .*)*/gim;
const SAVED = /^(?:source(?:[ _-]url)?|url|link|author|created-by|created_by|via|from|quelle|site|website|clipped[ _-]from)\s*:.*(?:\r?\n[ \t]*- .*)*/gim;
function source(text: string, lines = SOURCE) {
  return ((opening(text) ?? '').match(lines) ?? []).join('\n');
}

/** Whether a source is a web address, whoever is behind it. Also one without https, but not a note such as "Plan.md". */
export const fromWeb = (text: string) => /https?:\/\/|\bwww\.|(?<![\p{L}\d.@/-])(?:[\p{L}\d-]{1,63}\.){1,5}(?!md(?!\p{L}))\p{L}{2,20}(?![\p{L}\d.])/iu.test(source(text, SAVED));

/** Where a note says it comes from. */
export function originOf(text: string): 'website' | 'ai' | 'unknown' {
  const said = source(text);
  if (/\b(?:chatgpt|openai|claude|anthropic|gemini|perplexity|copilot|grok|deepseek|mistral)\b/i.test(said) || /^(?:#+ |\*\*)(?:chatgpt|claude|gemini|perplexity|copilot|grok)\b[^\n]{0,20}:/im.test(text)) return 'ai';
  return /https?:\/\/|\bwww\./i.test(said) ? 'website' : 'unknown';
}
