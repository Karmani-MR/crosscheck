/**
 * Headings from another note are kept in the page as `\## Text`, because its own headings have a meaning. Here they are headings again. Code is left alone.
 * Only the backslash goes. Taking out anything between two characters could join them into something a plugin runs, such as `<` and `%`.
 */
export const headings = (text: string) => text.replace(/^ {0,3}(`{3,}|~{3,})[^]*?(?:^ {0,3}\1|$(?![^]))|^( {0,3})\\(#{1,6}[ \t].*)$/gm,
  (all, _fence, indent?: string, heading?: string) => heading ? `${indent}${heading}` : all);
