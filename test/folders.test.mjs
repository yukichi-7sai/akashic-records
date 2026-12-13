import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  realpathSync, renameSync, rmSync, symlinkSync, writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createBackend } from '../src/core/backend.mjs';
import { initializeStore } from '../src/core/store.mjs';
import { msg, note } from '../test-support/fixture.mjs';

const pin = '00012486', read_pin = '08213579';
const scope = 'Garden';
const all = { read: ['*'], write: ['*'] };
const openFixture = (t, options = {}) => {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'folder-access-')));
  const dataRoot = initializeStore(join(parent, 'archive'), { folderAccess: true });
  const folders = join(dataRoot, 'scopes');
  const setup = { dataRoot, indexRoot: join(parent, 'index'), ...options };
  const backend = createBackend(setup);
  t.after(() => { backend.close(); rmSync(parent, { recursive: true, force: true }); });
  function add(name, protect = false) {
    const dir = join(folders, name);
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(dir, 'write-pin.txt'), pin + '\r\n', { mode: 0o600 });
    if (protect) writeFileSync(join(dir, 'read-pin.txt'), read_pin + '\n', { mode: 0o600 });
    return dir;
  }
  return { backend, parent, folders, setup, session: backend.session(all), add };
};

test('folders provision and revoke access live, without expanding a named grant', async t => {
  const { session, backend, folders, add, setup } = openFixture(t);
  const only = backend.session({ read: [scope], write: [scope] });
  assert.deepEqual(session.listScopes(), { scopes: [] });
  for (const writer of [session, only]) {
    assert.throws(() => writer.append({ scope, record: note, pin }), /not authorized/);
  }
  assert.equal(existsSync(join(folders, scope)), false);
  const dir = add(scope);
  const second = '21-Next_Desk';
  add(second);
  assert.deepEqual(session.listScopes().scopes, [second, scope]);
  assert.deepEqual(only.listScopes().scopes, [scope]);
  assert.throws(() => only.append({ scope: second, record: msg, pin }), /not authorized/);
  assert.throws(() => session.append({ scope, record: note }), /not authorized/);
  assert.throws(() => session.append({ scope, record: note, pin: read_pin }), /not authorized/);
  const { id } = session.append({ scope, record: note, pin });
  const other = session.append({ scope: second, record: note, pin });
  assert.notEqual(id, other.id);
  assert.equal(session.get({ scope, id: other.id }), null);
  assert.equal((await session.search({ scope, query: '花壇' })).experiences[0].id, id);
  assert.throws(() => session.get({ scope: scope.toLowerCase(), id }), /not authorized/);
  assert.throws(() => session.append({ scope, pin, record: {
    record_type: 'record_link', from_id: id, to_id: other.id, relation: 'related', created_at: note.created_at
  } }), /distinct/);
  const file = join(dir, 'write-pin.txt');
  writeFileSync(file, '00357913');
  assert.throws(() => session.append({ scope, record: msg, pin }), /not authorized/);
  session.append({ scope, record: msg, pin: '00357913' });
  rmSync(file);
  assert.deepEqual(session.listScopes().scopes, [second]);
  const reopened = createBackend(setup);
  try {
    for (const client of [session, only, reopened.session({ read: [scope], write: [scope] })]) {
      assert.throws(() => client.append({ scope, record: msg }), /not authorized/);
      assert.throws(() => client.get({ scope, id }), /not authorized/);
    }
  } finally { reopened.close(); }
});

