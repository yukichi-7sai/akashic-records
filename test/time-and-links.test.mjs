import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fixture, msg, note, scope } from '../test-support/fixture.mjs';

const feb = '2026-02-01';
const march = '2026-03-01T00:00:00+09:00';

test('historical searches never use later vectors or replace the current generation', async t => {
  const provider = { name: 'test', revision: '1', dimensions: 2, preprocessing: 'test',
    embedDocuments: texts => texts.map(() => [1, 0]), embedQuery: () => [1, 0] };
  const { append, search, session } = fixture(t, [provider]);
  const initial = append(note);
  const next = append({ ...note, experience_key: 'updated', created_at: march, supersedes: initial });
  await session.rebuild(scope);
  const past = await search({ query: '配置', as_of: feb });
  assert.equal(past.model_status[0].status, 'partial');
  assert.deepEqual(past.experiences.map(record => record.id), [initial]);
  assert.deepEqual((await search({ query: '言い換え', as_of: feb })).experiences, []);
  const present = await search({ query: '言い換え' });
  assert.equal(present.model_status[0].status, 'ready');
  assert.deepEqual(present.experiences.map(record => record.id), [next]);
  assert.equal((await session.rebuild(scope))[0].embedded, 0);
});

test('past views cut off later revisions, sources, conversations and links at the end of the requested JST date', async t => {
  const { append, search, session, dataRoot } = fixture(t);
  const initial = append(note);
  const anchor = append(msg);
  const corrected = append({ ...note, title: '訂正した方針', experience_key: 'second', created_at: march,
    revision_reason: '降雨量を再確認した', supersedes: initial });
  append({ ...msg, message_id: 'new', sent_at: march, parent_message_id: msg.message_id });
  append({ record_type: 'source_link', experience_id: initial, created_at: march,
    target: { source: msg.source, conversation_id: msg.conversation_id, message_id: msg.message_id } });
  const request = { scope, id: initial, as_of: feb };
  assert.deepEqual((await search({ as_of: '2026-01-31' })).experiences, []);
  assert.equal((await search({ as_of: feb, query: '配置' })).experiences[0].id, initial);
  assert.equal((await search({ as_of: march })).experiences[0].id, corrected);
  assert.equal((await search({ query: '配置' })).experiences.length, 0);
  assert.equal(session.get({ ...request, id: corrected }), null);
  assert.deepEqual(session.sources(request), []);
  assert.equal(session.context({ ...request, id: anchor }).after.length, 0);
  assert.equal(session.history(request).current_id, initial);
  assert.equal(session.related(request).total, 0);
  assert.equal(session.timeline({ scope, as_of: feb }).total, 2);
  assert.equal(session.history({ scope, id: initial }).effective_id, corrected);
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const run = (...args) => JSON.parse(execFileSync(process.execPath,
    [cli, ...args, '--root', dataRoot, '--read', scope], { encoding: 'utf8' }));
  assert.equal(run('search', '--as-of', feb, '--filters', '{"kind":"decision"}').experiences[0].id, initial);
  assert.equal(run('timeline', '--order', 'desc', '--current-only', '--limit', '1', '--filters', '{"kind":"decision"}').items[0].record.id, corrected);
});

test('linked records include both directions, preserve relation type, reject self and cross-scope links', t => {
  const { append, backend, session } = fixture(t);
  const a = append(note);
  const b = append({ ...note, kind: 'experiment', experience_key: 'experiment', created_at: march });
  const c = append(msg);
  const d = append({ ...msg, message_id: 'reply', parent_message_id: msg.message_id });
  const e = append({ ...note, supersedes: a, experience_key: 'next' });
  const link = { record_type: 'record_link', from_id: b, to_id: a, relation: 'verifies', note: '試験結果', created_at: march };
  const id = append(link);
  assert.deepEqual(session.append({ scope, record: link }), { id, duplicate: true });
  const target = { source: msg.source, conversation_id: msg.conversation_id, message_id: msg.message_id };
  append({ record_type: 'source_link', experience_id: a, target, created_at: note.created_at });
  const related = (id, extra) => session.related({ scope, id, ...extra });
  assert.equal(related(a).total, 3);
  assert.equal(related(a, { direction: 'incoming', relation: 'verifies' }).items[0].record.id, b);
  assert.equal(related(b, { direction: 'outgoing' }).items[0].link.note, '試験結果');
  assert.equal(related(a, { relation: 'supersedes' }).items[0].record.id, e);
  assert.equal(related(c, { relation: 'source' }).items[0].record.id, a);
  assert.equal(related(c, { relation: 'reply_to' }).items[0].record.id, d);
  assert.equal(related(a, { limit: 1 }).next_offset, 1);
  assert.equal(related(a, { limit: 1, offset: 2 }).next_offset, null);
  assert.equal(session.timeline({ scope, related_to: a }).total, 4);
  const other = backend.session({ write: ['hidden'] }).append({ scope: 'hidden', record: note });
  for (const to_id of [b, id, other.id]) assert.throws(() => append({ ...link, to_id }), /distinct/);
  assert.equal(related(other.id), null);
  assert.throws(() => session.related({ scope: 'hidden', id: other.id }), /authorized/);
  assert.throws(() => session.timeline({ scope: 'hidden' }), /authorized/);
});

test('timeline can review anniversaries, superseded failures and reasons without duplicating pages', async t => {
  const { append, search, session } = fixture(t);
  const first = append({ ...note, implementation_status: 'failed' });
  const next = append({ ...note, supersedes: first, experience_key: 'second', created_at: march, revision_reason: '改善理由' });
  const old = append({ ...msg, sent_at: '2025-01-31T15:00:00Z' });
  const list = options => session.timeline({ scope, ...options });
  const ids = page => page.items.map(item => item.record.id);
  const p1 = list({ limit: 2 });
  assert.deepEqual(ids(p1), [old, first]);
  assert.equal(p1.items[1].superseded, true);
  assert.deepEqual(ids(list({ limit: 2, offset: p1.next_offset })), [next]);
  assert.deepEqual(ids(list({ order: 'desc', filters: { month_day: '02-01' } })), [first, old]);
  assert.deepEqual(ids(list({ query: '改善理由' })), [next]);
  assert.deepEqual(ids(list({ filters: { failed: true } })), [first]);
  assert.deepEqual(ids(list({ include_revisions: false })), [old, next]);
  assert.deepEqual((await search({ filters: { failed: true } })).experiences, []);
  assert.throws(() => list({ filters: { month_day: '02-30' } }));
});
