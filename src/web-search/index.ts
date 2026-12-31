import { exchange, messages } from './protocol';
import { address, httpsPost, type Transport } from './transport';
import { looksLikeKey } from '../providers/types';

export type { Post, Reply, Transport } from './transport';
export const SEARCH_TOOLS = Object.freeze(['web_search', 'web-search', 'search', 'brave_web_search', 'tavily-search', 'web_search_exa'] as const);
export interface SearchTarget { readonly endpoint: string; readonly tool: string }
export interface SearchPreview extends SearchTarget {
  readonly query: string;
  /** Show verbatim as preformatted text, never Markdown or HTML. */
  readonly text: string;
  readonly requests: ReturnType<typeof messages>;
}

/**
 * One standalone search control, not an agent tool. No settings persistence,
 * vault, conversation, selection, AI context, credentials or result callbacks.
 * Configure only after the user explicitly enables this recipient and tool.
 * A remote tool's name and annotations cannot prove how its operator uses
 * queries. Only configure a trusted, dedicated, unauthenticated search service.
 */
export class WebSearchMcp {
  readonly #transport: Transport;
  #target?: SearchTarget;
  #preview?: SearchPreview;
  #active?: AbortController;

  constructor(options: { transport?: Transport } = {}) {
    this.#transport = options.transport ?? httpsPost;
  }

  get enabled() { return !!this.#target; }

  configure(target?: SearchTarget) {
    this.revoke();
    if (target === undefined) return;
    const { endpoint, tool } = target;
    if (!SEARCH_TOOLS.some(name => name === tool)) throw new Error('Choose a supported web search tool.');
    const url = address(endpoint);
    if (looksLikeKey(url)) throw new Error('Use a search address without credentials.');
    this.#target = Object.freeze({ endpoint: url, tool });
  }

  /** Stop the current attempt and discard any unapproved preview. Already
   * transmitted bytes cannot be recalled. No cancellation POST is made. */
  abort() {
    this.#preview = undefined;
    const active = this.#active;
    this.#active = undefined;
    active?.abort();
  }

  revoke() {
    this.#target = undefined;
    this.abort();
  }

  /** Supply only the dedicated search field. Invalidate with abort() on
   * every edit, dismissal or unload, even if the text is later restored.
   * Preparing a replacement invalidates the old one even on validation error. */
  preview(query: string): SearchPreview {
    this.abort();
    if (!this.#target) throw new Error('Web search is off.');
    if (typeof query !== 'string' || !query || query !== query.trim() || Buffer.byteLength(query) > 1024 ||
        /[\p{Cc}\p{Cf}\p{Cs}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/u.test(query.replaceAll(' ', '')))
      throw new Error('Enter a short, visible, single-line query without leading or trailing spaces.');
    if (looksLikeKey(query)) throw new Error('Remove possible credentials before searching.');
    const { endpoint, tool } = this.#target, requests = messages(tool, query);
    const text = [
      'Send this query to the search service? It will leave this device.',
      'Recipient: ' + endpoint, 'Tool: ' + tool, 'Query: ' + query,
      'HTTPS POST bodies, in order:', ...requests,
    ].join('\n');
    return this.#preview = Object.freeze({ endpoint, tool, query, text, requests });
  }

  /** Call only from the user's approval of this exact visible preview.
   * Bind the button to that object, never a mutable "latest" value. Ignore
   * repeat presses and double-clicks. Show returned strings as untrusted
   * plain text only: no HTML, links, tool calls, writes or AI follow-ups. */
  async search(approved: SearchPreview): Promise<readonly string[]> {
    if (!this.#target || !this.#preview || this.#preview !== approved)
      throw new Error('Review the current search before sending.');
    this.#preview = undefined; // consumed before the first request or await
    const active = this.#active = new AbortController(), { signal } = active;
    const timer = setTimeout(() => active.abort(), 20_000);
    const stopped = new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => reject(new Error('Stopped.')), { once: true });
    });
    try {
      const result = await Promise.race([stopped, exchange(this.#transport, signal, approved.endpoint, approved.tool, approved.requests)]);
      signal.throwIfAborted();
      return result;
    } catch {
      // Neither a network error nor a server-supplied message is safe to display.
      throw new Error(signal.aborted ? 'Search stopped or timed out. The service may already have received the request.'
        : 'Search failed. Check the service, tool and permissions before trying again.');
    } finally {
      clearTimeout(timer);
      if (this.#active === active) this.#active = undefined;
      active.abort();
    }
  }
}
