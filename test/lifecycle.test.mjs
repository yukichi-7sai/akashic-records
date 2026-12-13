import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture, note, msg, scope } from '../test-support/fixture.mjs';

test('validity is half-open and an expired replacement does not revive a previous preference', async t => {
  const start = '2026-03-01T00:00:00+09:00';
  const end = '2026-04-01T00:00:00+09:00';
  let clock = Date.parse(start) - 1;
  const { append, session, search } = fixture(t, [], { now: () => clock });
  const first = append({ ...note, kind: 'preference', origin: 'assistant_suggestion' });
  const value = { ...note, kind: 'preference', origin: 'user_statement', author: 'gardener',
    valid_from: start, valid_until: end, experience_key: 'second', supersedes: first };
  const next = append(value);
  const list = async filters => (await search({ filters: { kind: 'preference', ...filters } })).experiences.map(r => r.id);
  assert.deepEqual(await list(), [first]);
  assert.deepEqual(await list({ validity: 'upcoming' }), [next]);
  clock++;
  assert.deepEqual(await list({ origin: 'user_statement', author: 'gardener' }), [next]);
  assert.deepEqual(await list({ origin: 'assistant_suggestion' }), []);
  clock = Date.parse(end);
  assert.deepEqual(await list(), []);
  assert.deepEqual(await list({ validity: 'expired' }), [next]);
  assert.deepEqual(await list({ validity: 'all' }), [next]);
  assert.equal(session.history({ scope, id: first }).total, 2);
  assert.throws(() => append({ ...value, valid_until: start }), /interval/);
});

test('open actions, failures, verification dates and local artifact references are independently searchable', async t => {
  const { append, search } = fixture(t);
  append(msg);
  const id = append({
    ...note, kind: 'constraint', status: 'open', next_actions: ['土を調べる'], open_questions: ['水質は適切か'],
    implementation_status: 'rolled_back', verified_at: '2026-03-31T16:00:00Z',
    artifacts: [{ name: 'plan', location: 'design/garden.txt', version: 'v2.1' }]
  });
  append({ ...note, experience_key: 'closed', status: 'resolved', next_actions: ['完了した作業'] });
  for (const filters of [{ has_open_items: true }, { failed: true }, { artifact: 'PLAN' },
    { verified_from: '2026-04-01', verified_through: '2026-04-01' }]) {
    const result = await search({ filters });
    assert.deepEqual(result.experiences.map(r => r.id), [id]);
    assert.deepEqual(result.conversations, []);
  }
  for (const query of ['土を調べる', '水質', 'design/garden.txt', 'v2.1']) {
    assert.equal((await search({ query })).experiences[0].id, id);
  }
});
