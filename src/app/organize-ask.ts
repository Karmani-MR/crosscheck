const ASKS = /\b(?:organi[sz]e|reorgani[sz]e|tidy(?:\s+up)?|clean\s+up|sort(?:\s+out)?)\b[^.?!\n]{0,40}\b(?:notes|vault)\b|\b(?:my|these|the)\s+notes\b[^.?!\n]{0,30}\b(?:organi[sz]ed|tidied|sorted)\b/i;
/** Whether words in the chat ask for the notes to be organized. It only decides whether the button is offered. */
export const asksToOrganize = (text: string) => ASKS.test(text);
