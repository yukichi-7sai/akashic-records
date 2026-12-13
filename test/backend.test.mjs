import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackend } from '../src/core/backend.mjs';
import { initializeStore, openStore } from '../src/core/store.mjs';

export const exampleMessage = {
  record_type: 'conversation_message', source: 'fixture', conversation_id: 'sample-thread', message_id: 'sample-message',
  role: 'user', sent_at: '2026-01-31T16:00:00.123Z', text: '青空を見た。\n海辺を歩いた。'
};
export const exampleExperience = {
  record_type: 'experience', experience_key: 'sample-note', created_at: '2026-02-01T12:00:00+09:00',
  kind: 'finding', status: 'confirmed', title: '青空の観察', summary: '散歩の記録。'
};
function isolated(t) {
  const parent = mkdtempSync(join(tmpdir(), 'akashic-test-'));
  const root = join(parent, 'dev');
  const backends = [];
  // Close every SQLite handle before deleting the test directory on Windows.
  t.after(() => {
    for (const backend of backends) backend.close();
    rmSync(parent, { recursive: true, force: true });
  });
  function open(models = []) {
    const backend = createBackend({ dataRoot: root, models });
    backends.push(backend);
    return backend;
  }
  return { parent, root, open };
}
function setup(t, models = []) {
  const { root, open } = isolated(t);
  initializeStore(root);
  const backend = open(models);
  return { root, open, backend, editor: backend.session({ read: ['sample'], write: ['sample'] }) };
}
const append = (session, record, scope = 'sample') => session.append({ scope, record });
const search = (session, query, scope = 'sample') => session.search({ scope, query });

test('explicit initialization refuses an existing legacy directory without reading or modifying its contents', t => {
  const { root } = isolated(t);
  mkdirSync(root);
  writeFileSync(join(root, '2026-02.jsonl'), '{"legacy":true}\n');
  assert.throws(() => initializeStore(root), { code: 'EEXIST' });
  assert.throws(() => openStore(root));
  assert.equal(readFileSync(join(root, '2026-02.jsonl'), 'utf8'), '{"legacy":true}\n');
});

test('mixed types share one JST file, preserve anchor and newline, and detect replay conflicts', t => {
  const { root, editor } = setup(t);
  const message = append(editor, exampleMessage);
  const memo = append(editor, exampleExperience);
  assert.deepEqual(append(editor, exampleMessage), { id: message.id, duplicate: true });
  assert.throws(() => append(editor, { ...exampleMessage, text: '違う本文' }), /different content/);
  assert.notEqual(append(editor, { ...exampleMessage, conversation_id: 'other' }).id, message.id);
  const lines = readFileSync(join(root, 'scopes', 'sample', '2026-02.jsonl'), 'utf8').trimEnd().split('\n').map(JSON.parse);
  assert.deepEqual(lines.map(r => r.record_type), ['conversation_message', 'experience', 'conversation_message']);
  assert.equal(lines[0].sent_at, exampleMessage.sent_at);
  assert.equal(lines[0].text, exampleMessage.text);
  assert.equal(editor.get({ scope: 'sample', id: memo.id }).title, exampleExperience.title);
});

test('Japanese short literal and trigram both return separate results; caches can be regenerated from originals', async t => {
  const { root, editor, backend, open } = setup(t);
  append(editor, exampleMessage);
  append(editor, exampleExperience);
  const result = await search(editor, '青空');
  assert.equal(result.conversations.length, 1);
  assert.equal(result.experiences.length, 1);
  assert.equal((await search(editor, '海辺を歩')).conversations.length, 1);
  assert.equal((await search(editor, '見た。\n海')).conversations.length, 1);
  assert.equal((await search(editor, '" OR ')).conversations.length, 0);
  backend.close();
  const reopened = open();
  assert.deepEqual(await search(reopened.session({ read: ['sample'] }), '青空'), result);
  assert.ok(existsSync(join(root, 'scopes', 'sample', '2026-02.jsonl')));
});

