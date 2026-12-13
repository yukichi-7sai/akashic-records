import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createBackend } from '../src/core/backend.mjs';
import { initializeStore } from '../src/core/store.mjs';
import { startHttp } from '../src/mcp/http.mjs';
import { msg, note } from '../test-support/fixture.mjs';
import { checkSkills } from '../test-support/skills.mjs';

const access = { read: ['garden'], write: ['garden'] };
const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const secrets = () => randomBytes(32).toString('base64url');
const call = (client, name, args) => client.callTool({ name, arguments: args }, { timeout: 5000 });
const toolNames = async client => (await client.listTools()).tools.map(t => t.name).sort();
const writes = ['append_messages', 'append_record'];
const reads = ['list_scopes', 'read_checkpoint', 'read_context', 'read_history', 'read_record', 'read_related',
  'read_sources', 'read_timeline', 'search_records'];

function fixture(t, folderAccess = false) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'http-mcp-')));
  const dataRoot = initializeStore(join(parent, 'store'), { folderAccess });
  const backend = createBackend({ dataRoot });
  const servers = [], clients = [];
  t.after(async () => {
    for (const client of clients) await client.close();
    for (const server of servers) await server.close();
    backend.close();
    rmSync(parent, { recursive: true, force: true });
  });
  function file(name, text) {
    const path = join(parent, name);
    writeFileSync(path, text, { mode: 0o600 });
    return path;
  }
  function credential(name) {
    const value = secrets();
    return { value, path: file(name + '.token', value + '\n') };
  }
  async function listen(options) {
    const server = await startHttp(backend, options);
    servers.push(server);
    return server;
  }
  async function connect(url, token, mode) {
    const client = new Client({ name: 'fixture', version: '1' }, mode ? { versionNegotiation: { mode } } : {});
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { redirect: 'error', headers: { Authorization: 'Bearer ' + token } }
    });
    clients.push(client);
    await client.connect(transport, { timeout: 5000 });
    return client;
  }
  return { dataRoot, backend, parent, file, credential, listen, connect };
}

test('both protocol eras share records, and ending one exchange or listener leaves the backend usable', async t => {
  const { backend, credential, listen, connect } = fixture(t);
  const { path, value } = credential('local');
  const http = await listen({ tokenFile: path, ...access });
  assert.match(http.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/u);
  const legacy = await connect(http.url, value, 'legacy');
  const modern = await connect(http.url, value, { pin: '2026-07-28' });
  for (const client of [legacy, modern]) assert.deepEqual(await toolNames(client), [...writes, ...reads]);
  const scope = 'garden';
  const saved = await call(legacy, 'append_record', { scope, record: note });
  const id = saved.structuredContent.result.id;
  await legacy.close();
  const result = await call(modern, 'search_records', { scope, query: '花壇' });
  assert.deepEqual(result.structuredContent.result.experiences.map(r => r.id), [id]);
  assert.equal((await call(modern, 'append_record', { scope, record: note })).structuredContent.result.duplicate, true);
  await Promise.all([http.close(), http.close()]);
  assert.equal(backend.session(access).get({ scope, id }).title, note.title);
});

test('one HTTP endpoint isolates skill discovery and file access per bearer across protocol versions', async t => {
  const { credential, file, listen, connect } = fixture(t);
  const clients = [
    { role: 'reader', ...credential('reader'), grants: { read: ['garden'] }, tools: reads },
    { role: 'writer', ...credential('writer'), grants: { write: ['garden'] }, tools: writes },
    { role: 'editor', ...credential('editor'), grants: access, tools: [...writes, ...reads] }
  ];
  const httpConfig = file('skills.json', JSON.stringify({
    clients: clients.map(({ path, grants }) => ({ tokenFile: path, ...grants }))
  }));
  const { url } = await listen({ httpConfig });
  for (const method of ['skills/list', 'skills/get', 'resources/read']) {
    const params = method === 'skills/list' ? {} : { uri: 'skill://akashic-records-search/SKILL.md' };
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });
    assert.equal((await exchange(url, { body })).status, 401);
  }
  for (const mode of ['legacy', { pin: '2026-07-28' }]) {
    await Promise.all(clients.map(async ({ role, value, tools }) => {
      const client = await connect(url, value, mode);
      await checkSkills(client, role, mode !== 'legacy');
      assert.deepEqual(await toolNames(client), tools);
    }));
  }
});

