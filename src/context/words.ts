import { fold } from '../agent-files/guard';

const STOP = new Set(`a about above access after again all also although always am an and any anything are as ask at be because been before being below best between both but by
can cannot could did do does doing done down each either else enough even ever every everything explain few find first for from further get give go going good got had has have having he help helped helpful helps
her here hers him his how i if in instead into is it its itself just keep kind know last let like long look made make many may maybe me mean might more most much must my myself need never no nor not nothing now
of off often ok okay on once one only or other our out over own please possible put rather really right said same say see shall she short shorter should show since so some someone something still such
take tell than thank thanks that the their them then there these they thing things think this those through to too under until up upon us use used using very want was way we well were what when where whether
which while who whom whose why will with without won work works would write yes yet you your yours answer question
aber alle alles als am an auch auf aus bei bin bis bitte brauche brauchen da damit dann das dass dein dem den der des die dies diese dieser dieses dir doch du durch ein eine einem einen einer eines er es
etwas euch fuer für ganz gibt habe haben hat hatte ich ihr im immer in ist ja kann kannst kein keine können könnte machen man mein meine mich mir mit muss nach nicht noch nun nur ob oder ohne schon sehr sein
seine sich sie sind so soll sollte sollen über ueber um und uns unser unsere vom von vor wann war waren warum was weil wenn wer werden wie wieder will wir wird wo wurde zu zum zur obsidian vault note notes notiz`
  .split(/\s+/).map(word => plain(fold(word))));

/** Accents do not count, so that "Muller" finds "Müller". Marks of other scripts are part of their words and stay. */
function plain(s: string) { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC'); }

// These are written without spaces between words.
const RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
let segmenter: Intl.Segmenter | undefined;

/** The words of a text in the form they are compared in, stop words included. */
export function words(text: string): string[] {
  const out: string[] = [];
  for (const word of plain(fold(text.replaceAll('[hidden]', ' '))).match(/[\p{L}\p{N}\p{M}]+/gu) ?? []) {
    if (!RUN.test(word)) { if (word.length <= 60) out.push(word); continue; }
    segmenter ??= new Intl.Segmenter(undefined, { granularity: 'word' });
    for (const part of segmenter.segment(word)) if (part.isWordLike) out.push(part.segment);
  }
  return out;
}

// Short words in hiragana are nearly always grammar.
export const stopped = (word: string) => STOP.has(word) || (word.length === 1 && !RUN.test(word)) || /^\p{Script=Hiragana}{1,3}$/u.test(word);

/** Only an English plural is taken off. Other forms of a word, such as "paid" for "pay", are not found. */
export function stem(word: string) {
  if (!/^[a-z]{4,}$/.test(word)) return word;
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
  return word.endsWith('s') && !/(?:ss|us|is)$/.test(word) ? word.slice(0, -1) : word;
}

// A question with one of these is about its number, so the number counts as it always did.
const SUMS = /[+*×÷=%^√<>]|(?<![\p{L}\p{N}])(?:add|average|calculate|compare|difference|divided?|equals?|mean|median|minus|mode|multipl(?:y|ied)|percent|percentage|plus|product|range|ratio|root|squared?|subtract|sum|times|total|versus|vs)(?![\p{L}\p{N}])/iu;

/**
 * The one number of a question that may be left out of the count when no note holds it, such as the "(10)" of a tenth try.
 * A question with two or more numbers, or with a sum in it, has none: it is counted exactly as it stands.
 */
export function loneNumber(question: string) {
  const numbers = words(question).filter(word => /^\p{N}+$/u.test(word));
  return numbers.length === 1 && !SUMS.test(question) ? numbers[0] : undefined;
}

/** What a question asks for: each term with the word he used for it. */
export function asked(question: string) {
  const out = new Map<string, string>();
  for (const word of question.match(/[\p{L}\p{N}\p{M}]+/gu) ?? []) for (const part of words(word)) {
    if (!stopped(part) && !out.has(stem(part))) out.set(stem(part), RUN.test(word) ? part : word);
  }
  return out;
}
