import type { AnswerFile, Edit } from './contract';
import { scan, type Document, type Line } from './scan';

type Prefix = 't' | 'p' | 'd' | 'q' | 'n';

/** All offsets refer to the original string. No edit shifts a later edit's target. */
export class Edits {
  private changes: { start: number; end: number; value: string }[] = [];
  private highest = new Map<string, number>();
  private reserved = new Set<string>();
  private newline: string;

  constructor(private text: string, private doc: Document) {
    this.newline = /\r\n?|\n/.exec(text)?.[0] ?? '\n';
    for (const id of doc.reserved) this.reserved.add(id);
    // Reserve even unusually long IDs, but never turn arbitrary prose into huge counters.
    for (const match of text.matchAll(/(?:(?<!\\)\^|#%5e)([tpdqn])[ \t]*(\d+)\b/gi)) {
      const prefix = match[1]!.toLowerCase(), digits = match[2]!;
      if (digits.length > 9) this.reserved.add(prefix + digits);
      else if (+digits > (this.highest.get(prefix) ?? 0)) this.highest.set(prefix, +digits);
    }
  }

  next<P extends Prefix>(prefix: P): `${P}${number}` {
    let id = (this.highest.get(prefix) ?? 0) + 1;
    while (this.reserved.has(prefix + id)) id++;
    this.highest.set(prefix, id);
    return (prefix + id) as `${P}${number}`;
  }

  change(start: number, end: number, value: string) {
    const local = /^(?:\r\n?|\n)/.exec(this.text.slice(end, end + 2))?.[0] ?? this.newline;
    this.changes.push({ start, end, value: value.replace(/\n/g, local) });
  }

  after(line: Line, value: string) {
    this.change(line.end, line.end, '\n' + value);
  }

  add(section: string, value: string) {
    const last = this.doc.sections.get(section);
    if (last) {
      // Keep new items separate from any preceding paragraph.
      const separate = section === 'Thread' || !/^(?:## |[ \t]*(?:[-*+]|\d+[.)])[ \t]+)/.test(last.text);
      this.after(last, (separate ? '\n' : '') + value);
    } else {
      const pos = this.doc.threadStart!;
      this.change(pos, pos, '## ' + section + '\n' + value + '\n\n');
    }
  }

  remove(line: Line) {
    const before = /(\r\n?|\n)$/.exec(this.text.slice(Math.max(0, line.start - 2), line.start))?.[0];
    this.change(line.start - (before?.length ?? 0), line.end, '');
  }

  done<T>(value: T, record?: AnswerFile): Edit<T> {
    let result = '', pos = 0;
    this.changes.sort((a, b) => a.start - b.start);
    for (const change of this.changes) {
      if (change.start < pos) return { ok: false, why: 'These changes overlap. Check the note first.' };
      result += this.text.slice(pos, change.start) + change.value;
      pos = change.end;
    }
    const text = result + this.text.slice(pos);
    // Refuse a broken edit before saving even its answer file.
    const check = scan(text);
    if (!check.ours || check.problem) return { ok: false, why: 'This change would make the chat unreadable. Nothing was saved.' };
    return { ok: true, before: this.text, text, value, ...(record ? { record } : {}) };
  }
}
