import { once } from 'node:events';
import { createServer } from 'node:http';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpServer } from './adapter.mjs';
import { authenticate, loadHttpAccess } from './http-access.mjs';

const host = '127.0.0.1';
const endpoint = '/mcp';
const maxRequestBodySize = 8 * 1024 * 1024;
const logger = {};

function reject(response, status, headers = {}) {
  response.writeHead(status, { ...headers, Connection: 'close' });
  response.end();
}

function validOrigin(request, origins) {
  const { host: hosts, origin } = request.headersDistinct;
  if (hosts?.length !== 1) return false;
  const authority = hosts[0].toLowerCase();
  const port = request.socket.localPort;
  const suffix = port === 80 ? '' : ':' + port;
  const local = authority === host + suffix || authority === 'localhost' + suffix;
  const expected = local ? 'http://' + authority : origins.get(authority);
  return expected !== undefined && (!origin || (origin.length === 1 && origin[0] === expected));
}

// Reject malformed UTF-8 before the SDK can replace bytes in an archived message.
// The limit also applies to chunked uploads with no Content-Length.
async function readMessage(request) {
  if (Number(request.headers['content-length']) > maxRequestBodySize) return { error: 413 };
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > maxRequestBodySize) return { error: 413 };
    chunks.push(chunk);
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    const body = JSON.parse(text);
    if (body && typeof body === 'object' && !Array.isArray(body)) return { body };
  } catch { /* discard JSON snippets and decoder diagnostics */ }
  return { error: 400 };
}

function bindClient({ digest, session }) {
  const handler = createMcpHandler(() => createMcpServer(session, { logger }), {
    legacy: 'stateless', maxSubscriptions: 0, maxRequestBodySize, logger
  });
  return { digest, handle: toNodeHandler(handler, { maxRequestBodySize }), close: () => handler.close() };
}

// One shared backend, one permission set per credential, fresh MCP server per exchange.
export async function startHttp(backend, { port = 0, ...options } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid HTTP port');
  const access = loadHttpAccess(backend, options);
  const clients = access.clients.map(bindClient);
  const closeHandlers = () => Promise.all(clients.map(client => client.close()));

  async function handle(request, response) {
    response.setHeader('Cache-Control', 'no-store');
    if (!validOrigin(request, access.origins)) return reject(response, 403);
    if (request.url !== endpoint) return reject(response, 404);
    const client = authenticate(clients, request.headersDistinct.authorization);
    if (!client) return reject(response, 401, { 'WWW-Authenticate': 'Bearer' });
    if (request.method !== 'POST') return reject(response, 405, { Allow: 'POST' });
    if (request.headersDistinct['content-type']?.length !== 1 ||
        !/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/iu.test(request.headers['content-type']) ||
        request.headers['content-encoding'] !== undefined) return reject(response, 415);
    delete request.headers.authorization;
    const { body, error } = await readMessage(request);
    if (error) return reject(response, error);
    if (!response.destroyed) await client.handle(request, response, body);
  }

  const server = createServer({ headersTimeout: 10000, requestTimeout: 30000 }, (req, res) => {
    handle(req, res).catch(() => {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy();
      else reject(res, 500);
    });
  });
  try {
    server.listen({ host, port });
    await once(server, 'listening');
  } catch (error) {
    await closeHandlers();
    throw error;
  }

  let closing;
  async function shutdown() {
    const stopped = new Promise(resolve => server.close(resolve));
    const timeout = setTimeout(() => server.closeAllConnections(), 5000).unref();
    try { await stopped; } finally {
      clearTimeout(timeout);
      await closeHandlers();
    }
  }
  return {
    url: 'http://' + host + ':' + server.address().port + endpoint,
    close() { return closing ??= shutdown(); }
  };
}