test('links remain pending until their exact same-scope origin appears', t => {
  const { editor, backend } = setup(t);
  const memo = append(editor, exampleExperience);
  const link = { record_type: 'source_link', experience_id: memo.id, created_at: exampleExperience.created_at, target: {
    source: exampleMessage.source, conversation_id: exampleMessage.conversation_id, message_id: exampleMessage.message_id
  }};
  append(editor, link);
  assert.equal(editor.sources({ scope: 'sample', id: memo.id })[0].message, null);
  const other = backend.session({ write: ['other'] });
  append(other, exampleMessage, 'other');
  assert.equal(editor.sources({ scope: 'sample', id: memo.id })[0].message, null);
  assert.throws(() => append(other, link, 'other'), /no experience/);
  const origin = append(editor, exampleMessage);
  assert.equal(editor.sources({ scope: 'sample', id: memo.id })[0].message.id, origin.id);
});

test('search does not read or score unseen scopes and read/write capabilities are independent', async t => {
  const { root, editor, backend } = setup(t);
  append(editor, exampleMessage);
  const writeOnly = backend.session({ write: ['other'] });
  const readOnly = backend.session({ read: ['sample'] });
  const other = append(writeOnly, exampleMessage, 'other');
  assert.throws(() => writeOnly.get({ scope: 'other', id: other.id }), /not authorized/);
  assert.throws(() => append(readOnly, exampleExperience), /not authorized/);
  await assert.rejects(search(readOnly, '青空', 'other'), /not authorized/);
  writeFileSync(join(root, 'scopes', 'other', '2026-02.jsonl'), 'bad\n');
  assert.equal((await search(readOnly, '青空')).conversations.length, 1);
  assert.equal(readOnly.get({ scope: 'sample', id: other.id }), null);
});

test('corrupted or swapped files fail closed and prior experience remains directly readable', async t => {
  const { root, editor } = setup(t);
  const old = append(editor, exampleExperience);
  const newer = append(editor, { ...exampleExperience, experience_key: 'revision-2', title: '青空の再観察', supersedes: old.id });
  assert.deepEqual((await search(editor, '青空')).experiences.map(r => r.id), [newer.id]);
  assert.ok(editor.get({ scope: 'sample', id: old.id }));
  const pathname = join(root, 'scopes', 'sample', '2026-02.jsonl');
  const oldBody = readFileSync(pathname);
  writeFileSync(pathname, oldBody.subarray(0, oldBody.length - 1));
  await assert.rejects(search(editor, '青空'), /Incomplete/);
  assert.throws(() => append(editor, exampleMessage), /Incomplete/);
  if (process.platform !== 'win32') {
    rmSync(pathname);
    symlinkSync(join(root, '.akashic-records-dev'), pathname);
    await assert.rejects(search(editor, '青空'));
  }
});

test('injectable embedding provider builds separately; failures preserve literal search and storage', async t => {
  let writes = 0;
  const healthy = {
    name: 'fixture-meaning', revision: 'synthetic-v1', dimensions: 2, preprocessing: 'fixture-v1',
    async embedDocuments(texts) { writes += texts.length; return texts.map(() => [1, 0]); },
    async embedQuery() { return [1, 0]; }
  };
  const broken = { ...healthy, name: 'fixture-unavailable', async embedDocuments() { throw new Error('offline'); } };
  const { editor } = setup(t, [healthy, broken]);
  append(editor, exampleMessage);
  assert.equal((await search(editor, '晴れの話')).conversations.length, 0);
  assert.deepEqual((await editor.rebuild('sample')).map(r => r.status), ['ready', 'unavailable']);
  assert.equal(writes, 1);
  assert.equal((await search(editor, '晴れの話')).conversations.length, 1);
  append(editor, exampleExperience);
  assert.equal((await search(editor, '青空')).experiences.length, 1);
  await editor.rebuild('sample');
  assert.equal(writes, 2);
});

