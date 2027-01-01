import { Modal, type App } from 'obsidian';
import { SEARCH_TOOLS, type SearchPreview, type WebSearchMcp } from '../web-search';
import { button } from './dom';
import { inView, READING } from './reading';

/** The service he typed last, until Obsidian closes. Never saved, and never on by itself. */
let last = { endpoint: '', tool: SEARCH_TOOLS[0] as string };

/** A search of its own: only the words typed here are sent, after he has seen exactly what goes. Results are shown as plain text and go nowhere. */
export class WebSearchModal extends Modal {
  private wake = 0;
  private run = 0;
  private look?: () => void;

  constructor(app: App, private search: WebSearchMcp) { super(app); }

  onOpen() {
    this.setTitle('Search the web');
    this.modalEl.addClass('crosscheck-modal', 'crosscheck-web-search');
    const root = this.contentEl;
    this.modalEl.addEventListener('scroll', () => this.look?.());
    root.createDiv({ cls: 'crosscheck-faint', text: 'Off until you turn it on here. Nothing from your chats or notes is added. Only use a search service you trust.' });
    root.createDiv({ cls: 'crosscheck-faint', attr: { 'data-cc': 'web-what' }, text: 'You need an MCP search server: a web service that lets apps search through it. Your search provider gives you its address, which looks like https://search.example.com/mcp (a made-up example).' });
    const field = <K extends 'select' | 'input'>(label: string, tag: K, cc: string, type = 'text') => {
      const box = root.createEl('label', { cls: 'crosscheck-field' });
      box.createSpan({ text: label });
      return box.createEl(tag, { attr: { 'data-cc': cc, ...tag === 'input' && { type }, 'aria-label': label } });
    };
    const endpoint = field('Search service address', 'input', 'web-endpoint');
    endpoint.placeholder = 'https://';
    endpoint.value = last.endpoint;
    const tool = field('Its search tool', 'select', 'web-tool');
    for (const name of SEARCH_TOOLS) tool.createEl('option', { text: name, value: name });
    tool.value = last.tool;
    const on = field('Turn on web search for this window', 'input', 'web-on', 'checkbox');
    on.parentElement!.addClass('crosscheck-check');
    const query = field('Search for', 'input', 'web-query');
    const show = button(root, { text: 'Show what will be sent', run: () => preview() });
    show.dataset.cc = 'web-show';
    const error = root.createDiv({ cls: 'crosscheck-error', attr: { role: 'alert' } });
    const shown = root.createDiv({ attr: { 'data-cc': 'web-preview' } });
    const results = root.createDiv({ attr: { 'data-cc': 'web-results', role: 'region', 'aria-label': 'Search results' } });

    const drop = () => { this.look = undefined; this.run++; this.search.abort(); window.clearTimeout(this.wake); shown.empty(); error.empty(); results.empty(); };
    const service = () => { drop(); this.search.revoke(); };
    for (const el of [endpoint, tool, on]) el.addEventListener('input', service);
    for (const el of [endpoint, tool, on]) el.addEventListener('change', service);
    query.addEventListener('input', drop);
    query.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); if (!event.repeat) preview(); } });

    const preview = () => {
      drop();
      let view: SearchPreview;
      try {
        if (!on.checked) throw new Error('Web search is off. Turn it on above first.');
        this.search.configure({ endpoint: endpoint.value.trim(), tool: tool.value });
        view = this.search.preview(query.value);
      } catch (problem) { error.setText(problem instanceof Error ? problem.message : 'That search cannot be sent.'); return; }
      last = { endpoint: endpoint.value.trim(), tool: tool.value };
      // The query and who gets it stand whole, never in a box that scrolls, and have to be in view before Send. The rest of the request repeats them.
      const all = shown.createDiv({ attr: { 'data-cc': 'web-text' } }), at = view.text.indexOf('\nHTTPS POST bodies');
      const words = all.createEl('pre', { cls: 'crosscheck-verbatim crosscheck-web-text', text: at < 0 ? view.text : view.text.slice(0, at), attr: { tabindex: '0', 'aria-label': 'What will be sent, and to whom' } });
      if (at >= 0) all.createEl('pre', { cls: 'crosscheck-verbatim', text: view.text.slice(at + 1), attr: { tabindex: '0', 'aria-label': 'The exact requests' } });
      const hint = shown.createDiv({ cls: 'crosscheck-faint', attr: { role: 'status' } });
      let read = false;
      const send = button(shown, { text: 'Send this search', cls: 'crosscheck-main', once: true, run: async () => {
        if (!inView(this.modalEl, [words])) { this.look?.(); return; }
        this.look = undefined;
        hint.empty();
        const run = ++this.run;
        send.disabled = true;
        const waiting = shown.createDiv({ cls: 'crosscheck-faint', text: 'Searching…', attr: { role: 'status' } });
        const stop = button(shown, { text: 'Stop', run: () => { drop(); error.setText('Stopped. The service may already have received the search.'); } });
        stop.dataset.cc = 'web-stop';
        let found: readonly string[] | undefined, why = '';
        try { found = await this.search.search(view); } catch (problem) { why = problem instanceof Error ? problem.message : 'Search failed.'; }
        if (run !== this.run) return;
        waiting.remove();
        stop.remove();
        if (!found) { error.setText(why); return; }
        results.createDiv({ cls: 'crosscheck-faint', text: found.length ? 'What the service answered. It is not checked, and it was not given to any AI.' : 'The service found nothing.' });
        for (const text of found) results.createEl('pre', { cls: 'crosscheck-verbatim', text });
      } });
      send.dataset.cc = 'web-send';
      send.disabled = true;
      this.look = () => {
        const seen = inView(this.modalEl, [words]);
        send.disabled = !read || !seen;
        hint.setText(seen ? '' : 'Scroll until all of the text above is in view, or make the window taller. Then you can send.');
      };
      shown.scrollIntoView({ block: 'nearest' });
      this.wake = window.setTimeout(() => { read = true; this.look?.(); }, READING);
    };
  }

  onClose() { this.look = undefined; this.run++; window.clearTimeout(this.wake); this.search.revoke(); this.contentEl.empty(); }
}
