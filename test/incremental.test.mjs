import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { fixture, msg, note, scope } from '../test-support/fixture.mjs';

function model(overrides = {}) {
  return { name: 'demo', dimensions: 2, revision: '1', preprocessing: 'raw',
    embedDocuments: texts => texts.map(() => [1, 0]), embedQuery: () => [1, 0], ...overrides };
}
const query = '別の表現';
test('stale coverage only excludes missing chunks and superseded records, without rewriting unchanged vectors', async t => {
  const { session, search, append, indexRoot } = fixture(t, [model()]);
  const old = append(note);
  const kept = append({ ...note, experience_key: 'kept' });
  await session.rebuild(scope);
  const db = new DatabaseSync(join(indexRoot, 'embeddings-v1.sqlite'));
  try {
    db.exec(`CREATE TRIGGER preserve BEFORE DELETE ON embedding_chunk WHEN OLD.record_id='${kept}'
      BEGIN SELECT RAISE(FAIL, 'unchanged chunk deleted'); END`);
    append(msg);
    const pending = await search({ query });
    assert.equal(pending.model_status[0].status, 'partial');
    assert.equal(pending.model_status[0].pending, 1);
    assert.equal(pending.experiences.length, 2);
    assert.equal(pending.conversations.length, 0);
    assert.equal((await search({ query: msg.text })).conversations.length, 1);
    const next = append({ ...note, supersedes: old, experience_key: 'updated', title: '新しい選択' });
    assert.deepEqual((await search({ query })).experiences.map(row => row.id), [kept]);
    assert.deepEqual((await search({ query: '新しい選択' })).experiences.map(row => row.id), [next, kept]);
    const [state] = await session.rebuild(scope);
    assert.equal(state.reused, 1);
    assert.equal(state.embedded, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM embedding_chunk WHERE record_id=?').get(old).n, 0);
    const ready = await search({ query });
    assert.equal(ready.model_status[0].status, 'ready');
    assert.equal(ready.experiences.length, 2);
    assert.equal(ready.conversations.length, 1);
  } finally { db.close(); }
});

test('index updates coalesce, re-check changed snapshots and never start for write-only scopes', async t => {
  let release, started;
  const first = new Promise(resolve => { started = resolve; });
  const paused = new Promise(resolve => { release = resolve; });
  const batches = [];
  const provider = model({ async embedDocuments(texts) {
    batches.push(texts);
    started();
    await paused;
    return texts.map(() => [1, 0]);
  } });
  const { session, backend, append, search } = fixture(t, [provider], { autoIndex: true });
  backend.session({ write: ['private'] }).append({ scope: 'private', record: { ...msg, text: '非公開の会話' } });
  append(note);
  append(msg);
  await first;
  append({ ...msg, message_id: 'next' });
  release();
  await backend.idle();
  assert.deepEqual(batches.map(items => items.length), [2, 3]);
  assert.ok(!batches.flat().some(text => text.includes('非公開')));
  assert.equal((await search({ query })).model_status[0].status, 'ready');
  assert.equal((await session.rebuild(scope))[0].embedded, 0);
});

test('a revision during query embedding cannot return the replaced version', async t => {
  let change;
  const { session, append, search } = fixture(t, [model({ embedQuery() { change(); return [1, 0]; } })]);
  const id = append(note);
  await session.rebuild(scope);
  change = () => append({ ...note, experience_key: 'new', supersedes: id });
  assert.deepEqual((await search({ query })).experiences, []);
});

test('an invalidated chunk hash cannot contribute a semantic hit', async t => {
  const { append, session, search, indexRoot } = fixture(t, [model()]);
  append(note);
  await session.rebuild(scope);
  const db = new DatabaseSync(join(indexRoot, 'embeddings-v1.sqlite'));
  try { db.exec("UPDATE embedding_chunk SET text_hash = 'mismatch'"); } finally { db.close(); }
  const result = await search({ query });
  assert.equal(result.experiences.length, 0);
  assert.equal(result.model_status[0].status, 'partial');
  assert.equal((await session.rebuild(scope))[0].embedded, 1);
});
