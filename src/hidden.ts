export type HiddenKind = 'direction' | 'control' | 'invisible';
const ORDER: HiddenKind[] = ['direction', 'control', 'invisible'];
/** `index` and `length` are positions in the JavaScript string. */
export interface HiddenCharacter { index: number; length: number; code: string; kind: HiddenKind }

// The scripts in which a joiner, or its opposite, changes how a word looks.
const joining = '\\p{scx=Arab}\\p{scx=Syrc}\\p{scx=Nkoo}\\p{scx=Mong}\\p{scx=Deva}\\p{scx=Beng}\\p{scx=Guru}\\p{scx=Gujr}\\p{scx=Orya}\\p{scx=Taml}\\p{scx=Telu}\\p{scx=Knda}\\p{scx=Mlym}\\p{scx=Sinh}\\p{scx=Khmr}\\p{scx=Mymr}\\p{scx=Tibt}';
// These write no spaces between words, and mark the places where a line may break.
const unspaced = '\\p{scx=Thai}\\p{scx=Laoo}\\p{scx=Khmr}\\p{scx=Mymr}';
const needed = [
  // Emoji: colored and joined ones, keycaps, and the three flags that are spelled with tags.
  '(?<=[0-9#*])\\ufe0f(?=\\u20e3)', '(?<=\\p{Extended_Pictographic})[\\ufe0e\\ufe0f]',
  '(?<=\\p{Extended_Pictographic}(?:\\ufe0f|\\p{Emoji_Modifier})?)\\u200d(?=\\p{Extended_Pictographic})',
  '(?<=\\u{1f3f4})\\u{e0067}\\u{e0062}(?:\\u{e0065}\\u{e006e}\\u{e0067}|\\u{e0073}\\u{e0063}\\u{e0074}|\\u{e0077}\\u{e006c}\\u{e0073})\\u{e007f}',
  // One joiner beside a letter that uses it. More in a row do nothing, so they count.
  `(?<=[${joining}])[\\u200c\\u200d](?![\\u200c\\u200d])`, `(?<![\\u200c\\u200d])[\\u200c\\u200d](?=[${joining}])`,
  `(?<=[${unspaced}])\\u200b(?=[${unspaced}])`,
  // The form of a letter or a Chinese character, as in some names.
  '(?<=\\p{scx=Mong})[\\u180b-\\u180f]', '(?<=\\p{scx=Hani})[\\ufe00-\\ufe02\\u{e0100}-\\u{e01ef}]',
  '\\r?\\n', '\\t',
];
// Unusual spaces are left out: they show as a space, and pasted text is full of them.
const pattern = new RegExp(`${needed.join('|')}|([\\p{Cc}\\p{Zl}\\p{Zp}\\p{Default_Ignorable_Code_Point}\\ufff9-\\ufffb\\u2800])`, 'gu');

/**
 * Characters that do not show, or that turn the text around, so that a text can say more than the user sees.
 * Emoji and scripts that need such characters do not count. The file gate is stricter: see `invisible` in agent-files/markdown.ts.
 */
export function hiddenCharacters(text: string): HiddenCharacter[] {
  const found: HiddenCharacter[] = [];
  for (const { 1: character, index } of text.matchAll(pattern)) {
    if (character === undefined) continue;
    found.push({
      index, length: character.length, code: `U+${character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`,
      kind: /\p{Bidi_Control}/u.test(character) ? 'direction' : /[\p{Cc}\p{Zl}\p{Zp}]/u.test(character) ? 'control' : 'invisible',
    });
  }
  return found;
}

/** For reading only, never for sending: a name in place of each of them. */
export function markedText(text: string): string {
  let marked = '', from = 0;
  for (const { index, length, code } of hiddenCharacters(text)) { marked += `${text.slice(from, index)}[${code}]`; from = index + length; }
  return marked + text.slice(from);
}

/** How many of each kind, for texts that each stand in a place of their own. */
export function countHidden<Place extends object>(texts: readonly (readonly [Place, string])[]): (Place & { kind: HiddenKind; count: number })[] {
  return texts.flatMap(([place, text]) => {
    const kinds = hiddenCharacters(text).map(it => it.kind);
    return ORDER.filter(kind => kinds.includes(kind)).map(kind => ({ ...place, kind, count: kinds.filter(it => it === kind).length }));
  });
}
