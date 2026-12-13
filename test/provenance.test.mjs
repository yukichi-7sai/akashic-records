import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, scope, msg, note } from '../test-support/fixture.mjs';
import { digest } from '../src/core/schema.mjs';

const model = { name: 'fixture', revision: '1', preprocessing: 'raw', dimensions: 2,
  embedDocuments: texts => texts.map(() => [1, 0]), embedQuery: () => [1, 0] };

function reference(id, source, when = note.created_at) {
  return { record_type: 'source_link', experience_id: id, created_at: when,
    target: { source, conversation_id: msg.conversation_id, message_id: msg.message_id } };
}

test('one scope can keep separate service identities and checkpoints with identical local keys', async t => {
  const { append, session, search } = fixture(t);
  const services = ['editor', 'chat', 'mobile'];
  const old = append(note);
  assert.equal(old, digest(JSON.stringify([scope, 'experience', note.experience_key])));
  const ids = new Set([old]);
  for (const source of services) {
    const group = { scope, source, conversation_id: msg.conversation_id };
    const { message_id, text, role, sent_at } = msg;
    assert.equal(session.checkpoint(group).message_id, null);
    session.appendMessages({ ...group, messages: [{ message_id, text, role, sent_at }],
      checkpoint: { expected_message_id: null, new_message_id: message_id } });
    const id = append({ ...note, source, origin: 'user_statement', device: 'client-1', model: 'fixture' });
    ids.add(id);
    append(reference(old, source));
    assert.throws(() => append({ ...note, source, summary: '別の内容' }), /different content/);
  }
  assert.equal(ids.size, 4);
  const evidence = session.sources({ scope, id: old });
  assert.deepEqual(evidence.map(r => r.message.source), services);
  assert.equal(new Set(evidence.map(r => r.message.id)).size, 3);
  const all = await search({ query: '花壇' });
  assert.equal(all.conversations.length, 3);
  assert.equal(all.experiences.length, 4);
  const mixed = await search({ query: '花壇', filters: { source: ['chat', 'mobile'] } });
  for (const rows of [mixed.conversations, mixed.experiences]) {
    assert.deepEqual(rows.map(r => r.source).sort(), ['chat', 'mobile']);
  }
  const only = { source: 'editor', device: 'client-1', model: 'fixture', origin: 'user_statement' };
  assert.equal((await search({ filters: only })).experiences.length, 1);
  assert.equal(session.timeline({ scope, filters: only }).total, 1);
  assert.equal(session.timeline({ scope, filters: { source: ['editor', 'chat'] } }).total, 4);
  for (const bad of [[], [''], Array(65).fill('sample'), ['valid', null]]) {
    await assert.rejects(search({ filters: { source: bad } }));
  }
});

test('registration and evidence filters combine across pending, historical and semantic views', async t => {
  const { append, session, search } = fixture(t, [model]);
  const id = append({ ...note, source: 'editor' });
  append({ ...note, source: 'chat', created_at: '2026-02-03T00:00:00Z' });
  await session.rebuild(scope);
  // Links added after indexing still participate, even before the messages arrive.
  append(reference(id, 'chat', '2026-02-02T00:00:00Z'));
  append(reference(id, 'mobile', '2026-02-03T00:00:00Z'));
  const filters = { source: ['editor', 'desk'], evidence_source: ['chat', 'mobile'] };
  for (const query of [undefined, '花壇', '言い換え']) {
    const result = await search({ query, filters, limit: 1 });
    assert.deepEqual(result.experiences.map(r => r.id), [id]);
    assert.deepEqual(result.conversations, []);
  }
  assert.equal((await search({ filters, as_of: '2026-02-01' })).experiences.length, 0);
  assert.equal(session.timeline({ scope, filters }).total, 1);
  assert.equal((await search({ filters: { source: 'chat', evidence_source: 'mobile' } })).experiences.length, 0);
  append({ ...msg, source: 'chat' });
  assert.equal((await search({ filters: { evidence_source: 'chat' } })).experiences[0].id, id);
  const next = append({ ...note, source: 'mobile', experience_key: 'revision', supersedes: id,
    created_at: '2026-02-04T00:00:00Z' });
  assert.deepEqual((await search({ filters: { evidence_source: 'chat' } })).experiences, []);
  assert.equal(session.timeline({ scope, filters }).items[0].record.id, id);
  append(reference(next, 'editor', '2026-02-04T00:00:00Z'));
  assert.equal((await search({ filters: { evidence_source: 'editor' } })).experiences[0].id, next);
});
