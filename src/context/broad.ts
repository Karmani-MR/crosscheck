import { opening } from './gate';
import { fromWeb } from './origin';
import { words } from './words';

const START = String.raw`^\s*(?:(?:hey|hi|hello|ok|okay|so|well|hallo|also)[,\s]+)?(?:(?:please|bitte)[,\s]+)?(?:(?:can|could|would) you\s+|(?:kannst|könntest|koenntest) du\s+)?(?:(?:please|bitte)\s+)?`;
const END = String.raw`(?:,?\s+(?:please|so far|now|bitte|bisher|(?:from|based on|using) my notes|in (?:a few|one|two|three|a couple of) (?:words|sentences?)|in (?:ein paar|einem|zwei|drei) (?:worten|sätzen|satz)))?\s*[?.!]*\s*$`;
const ABOUT = '(?:about (?:me|myself))', MICH = '(?:(?:über|ueber) mich|von mir)', KNOW = 'wei(?:ß|ss)t';
const BROAD = [
  // The first ones are those of shared memory.
  String.raw`(?:(?:tell|show|give) me\s+|list\s+)?(?:everything|all|anything|what)(?: that)?(?: do)? you (?:know|remember|have|(?:have|'ve) learned) ${ABOUT}`,
  String.raw`what (?:do|can|did|have) you (?:already |actually |really )?(?:know|remember|say|tell me|learn(?:ed)?) ${ABOUT}`,
  String.raw`what else do you know ${ABOUT}`, 'who am i', String.raw`(?:do you know|tell me) who i am`, String.raw`what am i like`, String.raw`how well do you know me`,
  String.raw`tell me (?:something |a (?:bit|little) |more )?${ABOUT}`, 'describe me', 'how would you describe me', String.raw`summari[sz]e (?:me|what you know ${ABOUT})`,
  String.raw`what (?:do my notes say|is in my notes|can you find in my notes) ${ABOUT}`,
  String.raw`(?:(?:sag|sage|erzähl|erzähle|nenn|nenne|zeig|zeige) mir\s+)?(?:bitte\s+)?alles,? was du ${MICH} ${KNOW}`, String.raw`(?:sag|sage|erzähl|erzähle) mir,? (?:bitte )?was du ${MICH} ${KNOW}`,
  String.raw`was ${KNOW} du (?:alles |eigentlich |schon |noch |denn )?(?:${MICH})(?: alles)?`, 'wer bin ich(?: eigentlich)?', String.raw`(?:${KNOW} du|sag mir),? wer ich bin`,
  String.raw`(?:beschreib|beschreibe) mich`, String.raw`wie würdest du mich beschreiben`, String.raw`(?:erzähl|erzähle) mir (?:etwas |was |mehr )?${MICH}`,
  String.raw`(?:fass|fasse) (?:mich zusammen|zusammen,? was du ${MICH} ${KNOW})`, String.raw`was (?:steht in meinen notizen|sagen meine notizen) ${MICH}`,
].map(one => new RegExp(START + one + END, 'iu'));

/** The one rule for a question about himself that names no subject. If unsure, it says no, and the question is searched for like any other. */
export const isBroadAboutMe = (question: string) => question.length < 200 && BROAD.some(shape => shape.test(question.normalize('NFC').replace(/[’‘]/g, "'").replace(/\s+/g, ' ')));

const set = (list: string) => new Set(list.split(' '));
// As they are compared: without accents.
const OWN = ['about me', 'about myself', 'who i am', 'uber mich', 'ueber mich', 'wer ich bin', 'my profile', 'my resume', 'my cv', 'my bio', 'my biography', 'mein profil', 'mein lebenslauf', 'meine bio', 'meine biografie'];
const CARD = set('profile resume cv bio biography profil lebenslauf biografie'), LOOSE = set('2 new old final draft short long english german deutsch englisch neu alt kurz lang version copy v2 v3 and und the my mein meine me of von about uber');
/** A profile of one of these is not one of a person. */
const THINGS = set('company customer user color colour browser project team product risk client investor network sound print voice performance flavour flavor taste farb nutzer kunden firmen projekt page setup template link linkedin github');
const OTHERS = set('person persons people contact contacts client clients customer customers friend friends family colleague colleagues candidate candidates relative relatives crm kontakt kontakte personen leute menschen kunde kunden freund freunde familie kollege kollegen bewerber');
const PLAIN = set('notes note meeting meetings talk talks letter letters plan plans goals list ideas journal diary work home life notizen plane ziele');

// A tag "me" is on many notes, one that says "about me" only on those that are.
const ME = set('me myself self ich'), ABOUT_HIM = new Set(OWN.slice(0, 6));

/** What the name and the properties of a note say about whose it is. Its text says nothing here, because anyone can have written it. */
export interface Card { names: string[]; kinds: string[]; name: string[]; /** It says that it is about him. */ mine: boolean; /** It names him, which says so only in a profile: a task can have `owner: me` too. */ hints: string[]; person: boolean; /** Who owns or wrote it, or whom it is from or for. */ by: string[]; /** Saved from the web, where "About me" is about whoever wrote it. */ saved: boolean }

