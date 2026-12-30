/**
 * What every AI is told about notes, approved word for word. Any change needs a new privacy check.
 * They stand outside the block with the notes, so that a note cannot fake or close them.
 */
export const WITH_NOTES = "This question comes from Crosscheck, a plugin in the user's Obsidian. It added only the notes below, chosen above Send, and gives you no other access to the vault. The goal and earlier parts of this chat may also contain text from notes. If you need another note, name it, and the user can add it above Send in Crosscheck.";
export const WITHOUT_NOTES = "This question comes from Crosscheck, a plugin in the user's Obsidian. No notes were added to this question, and Crosscheck gives you no access to the vault. The goal and earlier parts of this chat may also contain text from notes. The user can add notes above Send in Crosscheck. Say so if the answer needs them. Do not say that notes can never be added, and do not guess about the user from the computer's name, account or time zone.";
