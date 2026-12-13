import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createBackend } from '../src/core/backend.mjs';
import { initializeStore } from '../src/core/store.mjs';
import { msg, note } from '../test-support/fixture.mjs';

const all = { read: ['*'], write: ['*'] };
function fixture(t) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'folder-access-')));
  const dataRoot = initializeStore(join(parent, 'archive'), { folderAccess: true });
  const root = join(dataRoot, 'scopes');
  const backend = createBackend({ dataRoot });
  t.after(() => { backend.close(); rmSync(parent, { recursive: true, force: true }); });
  return { root, backend, session: backend.session(all) };
}
test('only existing exact folders are writable; removing one revokes access without recreating it', async t => {
  const { root, backend, session } = fixture(t);
  const scope = 'Garden', dir = join(root, scope);
  const named = backend.session({ read: [scope], write: [scope] });
  for (const client of [session, named]) assert.throws(() => client.append({ scope, record: note }), /not authorized/);
  assert.equal(existsSync(dir), false);
  mkdirSync(dir, { mode: 0o700 });
  const { id } = named.append({ scope, record: note });
  assert.equal(named.get({ scope, id }).title, note.title);
  assert.equal((await named.search({ scope, query: '花壇' })).experiences[0].id, id);
  assert.throws(() => session.append({ scope: scope.toLowerCase(), record: note }), /not authorized/);
  mkdirSync(join(root, 'Other'), { mode: 0o700 });
  assert.deepEqual(named.listScopes().scopes, [scope]);
  assert.throws(() => named.append({ scope: 'Other', record: msg }), /not authorized/);
  rmSync(dir, { recursive: true });
  assert.throws(() => named.recover(scope), /not authorized/);
  assert.throws(() => session.append({ scope, record: msg }), /not authorized/);
  assert.equal(existsSync(dir), false);
});
test('read and write grants are independent and legacy metadata is not archive content', t => {
  const { root, backend } = fixture(t);
  const scope = 'Garden', dir = join(root, scope);
  mkdirSync(dir, { mode: 0o700 });
  writeFileSync(join(dir, 'read-pin.txt'), 'not-used');
  writeFileSync(join(dir, 'write_pin.txt'), 'not-used');
  const writer = backend.session({ write: [scope] });
  const reader = backend.session({ read: [scope] });
  const { id } = writer.append({ scope, record: note });
  assert.throws(() => writer.get({ scope, id }), /not authorized/);
  assert.throws(() => reader.append({ scope, record: msg }), /not authorized/);
  assert.equal(reader.get({ scope, id }).title, note.title);
});
test('a symlink or unsafe directory does not become a readable or writable scope', t => {
  const { root, session } = fixture(t);
  const dir = join(root, 'Garden');
  mkdirSync(dir, { mode: 0o700 });
  symlinkSync(dir, join(root, 'Alias'), 'dir');
  assert.deepEqual(session.listScopes().scopes, ['Garden']);
  assert.throws(() => session.append({ scope: 'Alias', record: note }), /not authorized/);
  chmodSync(dir, 0o777);
  assert.deepEqual(session.listScopes().scopes, []);
  assert.throws(() => session.append({ scope: 'Garden', record: note }), /not authorized/);
});
