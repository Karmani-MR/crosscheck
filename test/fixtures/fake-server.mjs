// A stand-in for a server that speaks the OpenAI chat format. It listens on this computer only.
// `next` says what it does with the next questions: a string is the whole answer, a function gets the raw request and response.
import { createServer } from 'node:http';
import { createServer as createSecure } from 'node:https';

export async function fakeServer({ host = '127.0.0.1', port = 0, tls = undefined } = {}) {
  const it = { asked: [], seen: [], keys: [], next: 'Ready.', models: ['stand-in:small', 'stand-in/large'] };
  const reply = (response, status, value) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(value)); };
  const server = (tls ? createSecure : createServer)(tls ?? {}, async (request, response) => {
    it.seen.push(`${request.method} ${request.url}`);
    it.keys.push(request.headers.authorization);
    let body = '';
    for await (const chunk of request) body += chunk;
    if (request.url === '/v1/models') { reply(response, 200, { data: it.models.map(id => ({ id })) }); return; }
    if (request.url !== '/v1/chat/completions') { reply(response, 404, { error: { message: 'No such page' } }); return; }
    it.asked.push({ ...JSON.parse(body), headers: request.headers });
    if (typeof it.next === 'function') { it.next(response, reply); return; }
    reply(response, 200, { choices: [{ message: { role: 'assistant', content: it.next }, finish_reason: 'stop' }] });
  });
  await new Promise((done, fail) => server.once('error', fail).listen(port, host, done));
  it.port = server.address().port;
  it.url = `http${tls ? 's' : ''}://${host.includes(':') ? `[${host}]` : host}:${it.port}/v1`;
  it.close = () => new Promise(done => { server.close(done); server.closeAllConnections(); });
  return it;
}