test('independent credentials on one endpoint keep tool visibility, scopes and folder PINs separate', async t => {
  const { dataRoot, credential, file, listen, connect } = fixture(t, true);
  const reader = credential('reader'), writer = credential('writer'), other = credential('other');
  const config = file('http.json', JSON.stringify({ clients: [
    { tokenFile: 'reader.token', read: ['garden'] },
    { tokenFile: 'writer.token', write: ['garden'] },
    { tokenFile: 'other.token', read: ['other'], write: ['other'] }
  ] }));
  const { url } = await listen({ httpConfig: config });
  const [a, b, c] = await Promise.all([reader, writer, other].map(item => connect(url, item.value)));
  assert.deepEqual(await toolNames(a), reads);
  assert.deepEqual(await toolNames(b), writes);
  assert.deepEqual(await toolNames(c), [...writes, ...reads]);
  assert.deepEqual((await call(a, 'list_scopes', {})).structuredContent.result.scopes, []);
  const scope = 'garden', pin = '00028541', read_pin = '00043781';
  const dir = join(dataRoot, 'scopes', scope);
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, 'read-pin.txt'), read_pin, { mode: 0o600 });
  writeFileSync(join(dir, 'write-pin.txt'), pin, { mode: 0o600 });
  const group = { scope, source: msg.source, conversation_id: msg.conversation_id };
  const batch = { ...group, messages: [{ role: msg.role, message_id: msg.message_id, text: msg.text, sent_at: msg.sent_at }],
    checkpoint: { expected_message_id: null, new_message_id: msg.message_id } };
  assert.equal((await call(b, 'append_messages', batch)).isError, true);
  assert.deepEqual((await call(b, 'append_messages', { ...batch, pin })).structuredContent.result, { written: 1, skipped: 0 });
  const [valid, wrongScope, missingPin, deniedWrite] = await Promise.all([
    call(a, 'read_checkpoint', { ...group, read_pin }),
    call(c, 'read_checkpoint', { ...group, read_pin }),
    call(a, 'read_checkpoint', group),
    call(c, 'append_record', { scope, pin, record: note })
  ]);
  assert.equal(valid.structuredContent.result.message_id, msg.message_id);
  for (const rejected of [wrongScope, missingPin, deniedWrite]) {
    assert.equal(rejected.isError, true);
    for (const value of [reader.value, writer.value, other.value, dir, msg.text, read_pin, pin]) {
      assert.ok(!JSON.stringify(rejected).includes(value));
    }
  }
  assert.deepEqual((await call(a, 'list_scopes', { read_pins: { garden: read_pin } })).structuredContent.result.scopes, [scope]);
  assert.deepEqual((await call(c, 'list_scopes', {})).structuredContent.result.scopes, []);
  const original = readFileSync(join(dir, '2026-01.jsonl'), 'utf8');
  for (const value of [writer.value, pin, read_pin]) assert.ok(!original.includes(value));
});

test('invalid or ambiguous permissions, token files and external origins refuse startup', async t => {
  const { credential, listen, file, parent } = fixture(t);
  const { path, value } = credential('client');
  const invalid = options => assert.rejects(listen(options), e => {
    assert.ok(!e.message.includes(parent) && !e.message.includes(value));
    return true;
  });
  await invalid(access);
  await invalid({ tokenFile: path });
  await invalid({ ...access, tokenFile: path, port: -1 });
  await invalid({ ...access, tokenFile: path, port: 65536 });
  await invalid({ ...access, tokenFile: file('blank.token', '') });
  await invalid({ ...access, tokenFile: file('bad.token', value + '\n' + value) });
  const duplicate = file('different.token', value);
  const client = { tokenFile: path, ...access };
  const config = file('policy.json', JSON.stringify({ clients: [client] }));
  await invalid({ httpConfig: config, ...access });
  await invalid({ httpConfig: config, tokenFile: path });
  for (const settings of [{ clients: [] }, { clients: [client, { ...client, tokenFile: duplicate }] },
    { clients: [{ ...client, read: ['../escape'] }] }, { clients: [client], allowedOrigins: ['https://example.invalid/path'] },
    { clients: [client], allowedOrigins: ['http://example.invalid'] }, { clients: [client], extra: value }]) {
    await invalid({ httpConfig: file('policy.json', JSON.stringify(settings)) });
  }
  if (process.platform !== 'win32') {
    const alias = join(parent, 'alias.token');
    symlinkSync(path, alias);
    await invalid({ ...access, tokenFile: alias });
    chmodSync(path, 0o644);
    await invalid({ ...access, tokenFile: path });
    chmodSync(path, 0o600);
  }
  linkSync(path, join(parent, 'linked.token'));
  await invalid({ ...access, tokenFile: path });
});

function exchange(url, { token, method = 'POST', headers = {}, body = '{}', chunks } = {}) {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, timeout: 5000, headers: {
      Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json',
      ...(token && { Authorization: 'Bearer ' + token }), ...headers
    } }, res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', data => { text += data; });
      res.once('error', reject);
      res.once('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.once('timeout', () => req.destroy(new Error('HTTP timeout')));
    req.once('error', reject);
    if (chunks) for (const chunk of chunks) req.write(chunk);
    req.end(chunks ? undefined : body);
  });
}

