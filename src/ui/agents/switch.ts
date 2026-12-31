import type { AgentsView } from '../../app/agents-contract';
import { button, named } from '../dom';
import { modelField } from '../model-menu';
import { Pane, type Desk } from './desk';
import { live } from './progress';

/**
 * Which AI and model this one agent runs on, and the way to change that in the middle of its thread.
 * The thread is Crosscheck's own record, so it stays. A switch sends nothing and runs nothing.
 */
export class AiSwitch extends Pane {
  private toggle: HTMLButtonElement;
  private panel: HTMLElement;
  private said: HTMLElement;
  private chosen = { ai: '', model: '' };
  /** How many runs there were at the switch. What is said about it goes once there is a newer one. */
  private switched?: number;

  constructor(desk: Desk, private id: string) {
    super(desk);
    this.el.addClass('crosscheck-switch');
    this.toggle = button(this.el, { text: 'Switch AI', icon: 'repeat', cls: 'crosscheck-quiet', action: 'switch-ai', run: () => this.panel.isShown() ? this.close() : this.open() });
    this.toggle.setAttr('aria-expanded', 'false');
    this.panel = this.el.createDiv({ cls: 'crosscheck-switch-panel' });
    this.panel.hide();
    this.said = this.el.createDiv({ cls: 'crosscheck-faint', attr: { role: 'status' } });
  }

  private agent() { return this.desk.agents.get().agents.find(a => a.id === this.id); }

  draw(view: AgentsView) {
    const agent = view.agents.find(a => a.id === this.id);
    this.el.toggle(!!agent);
    if (!agent) return false;
    const name = view.ais.find(it => it.id === agent.ai)!.name;
    const label = `${name}, ${agent.model || 'default model'}`;
    this.toggle.lastElementChild!.setText(label);
    this.toggle.setAttr('aria-label', `AI of ${agent.name}: ${label}. Switch`);
    const busy = view.runs.some(r => r.agentId === this.id && live(r));
    this.toggle.disabled = busy;
    this.toggle.title = busy ? 'It is working. Stop it first to switch.' : 'Switch the AI or model of this teammate';
    if (busy) this.close();
    this.tell(view);
    return true;
  }

  focus() { this.toggle.focus(); }

  /** Worded from what holds now, so it does not go on saying that notes are not allowed after they were. */
  private tell(view: AgentsView) {
    const agent = view.agents.find(a => a.id === this.id);
    if (this.switched !== view.runs.filter(r => r.agentId === this.id).length || !agent) this.switched = undefined;
    const name = view.ais.find(it => it.id === agent?.ai)?.name;
    const text = this.switched === undefined ? '' : [`Now on ${name}. Nothing was sent. The next task is checked again for ${name}, and its preview lists any memory that goes to it. An earlier reply that can quote memory stays out unless ${name} gets that memory too.`,
      this.desk.agents.notesOff(this.id), this.desk.agents.memoryNote(this.id)].filter(Boolean).join(' ');
    if (this.said.textContent !== text) this.said.setText(text);
  }

  open() {
    const agent = this.agent(), view = this.desk.agents.get();
    if (!agent || this.toggle.disabled) return;
    this.switched = undefined;
    this.said.setText('');
    this.chosen = { ai: agent.ai, model: agent.model };
    this.panel.empty();
    this.panel.show();
    this.toggle.setAttr('aria-expanded', 'true');
    named(this.panel, 'Switch the AI of ' + agent.name);
    this.panel.setAttr('role', 'group');
    const field = (label: string) => { const el = this.panel.createEl('label', { cls: 'crosscheck-switch-field' }); el.createSpan({ text: label }); return el; };
    const ai = field('AI').createEl('select', { cls: 'dropdown', attr: { 'data-field': 'switch-ai' } });
    for (const { id, name } of view.ais) ai.createEl('option', { value: id, text: name });
    ai.value = agent.ai;
    const models = field('Model'), about = this.panel.createDiv({ cls: 'crosscheck-faint' }), error = this.panel.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
    const actions = this.panel.createDiv({ cls: 'crosscheck-actions' });
    const apply = button(actions, { text: 'Switch', cls: 'mod-cta', action: 'apply-switch', run: () => this.apply(error) });
    button(actions, { text: 'Cancel', cls: 'crosscheck-quiet', action: 'cancel-switch', run: () => { this.close(); this.focus(); } });
    const describe = () => {
      const name = view.ais.find(it => it.id === this.chosen.ai)!.name;
      const waits = view.runs.filter(r => r.agentId === this.id).flatMap(r => r.changes).filter(c => c.state === 'held').length;
      about.setText([
        `The thread and its folders stay. ${name} gets only what it is allowed to. Earlier replies that go along can quote notes or memory. Nothing is sent until you press Run.`,
        waits ? `${waits === 1 ? '1 change still waits' : waits + ' changes still wait'} for you. After a switch ${waits === 1 ? 'it' : 'they'} can only be left out, so decide first.` : '',
        view.handoffs.some(h => h.to === this.id || h.fromAgentId === this.id) ? 'A handoff that waits is dropped.' : '',
      ].filter(Boolean).join(' '));
      apply.disabled = this.chosen.ai === agent.ai && this.chosen.model === agent.model;
      this.desk.hold();
    };
    const draw = () => {
      models.find('select, input')?.remove();
      const id = this.chosen.ai;
      modelField(models, { 'data-field': 'switch-model' }, () => this.chosen.model, model => { this.chosen.model = model; describe(); },
        () => this.desk.models(id), 'The default of ' + view.ais.find(it => it.id === id)!.name);
    };
    ai.addEventListener('change', () => { this.chosen = { ai: ai.value, model: ai.value === agent.ai ? agent.model : '' }; draw(); describe(); });
    draw();
    describe();
    ai.focus();
  }

  private close() {
    this.panel.hide();
    this.panel.empty();
    this.toggle.setAttr('aria-expanded', 'false');
    this.desk.hold();
  }

  private apply(error: HTMLElement) {
    const result = this.desk.agents.switchAi(this.id, this.chosen);
    if (!result.ok) { error.setText(result.message); return; }
    this.close();
    const view = this.desk.agents.get();
    this.switched = view.runs.filter(r => r.agentId === this.id).length;
    this.tell(view);
    this.focus();
    this.desk.hold();
  }
}
