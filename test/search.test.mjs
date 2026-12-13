import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, msg, note, scope } from '../test-support/fixture.mjs';

test('decision metadata survives storage and is searchable without conflating implementation and verification', async t => {
  const { session, search, append } = fixture(t);
  const record = {
    ...note, project: 'Garden', tags: ['観測', '植栽'], applies_to: '北庭',
    rejected_alternatives: [{ option: '屋上', reason: '強風のため' }],
    implementation_status: 'implemented', outcome: '移動完了', verification_status: 'failed',
    verification: '排水不良', verified_at: '2026-02-02T14:12:00+09:00'
  };
  const id = append(record);
  append({ ...note, experience_key: 'newer', created_at: '2026-02-20T11:00:00Z' });
  append(msg);
  assert.equal(session.get({ scope, id }).verification_status, 'failed');
  for (const query of ['ＧＡＲＤＥＮ', '植栽', '北庭', '屋上', '強風', '移動完了', '排水不良']) {
    assert.deepEqual((await search({ query })).experiences.map(row => row.id), [id]);
  }
  const filters = { kind: 'decision', status: 'confirmed', project: 'garden', tag: '観測', applies_to: '北庭',
    implementation_status: 'implemented', verification_status: 'failed', from: '2026-02-01', through: '2026-02-01' };
  assert.equal((await search({ filters })).experiences[0].id, id);
  assert.equal((await search({ query: '花壇', filters, limit: 1 })).experiences[0].id, id);
  const conversations = await search({ filters: { role: 'user', source: 'fixture', through: '2026-01-31' } });
  assert.equal(conversations.conversations.length, 1);
  assert.deepEqual(conversations.experiences, []);
  for (const bad of [{}, { filters: {} }, { filters: { role: 'owner' } }, { filters: { from: '2026-01-02', through: '2026-01-01' } }]) {
    await assert.rejects(search(bad));
  }
  assert.throws(() => append({ ...note, verification_status: 'implemented' }));
});

test('previously converted metadata can be found without editing the originals', async t => {
  const { append, search } = fixture(t);
  const id = append({ ...note, legacy: { id: 'a'.repeat(64), project: '旧庭園', tags: ['旧札'], unresolved_sources: ['資料A99'] } });
  for (const query of ['旧庭園', '旧札', '資料A99']) {
    const result = await search({ query, filters: { project: '旧庭園', tag: '旧札' } });
    assert.equal(result.experiences[0].id, id);
  }
});

test('semantic filtering happens before the limit, including when there is no literal match', async t => {
  const model = { name: 'test', dimensions: 2, revision: '1', preprocessing: 'raw',
    embedDocuments: texts => texts.map(() => [1, 0]), embedQuery: () => [1, 0] };
  const { append, session, search } = fixture(t, [model]);
  const id = append({ ...note, project: 'one' });
  append({ ...note, project: 'two', experience_key: 'new', created_at: '2026-04-01T00:00:00Z' });
  append(msg);
  await session.rebuild(scope);
  const result = await search({ query: '設置する場所', filters: { project: 'one' }, limit: 1 });
  assert.deepEqual(result.experiences.map(row => row.id), [id]);
  assert.deepEqual(result.conversations, []);
  assert.equal(result.model_status[0].status, 'ready');
});
