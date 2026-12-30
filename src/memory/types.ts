export type AiId = string;
export type Origin = 'marc' | 'ai' | 'website' | 'unknown';
export interface Source {
  kind: 'typed' | 'chat' | 'note';
  /** Vault path of the chat or note, or empty when Marc typed it. */
  path: string;
  /** For chat answers: the AI that wrote it. Stays even after Marc edits the text. */
  ai?: string;
  /** For chat answers: which turn. */
  turn?: number;
  origin: Origin;
}
export interface MemoryRecord {
  id: string; path: string; hash: string; source: Source; scope: string | null; approved: string;
  /** Vault path and memory folder where Marc last approved it. Elsewhere it needs approval again. */
  confirmedIn?: string;
  /** Paused after its source was deleted or excluded, until Marc decides. */
  paused?: boolean;
  /** Marc chose to keep it after its source was deleted. */
  keptWithoutSource?: boolean;
  /** Keyed hashes of the source lines it came from, so an edit to those words pauses it. */
  /** Keyed HMAC and length of the selected words, and their rough place in the source's plain text (in steps of PLACE_STEP characters), so they are looked for there first. Nothing else is derived from the words. */
  anchor?: { hash: string; length: number; place?: number };
  /** Written first and cleared by the commit: a record with it is never used, also after a restart. */
  pending?: true;
}
export interface ForgottenRecord { sourceHash: string; forgotten: string }
export interface RecordFile { version: 1; vaultPath: string; folder: string; memories: MemoryRecord[]; forgotten: ForgottenRecord[] }
export interface Memory { id: string; path: string; text: string; record: MemoryRecord }
export interface Picked { id: string; path: string; text: string; sourceLabel: string; /** What the AI is told about the source: the kind only, never a note name. */ sentSource: string; approved: string; untrusted: boolean; reason: string }
export interface LeftOut { id: string; path: string; why: 'too-long' | 'personal-details' | 'changed' | 'needs-approval' }
