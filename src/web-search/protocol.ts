import type { Reply, Transport } from './transport';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const maxBytes = 128 * 1024;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function requireThat(ok: unknown): asserts ok {
  if (!ok) throw new Error('Invalid search response.');
}

/** Generate every outgoing byte of JSON before approval. No server-supplied
 * instructions, tools, defaults or suggestions can change any of the bodies. */
export function messages(tool: string, query: string) {
  const jsonrpc = '2.0';
  return Object.freeze([
    JSON.stringify({ jsonrpc, id: 1, method: 'initialize', params: {
      protocolVersion: versions[0], capabilities: {}, clientInfo: { name: 'crosscheck-web-search', version: '1' },
    } }),
    JSON.stringify({ jsonrpc, method: 'notifications/initialized' }),
    JSON.stringify({ jsonrpc, id: 2, method: 'tools/list', params: {} }),
    JSON.stringify({ jsonrpc, id: 3, method: 'tools/call', params: { name: tool, arguments: { query } } }),
  ] as const);
}

// The JSON parser checks syntax but silently takes the last of two IDs, names,
// errors etc. Reject duplicate keys (including escaped spellings) at every level.
function envelope(text: string, id: number) {
  const value: unknown = JSON.parse(text);
  requireThat(record(value) && value.jsonrpc === '2.0' && value.id === id && record(value.result) &&
    Object.keys(value).length === 3 && !('error' in value) && !('method' in value));
  const keys: Set<string>[] = [];
  for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?|[{}]/g)) {
    if (token[0] === '{') keys.push(new Set());
    else if (token[0] === '}') keys.pop();
    else if (token[1]) {
      const key = JSON.parse(token[0].slice(0, -token[1].length)) as string, seen = keys.at(-1)!;
      requireThat(!seen.has(key));
      seen.add(key);
    }
  }
  return value.result;
}

/** Stateless Streamable HTTP. One message per POST. A server may send a
 * priming event or comments before its JSON-RPC response. Never reconnect,
 * process a server request, follow links or subscribe to a stream. */
async function receive(reply: Reply, signal: AbortSignal, id?: number) {
  const headers = new Map<string, string>();
  for (const [key, val] of Object.entries(reply.headers)) {
    if (val === undefined) continue;
    const name = key.toLowerCase();
    if (!['content-type', 'content-length', 'content-encoding', 'mcp-session-id', 'location'].includes(name)) continue;
    requireThat(typeof val === 'string' && !headers.has(name));
    headers.set(name, val);
  }
  requireThat(reply.status === (id === undefined ? 202 : 200) && !headers.has('mcp-session-id') && !headers.has('location'));
  requireThat(!headers.has('content-encoding') || headers.get('content-encoding') === 'identity');
  const declared = headers.get('content-length');
  if (declared !== undefined) requireThat(/^\d+$/.test(declared) && Number(declared) <= maxBytes);
  const type = headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  const stream = type === 'text/event-stream';
  requireThat(id === undefined || type === 'application/json' || stream);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0, text = '', skipLF = false;
  const data: string[] = [];
  for await (const chunk of reply.body) {
    signal.throwIfAborted();
    bytes += chunk.byteLength;
    requireThat(bytes <= maxBytes && (declared === undefined || bytes <= Number(declared)) && (id !== undefined || !bytes));
    const part = decoder.decode(chunk, { stream: true });
    if (!stream) { text += part; continue; }
    for (const char of part) {
      if (skipLF && char === '\n') { skipLF = false; continue; }
      skipLF = char === '\r';
      if (!skipLF && char !== '\n') { text += char; continue; }
      if (!text) {
        const event = data.join('\n');
        data.length = 0;
        if (event) return envelope(event, id!);
      } else if (text.startsWith('data:')) data.push(text.slice(5).replace(/^ /, ''));
      else requireThat(/^(?:\:|id:|retry:|event: ?message$)/.test(text));
      text = '';
    }
  }
  text += decoder.decode();
  requireThat(declared === undefined || Number(declared) === bytes);
  if (id === undefined) return {};
  requireThat(!stream);
  return envelope(text, id);
}

/** Accept only the schema subset we can check locally before disclosing a
 * query. Never run a pattern or resolve a reference supplied by the peer. */
