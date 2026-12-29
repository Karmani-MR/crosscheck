import type { Edit } from './contract';
import type { Document, Line } from './scan';

type Prefix = 't' | 'p' | 'd' | 'q' | 'n';

/** All offsets refer to the original string. No edit shifts a later edit's target. */
export class Edits {
  private changes: { start: number; end: number; value: string }[] = [];
  private highest = new Map<string, bigint>();
  private newline: string;

  constructor(private text: string, private doc: Document) {
    this.newline = /\r\n?|\n/.exec(text)?.[0] ?? '\n';
    for (const match of text.matchAll(/\^([tpdqn])(\d+)\b/g)) {
      const prefix = match[1]!, number = BigInt(match[2]!);
      if (number > (this.highest.get(prefix) ?? 0n)) this.highest.set(prefix, number);
    }
  }

  next<P extends Prefix>(prefix: P): `${P}${number}` {
    const id = (this.highest.get(prefix) ?? 0n) + 1n;
    this.highest.set(prefix, id);
    return (prefix + id) as `${P}${number}`;
  }

  change(start: number, end: number, value: string) {
    this.changes.push({ start, end, value: value.replace(/\n/g, this.newline) });
  }

  after(line: Line, value: string) {
    this.change(line.end, line.end, '\n' + value);
  }

  status(line: Line, old: string, value: string) {
    const start = line.start + '- **'.length;
    this.change(start, start + old.length, value);
  }

  add(section: string, value: string) {
    const last = this.doc.sections.get(section);
    if (this.doc.problem) {
      const end = this.text.length;
      this.change(end, end, this.text.endsWith(this.newline) ? '\n' + value + '\n' : '\n\n' + value);
    } else if (last) {
      this.after(last, (section === 'Thread' ? '\n' : '') + value);
    } else {
      const pos = this.doc.threadStart!;
      this.change(pos, pos, '## ' + section + '\n' + value + '\n\n');
    }
  }

  remove(line: Line) {
    const before = /(\r\n?|\n)$/.exec(this.text.slice(Math.max(0, line.start - 2), line.start))?.[0];
    this.change(line.start - (before?.length ?? 0), line.end, '');
  }

  done<T>(value: T): Edit<T> {
    let result = '', pos = 0;
    this.changes.sort((a, b) => a.start - b.start);
    for (const change of this.changes) {
      if (change.start < pos) return { ok: false, why: 'These changes overlap. Check the note first.' };
      result += this.text.slice(pos, change.start) + change.value;
      pos = change.end;
    }
    return { ok: true, text: result + this.text.slice(pos), value, how: this.doc.problem ? 'appended' : 'edited' };
  }
}