test('HTTP guard rejects unauthenticated and malformed requests before tool dispatch', async t => {
  const { credential, listen } = fixture(t);
  const { path, value: token } = credential('local');
  const { url } = await listen({ tokenFile: path, ...access });
  const attempt = options => exchange(url, { token, ...options });
  const noAuth = await exchange(url);
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.headers['www-authenticate'], 'Bearer');
  assert.equal(noAuth.headers['cache-control'], 'no-store');
  assert.equal((await attempt({ token: secrets() })).status, 401);
  assert.equal((await attempt({ headers: { Authorization: ['Bearer ' + token, 'Bearer ' + token] } })).status, 401);
  assert.equal((await attempt({ headers: { Host: 'other.invalid' } })).status, 403);
  assert.equal((await attempt({ headers: { Origin: 'https://other.invalid' } })).status, 403);
  assert.equal((await attempt({ headers: { Origin: 'null' } })).status, 403);
  assert.equal((await exchange(url + '?ignored', { token })).status, 404);
  const get = await attempt({ method: 'GET' });
  assert.equal(get.status, 405);
  assert.equal(get.headers.allow, 'POST');
  assert.equal((await attempt({ headers: { 'Content-Type': 'text/plain' } })).status, 415);
  assert.equal((await attempt({ headers: { 'Content-Encoding': 'gzip' } })).status, 415);
  for (const body of ['{', '[]', 'null', Buffer.from([0x7b, 0xff, 0x7d])]) {
    assert.equal((await attempt({ body })).status, 400);
  }
  assert.equal((await attempt({ headers: { 'Content-Length': String(8 * 1024 * 1024 + 1) }, body: '' })).status, 413);
  const block = Buffer.alloc(1024 * 1024, 32);
  assert.equal((await attempt({ chunks: [...Array(8).fill(block), Buffer.from(' ')] })).status, 413);
});

test('only configured HTTPS proxy origins are admitted and must agree with Host', async t => {
  const { credential, listen, file } = fixture(t);
  const { path, value: token } = credential('local');
  const host = 'gateway.example.invalid:8443', origin = 'https://' + host;
  const httpConfig = file('policy.json', JSON.stringify({
    clients: [{ tokenFile: path, ...access }], allowedOrigins: [origin]
  }));
  const { url } = await listen({ httpConfig });
  const get = async (Host, Origin) => (await exchange(url, { token, method: 'GET', headers: { Host, Origin } })).status;
  assert.equal(await get(host, origin), 405);
  assert.equal(await get(host, 'http://' + host), 403);
  assert.equal(await get(host, new URL(url).origin), 403);
  assert.equal(await get(new URL(url).host, origin), 403);
});

test('HTTP CLI prints the selected loopback endpoint, serves a real client and releases the port on shutdown',
  { timeout: 15000 }, async t => {
    const { dataRoot, credential, connect, listen } = fixture(t);
    const { path, value } = credential('owner');
    const child = spawn(process.execPath, [cli, 'http', '--root', dataRoot, '--port', '0',
      '--read', 'garden', '--token-file', path], { stdio: ['ignore', 'pipe', 'pipe'] });
    const exit = once(child, 'exit');
    let errors = '';
    child.stderr.on('data', chunk => { errors += chunk; });
    const output = createInterface({ input: child.stdout });
    try {
      const [line] = await Promise.race([
        once(output, 'line'),
        exit.then(() => { throw new Error('CLI exited before listening'); })
      ]);
      const { url } = JSON.parse(line);
      assert.ok(!line.includes(value));
      const client = await connect(url, value);
      assert.deepEqual(await toolNames(client), reads);
      await client.close();
      child.kill('SIGTERM');
      const [code, signal] = await exit;
      if (process.platform !== 'win32') {
        assert.equal(code, 0);
        assert.equal(signal, null);
      }
      assert.ok(!errors.includes(value));
      const next = await listen({ tokenFile: path, ...access, port: Number(new URL(url).port) });
      assert.equal(next.url, url);
    } finally {
      output.close();
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exit;
    }
  });

test('HTTP CLI does not fall back to unauthenticated service or reveal rejected credentials', t => {
  const { dataRoot, credential, file } = fixture(t);
  const { path, value } = credential('owner');
  const invalid = file('http.json', JSON.stringify({ clients: [{ token: value, read: ['garden'] }] }));
  for (const args of [
    ['http', '--read', 'garden'], ['http', '--http-config', invalid],
    ['http', '--token-file', path, '--read', 'garden', '--port', '123.5'],
    ['mcp', '--token-file', path, '--read', 'garden']
  ]) {
    const child = spawnSync(process.execPath, [cli, ...args, '--root', dataRoot], { encoding: 'utf8', timeout: 5000 });
    assert.equal(child.status, 1);
    assert.equal(child.stdout, '');
    assert.ok(!child.stderr.includes(value) && !child.stderr.includes(path) && !child.stderr.includes(invalid));
  }
});