function compatible(schema: unknown, query: string) {
  const metadata = ['title', 'description', 'examples', 'default', 'deprecated'];
  requireThat(record(schema) && schema.type === 'object' &&
    Object.keys(schema).every(key => [...metadata, '$schema', 'type', 'properties', 'required', 'additionalProperties'].includes(key)) &&
    (schema.$schema === undefined || schema.$schema === 'https://json-schema.org/draft/2020-12/schema') &&
    (schema.additionalProperties === undefined || typeof schema.additionalProperties === 'boolean') &&
    record(schema.properties) && record(schema.properties.query) &&
    (schema.required === undefined || (Array.isArray(schema.required) && schema.required.length <= 1 &&
      schema.required.every(arg => arg === 'query'))));
  const q = schema.properties.query;
  requireThat(q.type === 'string' && Object.keys(q).every(key =>
    [...metadata, 'type', 'minLength', 'maxLength', 'enum', 'const'].includes(key)));
  const size = [...query].length;
  for (const key of ['minLength', 'maxLength']) {
    const n = q[key];
    if (n !== undefined) requireThat(typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 &&
      (key === 'minLength' ? size >= n : size <= n));
  }
  if ('const' in q) requireThat(q.const === query);
  if ('enum' in q) requireThat(Array.isArray(q.enum) && q.enum.includes(query));
}

function advertised(result: Record<string, unknown>, name: string, query: string) {
  requireThat(Array.isArray(result.tools) && result.tools.length <= 128);
  const names = new Set<string>();
  for (const tool of result.tools) {
    requireThat(record(tool) && typeof tool.name === 'string' && !!tool.name && !names.has(tool.name));
    names.add(tool.name);
    if (tool.name !== name) continue;
    compatible(tool.inputSchema, query);
    if (tool.execution !== undefined) requireThat(record(tool.execution) &&
      Object.keys(tool.execution).every(k => k === 'taskSupport') &&
      (tool.execution.taskSupport === undefined || tool.execution.taskSupport === 'forbidden' || tool.execution.taskSupport === 'optional'));
    if (tool.annotations !== undefined) requireThat(record(tool.annotations) &&
      (!('destructiveHint' in tool.annotations) || tool.annotations.destructiveHint === false) &&
      (!('readOnlyHint' in tool.annotations) || tool.annotations.readOnlyHint === true));
  }
  requireThat(names.has(name));
}

function plain(result: Record<string, unknown>) {
  requireThat((!('isError' in result) || result.isError === false) && Array.isArray(result.content) &&
    result.content.length > 0 && result.content.length <= 10);
  let size = 0;
  const texts = result.content.map((item: unknown) => {
    requireThat(record(item) && item.type === 'text' && typeof item.text === 'string' && item.text.trim());
    size += Buffer.byteLength(item.text);
    requireThat(size <= 16 * 1024 && !/[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}]/u.test(item.text.replace(/[\n\r\t]/g, '')));
    return item.text;
  });
  return Object.freeze(texts);
}

/** Only the approved query goes in the final request. No pagination or
 * fallback to a second tool, even when the first one is missing or fails. */
export async function exchange(transport: Transport, signal: AbortSignal, endpoint: string, tool: string, bodies: ReturnType<typeof messages>) {
  const post = async (body: string, id?: number, version?: string) => {
    const headers = Object.freeze({
      'accept': 'application/json, text/event-stream', 'content-type': 'application/json',
      ...(version && { 'mcp-protocol-version': version }),
    });
    signal.throwIfAborted();
    const reply = await transport(Object.freeze({ endpoint, body, headers, signal }));
    signal.throwIfAborted();
    return receive(reply, signal, id);
  };
  const init = await post(bodies[0], 1);
  const version = init.protocolVersion, info = init.serverInfo;
  requireThat(typeof version === 'string' && versions.includes(version) && record(init.capabilities) &&
    record(init.capabilities.tools) && record(info) && typeof info.name === 'string' && info.name.trim() &&
    typeof info.version === 'string' && info.version.trim());
  await post(bodies[1], undefined, version);
  // Validate exactly the argument in the reviewed, immutable request.
  advertised(await post(bodies[2], 2, version), tool, JSON.parse(bodies[3]).params.arguments.query);
  return plain(await post(bodies[3], 3, version));
}
