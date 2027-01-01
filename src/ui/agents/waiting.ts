import { Row, button, fill } from '../dom';
import type { Desk } from './desk';
import { icon } from './progress';
import { ChangeCard, labelOf, pathOf, receipt, type Shown } from './review';
import type { RunActions } from './run-actions';

/** A change that waits: what it would do in one line, and Review, which shows every line with Approve and Leave out. */
export class Waiting extends Row<Shown> {
  readonly el = createDiv({ cls: 'crosscheck-pending' });
  private line = this.el.createDiv({ cls: 'crosscheck-agent-line' });
  private info = this.el.createDiv({ cls: 'crosscheck-faint' });
  private card?: ChangeCard;
  private item!: Shown;

  constructor(private desk: Desk, private actions: RunActions) { super(); }

  draw(item: Shown) {
    this.item = item;
    const { run, index } = item;
    this.el.dataset.pending = String(index);
    if (item.space) { receipt(this.el, item, this.actions); return; }
    const change = run.changes[index]!;
    fill(this.line, [run.id, index, pathOf(change), change.kind], () => {
      icon(this.line, 'circle-alert');
      this.line.createSpan({ cls: 'crosscheck-info', text: labelOf(change) + ' ' + pathOf(change) });
      const review = button(this.line, { text: 'Review', action: 'review', run: () => {
        const open = review.getAttribute('aria-expanded') !== 'true';
        review.setAttr('aria-expanded', String(open));
        review.lastElementChild!.setText(open ? 'Close' : 'Review');
        if (!this.card) {
          this.card = this.addChild(new ChangeCard(this.desk, this.actions));
          this.el.append(this.card.el);
        }
        this.card.draw(this.item);
        this.card.el.toggle(open);
        this.desk.hold();
      } });
      review.setAttr('aria-expanded', 'false');
    });
    this.info.setText(run.noApproval);
    this.info.toggle(!!run.noApproval);
    this.card?.draw(item);
  }
}
