import { lookup } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/** For test doubles only. A transport must make exactly this POST or throw,
 * never follow a redirect, and stop when the signal is aborted. */
export interface Post {
  readonly endpoint: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly signal: AbortSignal;
}
export interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Uint8Array>;
}
export type Transport = (post: Post) => Promise<Reply>;

/** Deliberately no credentials, URL parameters, IP literals, nonstandard
 * ports, URL escapes or ambiguous path spellings. Display the canonical URL. */
export function address(raw: string) {
  const bad = new Error('Choose a public HTTPS search address without credentials or parameters.');
  if (typeof raw !== 'string' || raw.length > 512 || !/^https:\/\/[a-z0-9.-]+(?:\/[a-zA-Z0-9_./~-]*)?$/.test(raw)) throw bad;
  let url: URL;
  try { url = new URL(raw); } catch { throw bad; }
  const host = url.hostname, labels = host.split('.');
  if (url.href !== raw && url.href !== raw + '/' || isIP(host) || host.length > 253 ||
      labels.length < 2 || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
      /\.(?:localhost|local|internal|home|lan|onion)$/.test(host)) throw bad;
  return url.href;
}

// Check the actual addresses used to open the TLS socket, not a separate
// preflight resolution. No private, link-local, mapped or transition targets.
const nonPublic = new BlockList();
for (const [ip, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) nonPublic.addSubnet(ip, bits);
nonPublic.addSubnet('2001::', 23, 'ipv6');
nonPublic.addSubnet('2001:db8::', 32, 'ipv6');
nonPublic.addSubnet('2002::', 16, 'ipv6');
nonPublic.addSubnet('3fff::', 20, 'ipv6');
const publicOnly: LookupFunction = (host, options, done) => {
  lookup(host, { all: true }, (error, rows) => {
    if (error) return done(error, '');
    if (!rows.length || rows.some(({ address, family }) => family === 4
      ? nonPublic.check(address) : !/^[23][0-9a-f]{3}:/i.test(address) || nonPublic.check(address, 'ipv6')))
      return done(new Error('Not a public address.'), '');
    if (options.all) done(null, rows);
    else done(null, rows[0]!.address, rows[0]!.family);
  });
};

/** No browser cookie jar, cached session, redirect, secondary GET or retry. */
export const httpsPost: Transport = ({ endpoint, headers, body, signal }) => new Promise((resolve, reject) => {
  signal.throwIfAborted();
  const req = request(address(endpoint), {
    method: 'POST', agent: false, lookup: publicOnly, rejectUnauthorized: true, signal,
    headers: { ...headers, 'content-length': Buffer.byteLength(body) },
  }, response => {
    // Header rejection happens before iteration. Close this response on abort, too.
    response.on('error', reject);
    // The default headers object silently drops duplicate content types.
    const distinct: Reply['headers'] = Object.create(null);
    for (const [name, values] of Object.entries(response.headersDistinct)) {
      if (values) distinct[name] = values.length === 1 ? values[0] : values;
    }
    resolve({ status: response.statusCode ?? 0, headers: distinct, body: response });
  });
  req.on('error', reject);
  req.on('upgrade', (_response, socket) => { socket.destroy(); reject(new Error('Unexpected upgrade.')); });
  req.end(body);
});
