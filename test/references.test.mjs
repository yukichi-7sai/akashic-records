import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, msg, note, scope } from '../test-support/fixture.mjs';

test('context respects the full conversation identity, cross-month order and branch metadata', t => {
  const { append, session, backend } = fixture(t);
  const id = append({ ...msg, sequence: 2, parent_message_id: 'first', device: 'test-device', model: 'test-model' });
  const first = append({ ...msg, sent_at: '2026-02-01T01:00:00Z', message_id: 'first', sequence: 1 });
  append({ ...msg, message_id: 'last', sequence: 3 });
  append({ ...msg, source: 'another' });
  append({ ...msg, conversation_id: 'another' });
  const result = session.context({ scope, id, before: 1, after: 0 });
  assert.equal(result.anchor.parent_message_id, 'first');
  assert.equal(result.order, 'sequence');
  assert.deepEqual(result.before.map(r => r.id), [first]);
  assert.deepEqual(result.after, []);
  assert.ok(result.has_more_after);
  const oldest = append({ ...msg, sent_at: '2026-01-29T10:00:00Z', message_id: 'unknown-order' });
  const fallback = session.context({ scope, id });
  assert.equal(fallback.order, 'sent_at');
  assert.deepEqual(fallback.before.map(r => r.id), [oldest]);
  assert.deepEqual(fallback.after.map(r => r.message_id), ['last', 'first']);
  assert.equal(session.context({ scope, id: append(note) }), null);
  assert.throws(() => session.context({ scope, id, after: 21 }));
  assert.throws(() => backend.session({ write: [scope] }).context({ scope, id }), /authorized/);
});

test('history from any revision retains its own pending and resolved sources, and pages by chain order', t => {
  const { append, session } = fixture(t);
  const a = append(note);
  const b = append({ ...note, experience_key: 'second', supersedes: a, revision_reason: '訂正' });
  const c = append({ ...note, experience_key: 'third', supersedes: b });
  const { source, conversation_id, message_id } = msg;
  const target = { source, conversation_id, message_id };
  const link = { record_type: 'source_link', experience_id: a, target, created_at: note.created_at };
  append(link);
  append({ ...link, experience_id: c, target: { ...target, message_id: 'missing' } });
  append(msg);
  const full = session.history({ scope, id: c });
  assert.equal(full.current_id, c);
  assert.deepEqual(full.versions.map(v => v.record.id), [a, b, c]);
  assert.equal(full.versions[0].sources[0].message.text, msg.text);
  assert.deepEqual(full.versions[1].sources, []);
  assert.equal(full.versions[1].record.revision_reason, '訂正');
  assert.equal(full.versions[2].sources[0].message, null);
  assert.equal(session.history({ scope, id: b, offset: 1, limit: 1 }).next_offset, 2);
  assert.deepEqual(session.history({ scope, id: a }), full);
  assert.throws(() => session.history({ scope: 'private', id: b }), /authorized/);
});