test('generations persist across processes and bundle independent scope/type/model vectors', async t => {
  const { root, open: openBackend } = isolated(t);
  initializeStore(root);
  const built = { red: 0, blue: 0 };
  let liveRevision = 'red-1';
  let blueAvailable = true;
  const model = name => ({
    name, revision: 'fixture', dimensions: 2, preprocessing: 'fixture-v1',
    identify() {
      if (name === 'blue' && !blueAvailable) throw Error('Unavailable');
      return name === 'red' ? liveRevision : 'blue-1';
    },
    async embedDocuments(texts) {
      for (const text of texts) assert.ok(!text.includes('秘密'));
      built[name] += texts.length;
      return texts.map(() => [1, 0]);
    },
    async embedQuery() { return [1, 0]; }
  });
  function open() {
    return openBackend([model('red'), model('blue')]);
  }
  const one = open();
  const writer = one.session({ read: ['sample'], write: ['sample', 'hidden'] });
  append(writer, { ...exampleMessage, text: exampleMessage.text + '続'.repeat(1200) });
  append(writer, exampleExperience);
  append(writer, { ...exampleMessage, text: '秘密' }, 'hidden');
  assert.deepEqual((await writer.rebuild('sample')).map(p => p.embedded), [3, 3]);
  assert.deepEqual(built, { red: 3, blue: 3 });
  one.close();

  const two = open();
  const reader = two.session({ read: ['sample'] });
  const paired = await search(reader, '晴れの話');
  assert.equal(paired.conversations.length, 1);
  assert.equal(paired.experiences.length, 1);
  assert.deepEqual(paired.model_status.map(p => p.status), ['ready', 'ready']);
  assert.deepEqual((await reader.rebuild('sample')).map(p => p.reused), [3, 3]);
  assert.deepEqual(built, { red: 3, blue: 3 });
  liveRevision = 'red-2';
  assert.deepEqual((await search(reader, '青空')).model_status.map(p => p.status), ['not_built', 'ready']);
  assert.deepEqual((await reader.rebuild('sample')).map(p => p.embedded), [3, 0]);
  liveRevision = 'red-1';
  blueAvailable = false;
  assert.deepEqual((await search(reader, '晴れの話')).model_status.map(p => p.status), ['ready', 'unavailable']);
  assert.deepEqual(built, { red: 6, blue: 3 });
  assert.ok(existsSync(join(root, 'derived', 'embeddings-v1.sqlite')));
});

test('Ollama switches profile without using an earlier profile even with identical alias and model digest', async t => {
  const { ollamaProvider } = await import('../src/providers/ollama.mjs');
  const { root, open: openBackend } = isolated(t);
  initializeStore(root);
  let calls = 0;
  const fetchImpl = async (url, options) => {
    if (url.pathname === '/api/tags') return Response.json({ models: [{ name: 'embedding:fixture', digest: 'a'.repeat(64) }] });
    const { input } = JSON.parse(options.body);
    calls += input.length;
    return Response.json({ embeddings: input.map(() => [1, 0]) });
  };
  const open = profile => openBackend([ollamaProvider({
      name: 'embedding', dimensions: 2, model: 'embedding:fixture', url: 'http://127.0.0.1:11434', profile
    }, { fetchImpl })]);
  const qwen = open();
  const ruri = open('ruri-v3');
  const editor = qwen.session({ read: ['sample'], write: ['sample'] });
  append(editor, exampleMessage);
  assert.equal((await editor.rebuild('sample'))[0].embedded, 1);
  const reader = ruri.session({ read: ['sample'] });
  assert.equal((await search(reader, '青空')).model_status[0].status, 'not_built');
  assert.equal((await reader.rebuild('sample'))[0].embedded, 1);
  assert.equal((await reader.rebuild('sample'))[0].reused, 1);
  assert.equal((await editor.rebuild('sample'))[0].reused, 1);
  assert.equal(calls, 2);
});