test('separate read and write PINs cover every backend operation, including the checkpoint and recovery', async t => {
  const { session, add, backend } = openFixture(t);
  const dir = add(scope, true);
  assert.deepEqual(session.listScopes().scopes, []);
  assert.deepEqual(session.listScopes({ read_pins: { [scope]: read_pin } }).scopes, [scope]);
  assert.throws(() => session.listScopes({ read_pins: { [scope]: pin } }), /not authorized/);
  assert.throws(() => backend.session({ write: ['*'] }).listScopes(), /not authorized/);
  const { id } = session.append({ scope, record: note, pin });
  const key = { scope, source: 'chat', conversation_id: 'one' };
  const batch = { ...key, messages: [{ message_id: 'first', sent_at: msg.sent_at, role: 'user', text: msg.text }],
    checkpoint: { expected_message_id: null, new_message_id: 'first' } };
  assert.throws(() => session.appendMessages({ ...batch, pin: read_pin }), /not authorized/);
  session.appendMessages({ ...batch, pin });
  for (const op of ['get', 'context', 'sources', 'history', 'related']) {
    assert.throws(() => session[op]({ scope, id }), /not authorized/);
    assert.throws(() => session[op]({ scope, id, read_pin: pin }), /not authorized/);
    session[op]({ scope, id, read_pin });
  }
  assert.throws(() => session.checkpoint(key), /not authorized/);
  assert.equal(session.checkpoint({ ...key, read_pin }).message_id, 'first');
  assert.throws(() => session.timeline({ scope }), /not authorized/);
  assert.equal(session.timeline({ scope, read_pin }).total, 2);
  assert.throws(() => session.recover(scope), /not authorized/);
  assert.equal(session.recover(scope, { pin }).recovered, false);
  await assert.rejects(session.search({ scope, query: '花壇' }), /not authorized/);
  await assert.rejects(session.rebuild(scope), /not authorized/);
  assert.deepEqual(await session.rebuild(scope, { read_pin }), []);
  const response = await session.search({ scope, query: '花壇', read_pin });
  assert.equal(response.conversations.length, 1);
  for (const data of [JSON.stringify(response), ...readdirSync(dir).filter(s => s.endsWith('.jsonl')).map(s => readFileSync(join(dir, s), 'utf8'))]) {
    assert.ok(!data.includes(pin) && !data.includes(read_pin));
  }
  rmSync(join(dir, 'read-pin.txt'));
  assert.equal(session.get({ scope, id }).id, id);
});

test('a changed read policy invalidates an in-flight query and protected writes cannot implicitly schedule reads', async t => {
  let documents = 0, dir;
  const model = { name: 'fixture', revision: '1', preprocessing: 'raw', dimensions: 2,
    embedDocuments(texts) { documents += texts.length; return texts.map(() => [1, 0]); },
    embedQuery() { writeFileSync(join(dir, 'read-pin.txt'), '00000001'); return [1, 0]; } };
  const { add, session, backend } = openFixture(t, { autoIndex: true, models: [model] });
  dir = add(scope, true);
  session.append({ scope, record: note, pin });
  await backend.idle();
  assert.equal(documents, 0);
  session.append({ scope, record: msg, pin, read_pin });
  await backend.idle();
  assert.equal(documents, 2);
  await assert.rejects(session.search({ scope, query: '花壇', read_pin }), /not authorized/);
  assert.deepEqual(session.listScopes().scopes, []);
});

test('invalid access files and aliases never turn a private scope into a public one', t => {
  const { folders, add, session, parent } = openFixture(t);
  const dir = add(scope, true);
  const file = join(dir, 'read-pin.txt');
  function unavailable() {
    assert.deepEqual(session.listScopes().scopes, []);
    assert.throws(() => session.timeline({ scope }), /not authorized/);
    assert.throws(() => session.append({ scope, record: msg, pin }), /not authorized/);
  }
  for (const invalid of ['', '12345', '1234567890123', 'first\nsecond', ' '.repeat(65) + read_pin]) {
    writeFileSync(file, invalid);
    unavailable();
  }
  writeFileSync(file, read_pin);
  const alias = join(dir, 'read_pin.txt');
  writeFileSync(alias, read_pin, { mode: 0o600 });
  unavailable();
  rmSync(alias);
  linkSync(file, join(parent, 'copy'));
  unavailable();
  rmSync(file);
  if (process.platform !== 'win32') {
    symlinkSync(join(parent, 'copy'), file);
    unavailable();
    rmSync(file);
    symlinkSync(dir, join(folders, 'Other'));
    assert.throws(() => session.timeline({ scope: 'Other' }), /not authorized/);
    writeFileSync(file, read_pin);
    chmodSync(file, 0o666);
    unavailable();
    chmodSync(file, 0o600);
    renameSync(file, join(dir, 'READ-PIN.TXT'));
    unavailable();
  }
  for (const name of ['../escape', 'a/b', '.', '..', 'bad name', 'x'.repeat(65), '*']) {
    assert.throws(() => session.append({ scope: name, record: msg, pin }));
  }
});