const value = (s: string) => s.trim().replace(/^["'](.*)["']$/, '$1').replace(/^\[\[([^\]|]*)(?:\|[^\]]*)?\]\]$/, '$1').trim();
function properties(text: string) {
  const out = new Map<string, string[]>();
  let key = '';
  for (const row of (opening(text) ?? '').split(/\r?\n/).slice(0, 200)) {
    const found = /^["']?([\p{L}][\p{L}\d _-]{0,40})["']?:(?:\s+(.*))?$/u.exec(row), item = /^\s*-\s+(.*)$/.exec(row);
    if (found) { key = words(found[1]!).join(' '); const said = (found[2] ?? '').trim().slice(0, 500); out.set(key, (/^\[(?!\[)/.test(said) ? said.replace(/^\[|\]$/g, '').split(',') : key.startsWith('tag') ? said.split(/[,\s]+/) : [said]).map(value).filter(Boolean)); }
    else if (item && key) out.get(key)!.push(value(item[1]!.slice(0, 200)));
  }
  return out;
}

export function cardOf(path: string, text: string): Card {
  const all = properties(text), of = (...keys: string[]) => keys.flatMap(key => all.get(key) ?? []);
  const plain = (list: string[]) => list.map(one => words(one).join(' ')), kinds = plain(of('type', 'category', 'categories', 'kind', 'class', 'tag', 'tags')), folders = path.split('/').slice(0, -1);
  // A piece cut from a text keeps the whole text in memory, so what stays is copied.
  const copy = (list: string[]) => list.map(one => Buffer.from(one).toString());
  return {
    names: copy([path.split('/').at(-1)!.replace(/\.md$/i, ''), ...of('title', 'alias', 'aliases')].filter(name => name.length < 200).slice(0, 20)), kinds: copy(kinds), name: copy(of('name', 'full name', 'person')), by: copy([...of('owner', 'author', 'authors', 'candidate'), ...of('from', 'for').filter(who => /^[^\d]*\p{L}[^\d]*$/u.test(who))]), saved: fromWeb(text),
    mine: kinds.some(kind => ABOUT_HIM.has(kind)) || plain(of('about', 'self')).some(said => ME.has(said)) || plain(of('self')).includes('true'),
    hints: copy([...of('owner', 'person', 'name', 'full name'), ...kinds.filter(kind => ME.has(kind) || OWN.includes(kind))]),
    person: folders.some(folder => words(folder).some(word => OTHERS.has(word))) || kinds.some(kind => kind.split(' ').some(word => OTHERS.has(word))) || ['relationship', 'relation', 'how we met', 'met', 'contact'].some(key => all.has(key)),
  };
}

export type Whose = { mine: boolean; why?: 'unsure' | 'other-person'; reason: string };
export const OTHER = 'May be about someone else';

/** Whether a note looks like one about him, and whether something in it points to someone else. Nobody guesses his name: without one, that sign is not there. */
export function whose(card: Card, me: readonly string[] = []): Whose | undefined {
  const own = (Array.isArray(me) ? me : []).filter(name => typeof name === 'string').map(name => words(name).join(' ')).filter(name => name.length > 1);
  const is = (name: string) => own.includes(words(name).join(' '));
  let sure = card.mine, card_ = card.kinds.some(kind => CARD.has(kind)), named = false, other = card.person || card.name.some(name => !is(name) && !/^(?:me|myself|self|ich|true)$/i.test(name)), clear = true;
  card.names.forEach((name, i) => {
    const title = words(name).join(' ');
    if (OWN.includes(title)) { sure = true; return; }
    const mine = own.filter(one => ` ${title} `.includes(` ${one} `));
    if (mine.length) named = true;
    let rest = ` ${title} `;
    for (const one of [...OWN, ...mine]) rest = rest.replace(` ${one} `, ' ');
    if (OWN.some(one => ` ${title} `.includes(` ${one} `)) && !rest.trim().split(' ').some(word => word && !LOOSE.has(word) && !/^\d+$/.test(word))) { sure = true; return; }
    // "About me and Anna", "What my CV needs".
    const left = rest.trim().split(' ').filter(word => word && word !== 's' && !LOOSE.has(word) && !/^\d+$/.test(word)), without = left.filter(word => !CARD.has(word));
    const has = left.length > without.length || OWN.some(one => ` ${title} `.includes(` ${one} `));
    // A word in capitals next to a profile or a name, or as another name of the note, is likely a name.
    const capital = without.filter(word => !PLAIN.has(word) && !THINGS.has(word)).filter(word => (name.match(/[\p{L}\p{M}]+/gu) ?? []).some(part => /^\p{Lu}/u.test(part) && words(part).join('') === word));
    const isName = capital.length > 0 && (has || mine.length > 0 || i > 0 || card.kinds.some(kind => CARD.has(kind))) && without.length <= 4;
    if (isName) other = true;
    // "Resume work on the boat" is no resume.
    if (has && !without.some(word => THINGS.has(word)) && (!without.length || isName || mine.length || OWN.some(one => ` ${title} `.includes(` ${one} `)))) card_ = true;
    if (!without.length) return;
    if (mine.length) clear = false;
  });
  if (card_ && card.hints.some(hint => is(hint) || ME.has(words(hint).join(' ')) || OWN.includes(words(hint).join(' ')))) sure = true;
  if (!sure && !card_ && !named) return;
  if (other) return { mine: false, why: 'other-person', reason: OTHER };
  if (sure || (named && (clear || card_))) {
    if (card.saved) return { mine: false, why: 'unsure', reason: 'saved from the web, so it may not be about you' };
    if (card.by.some(who => !is(who) && !ME.has(words(who).join(' ')) && !/^(?:true|false|yes|no)?$/i.test(who))) return { mine: false, why: 'other-person', reason: OTHER };
  }
  if (sure) return { mine: true, reason: 'looks like a note about you' };
  if (named && (clear || card_)) return { mine: true, reason: 'has your name in its title' };
  return { mine: false, why: 'unsure', reason: named ? 'has your name in its title' : 'looks like a profile, but nothing says whose' };
}
