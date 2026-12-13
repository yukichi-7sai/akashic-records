import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createBackend } from '../src/core/backend.mjs';
import { initializeStore } from '../src/core/store.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
const exec = promisify(execFile);
const msg = {
  record_type: 'conversation_message', source: 'fixture', conversation_id: 'thread', message_id: 'msg', role: 'user',
  sent_at: '2026-02-01T12:00:00+09:00', text: '青空と風を観察した。'
};
function work(t) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'akashic-separated-index-')));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const raw = join(parent, 'records-stage');
  initializeStore(raw);
  const seed = createBackend({ dataRoot: raw });
  try {
    const w = seed.session({ write: ['demo', 'hidden'] });
    w.append({ scope: 'demo', record: msg });
    w.append({ scope: 'hidden', record: { ...msg, text: '非表示資料' } });
  } finally { seed.close(); }
  return { parent, raw, indexRoot: join(parent, 'indexes') };
}
function makeReadOnly(root) {
  if (process.platform === 'win32') return () => {};
  const files = ['.akashic-records-dev', 'scopes/demo/2026-02.jsonl', 'scopes/hidden/2026-02.jsonl'];
  const dirs = ['', 'scopes', 'scopes/demo', 'scopes/hidden'];
  for (const f of files) chmodSync(join(root, f), 0o400);
  for (const d of dirs.slice().reverse()) chmodSync(join(root, d), 0o500);
  return path => {
    for (const d of dirs) chmodSync(join(path, d), 0o700);
    for (const f of files) chmodSync(join(path, f), 0o600);
  };
}

test('CLI reuses separated semantic index after renaming a read-only original root', async t => {
  const { parent, raw, indexRoot } = work(t);
  let documents = 0, queries = 0;
  const model = 'embedding:fixture';
  const mock = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/api/tags') return response.end(JSON.stringify({ models: [{ name: model, digest: 'a'.repeat(64) }] }));
    const chunks = [];
    for await (const b of request) chunks.push(b);
    const input = JSON.parse(Buffer.concat(chunks)).input;
    for (const value of input) {
      assert.doesNotMatch(value, /非表示資料/u);
      if (value.startsWith('Instruct:')) queries++;
      else documents++;
    }
    response.end(JSON.stringify({ embeddings: input.map(() => [1, 0]) }));
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  t.after(() => new Promise(resolve => mock.close(resolve)));
  const config = join(parent, 'models.json');
  writeFileSync(config, JSON.stringify({
    models: [{ provider: 'ollama', name: 'fixture', model, url: 'http://127.0.0.1:' + mock.address().port, dimensions: 2 }]
  }));
  const run = async (root, command, rest = []) => JSON.parse((await exec(process.execPath, [cli, command,
    '--root', root, '--index-root', indexRoot, '--read', 'demo', '--config', config, ...rest], { timeout: 10_000 })).stdout);

  const original = readFileSync(join(raw, 'scopes/demo/2026-02.jsonl'));
  let current = raw;
  const restore = makeReadOnly(raw);
  try {
    const before = await run(current, 'rebuild');
    assert.equal(before[0].models[0].embedded, 1);
    assert.equal(documents, 1);
    assert.equal(existsSync(join(current, 'derived')), false);
    assert.ok(existsSync(join(indexRoot, 'embeddings-v1.sqlite')));
    assert.deepEqual(readdirSync(current).sort(), ['.akashic-records-dev', 'scopes']);
    const moved = join(parent, 'records-renamed');
    renameSync(current, moved);
    current = moved;
    const result = await run(current, 'search', ['--query', '天気はどうだった？']);
    assert.equal(result.model_status[0].status, 'ready');
    assert.equal(result.conversations[0].text, msg.text);
    assert.equal(queries, 1);
    const after = await run(current, 'rebuild');
    assert.equal(after[0].models[0].embedded, 0);
    assert.equal(after[0].models[0].reused, 1);
    assert.equal(documents, 1);
    assert.deepEqual(readFileSync(join(current, 'scopes/demo/2026-02.jsonl')), original);
    assert.deepEqual(readdirSync(current).sort(), ['.akashic-records-dev', 'scopes']);
  } finally { restore(current); }
});

test('rejects original tree, scope, ancestor, other record root, and non-dedicated directory', t => {
  const { parent, raw, indexRoot } = work(t);
  const rejects = (path, message) => assert.throws(() => createBackend({ dataRoot: raw, indexRoot: path }), message);
  rejects(raw, /separate/);
  rejects(join(raw, 'scopes'), /separate/);
  rejects(join(raw, 'scopes/demo/sqlite'), /separate/);
  rejects(parent, /separate/);
  rejects('relative/path', /absolute/);
  const another = join(parent, 'another-record-store');
  initializeStore(another);
  rejects(join(another, 'indexes'), /original or staged/);
  mkdirSync(indexRoot, { mode: 0o700 });
  writeFileSync(join(indexRoot, 'other-file.txt'), 'synthetic');
  rejects(indexRoot, /empty or initialized/);
  assert.deepEqual(readdirSync(indexRoot), ['other-file.txt']);
  assert.equal(existsSync(join(raw, 'derived')), false);
});

test('rejects directory symlinks, symbolic sidecars and hardlinked index databases', { skip: process.platform === 'win32' }, t => {
  const { parent, raw, indexRoot } = work(t);
  symlinkSync(raw, indexRoot);
  assert.throws(() => createBackend({ dataRoot: raw, indexRoot }), /symbolic links/);
  assert.throws(() => createBackend({ dataRoot: raw, indexRoot: join(indexRoot, 'outside') }), /symbolic links/);
  rmSync(indexRoot);
  const fixture = {
    name: 'fixture', revision: 'v1', dimensions: 2, preprocessing: 'v1',
    embedDocuments: values => values.map(() => [1, 0]), embedQuery: () => [1, 0]
  };
  createBackend({ dataRoot: raw, indexRoot, models: [fixture] }).close();
  const original = join(raw, 'scopes/demo/2026-02.jsonl');
  const before = readFileSync(original, 'utf8');
  const shm = join(indexRoot, 'embeddings-v1.sqlite-shm');
  symlinkSync(original, shm);
  assert.throws(() => createBackend({ dataRoot: raw, indexRoot, models: [fixture] }), /unlinked/);
  rmSync(shm);
  const db = join(indexRoot, 'embeddings-v1.sqlite');
  rmSync(db);
  linkSync(original, db);
  assert.throws(() => createBackend({ dataRoot: raw, indexRoot, models: [fixture] }), /unlinked/);
  assert.equal(readFileSync(original, 'utf8'), before);
});
