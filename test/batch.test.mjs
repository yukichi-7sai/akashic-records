import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fixture, scope } from '../test-support/fixture.mjs';
import { openStore } from '../src/core/store.mjs';
import { withWriter } from '../src/core/journal.mjs';

const conversation = { scope, source: 'synthetic', conversation_id: 'garden' };
const first = { role: 'user', message_id: 'a', sent_at: '2026-01-31T14:59:59.990Z', text: '手入れ\r\nの記録 ' };
const last = { role: 'assistant', message_id: 'b', sent_at: '2026-01-31T15:00:00Z', text: '次の月' };
const checkpoint = { expected_message_id: null, new_message_id: 'b' };
const batch = { ...conversation, messages: [first, last], checkpoint };

test('batch writes once per month and CAS retries are idempotent after reopen', t => {
  const { dataRoot, session, backend } = fixture(t);
  assert.equal(session.checkpoint(conversation).message_id, null);
  assert.deepEqual(session.appendMessages(batch), { written: 2, skipped: 0 });
  const dir = join(dataRoot, 'scopes', scope);
  const path = join(dir, '2026-01.jsonl');
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).text, first.text);
  assert.equal(JSON.parse(readFileSync(join(dir, '2026-02.jsonl'), 'utf8')).role, last.role);
  const backup = openStore(dataRoot);
  assert.deepEqual(backup.appendMessages(batch), { written: 0, skipped: 2 });
  const next = { ...last, message_id: 'c', sent_at: '2026-02-01T02:30:00Z' };
  const request = { ...conversation, messages: [next] };
  assert.throws(() => session.appendMessages({ ...request, checkpoint: { ...checkpoint, new_message_id: 'c' } }), /conflict/);
  assert.throws(() => session.appendMessages({ ...request, checkpoint: { expected_message_id: 'b', new_message_id: 'wrong' } }), /last/);
  assert.throws(() => session.appendMessages({ ...request, messages: [next, next] }), /Repeated/);
  assert.throws(() => session.appendMessages({ ...request, messages: [next, { ...first, text: '変更' }] }), /different/);
  assert.equal(backup.snapshot(scope).rows.size, 2);
  assert.equal(backup.checkpoint(conversation), 'b');
  assert.equal(session.checkpoint({ ...conversation, source: 'other' }).message_id, null);
  assert.equal(backup.appendMessages(request).written, 1);
  assert.equal(backup.checkpoint(conversation), 'b');
  const update = { ...request, checkpoint: { expected_message_id: 'b', new_message_id: 'c' } };
  assert.equal(session.appendMessages(update).skipped, 1);
  assert.equal(backup.checkpoint(conversation), 'c');
  assert.throws(() => session.appendMessages(batch), /conflict/);
  assert.throws(() => session.appendMessages({ ...conversation, messages: [first],
    checkpoint: { expected_message_id: 'c', new_message_id: 'a' } }), /backwards/);
  assert.throws(() => backend.session({ write: [scope] }).checkpoint(conversation), /authorized/);
  assert.throws(() => backend.session({ read: [scope] }).appendMessages(batch), /authorized/);
  assert.throws(() => backend.session({ read: [scope] }).recover(scope), /authorized/);
  assert.throws(() => session.appendMessages({ ...batch, messages: [] }));
  assert.throws(() => session.appendMessages({ ...batch, messages: Array(501).fill(first) }));
});

test('competing writer, abandoned directory, changed files and hardlinks fail closed', t => {
  const { dataRoot, session } = fixture(t);
  session.appendMessages(batch);
  const dir = join(dataRoot, 'scopes', scope);
  withWriter(dir, () => assert.throws(() => session.recover(scope, { abandoned: true }), /active/));
  mkdirSync(join(dir, '.write-lock'));
  assert.throws(() => session.appendMessages(batch), /owner/);
  assert.deepEqual(session.recover(scope, { abandoned: true }), { recovered: false });
  const path = join(dir, '2026-01.jsonl');
  const data = readFileSync(path);
  writeFileSync(path, data.subarray(0, -1));
  assert.throws(() => session.appendMessages(batch), /Incomplete/);
  writeFileSync(path, data);
  const previous = statSync(path);
  session.appendMessages({ ...conversation, messages: [{ ...first, message_id: 'x' }] });
  assert.equal(statSync(path).ino, previous.ino);
  assert.ok(readFileSync(path).subarray(0, data.length).equals(data));
  linkSync(path, join(dataRoot, 'alias'));
  assert.throws(() => session.appendMessages(batch), /unlinked/);
});

// Exit during the second month, including in the middle of a multibyte character.
function crash(dataRoot) {
  const moduleUrl = new URL('../src/core/store.mjs', import.meta.url).href;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    const write = fs.writeFileSync;
    fs.writeFileSync = (file, data, ...args) => {
      if (Buffer.isBuffer(data) && data.toString().includes('次の月')) {
        write(file, data.subarray(0, data.indexOf('次の月') + 1));
        process.exit(42);
      }
      return write(file, data, ...args);
    };
    syncBuiltinESMExports();
    const { openStore } = await import(${JSON.stringify(moduleUrl)});
    openStore(process.argv[1]).appendMessages(JSON.parse(process.argv[2]));
  `, dataRoot, JSON.stringify(batch)], { encoding: 'utf8', timeout: 10000 });
  assert.equal(result.status, 42, result.stderr);
}

test('abrupt exit between month files can be resumed without exposing or duplicating a partial batch', t => {
  const { dataRoot, session } = fixture(t);
  crash(dataRoot);
  const dir = join(dataRoot, 'scopes', scope);
  assert.equal(existsSync(join(dir, '.checkpoints.jsonl')), false);
  assert.throws(() => session.checkpoint(conversation), /Pending/);
  const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
  const recovery = spawnSync(process.execPath, [cli, 'recover', '--root', dataRoot, '--write', scope], { encoding: 'utf8' });
  assert.equal(recovery.status, 0, recovery.stderr);
  assert.deepEqual(JSON.parse(recovery.stdout), { recovered: true });
  assert.equal(session.checkpoint(conversation).message_id, 'b');
  assert.deepEqual(session.appendMessages(batch), { written: 0, skipped: 2 });
  assert.deepEqual(readdirSync(dir).sort(), ['.checkpoints.jsonl', '2026-01.jsonl', '2026-02.jsonl']);
  assert.equal(JSON.parse(readFileSync(join(dir, '2026-02.jsonl'), 'utf8')).text, last.text);
});

test('recovery rejects an unexpected tail and never advances the checkpoint', t => {
  const { dataRoot, session } = fixture(t);
  crash(dataRoot);
  const dir = join(dataRoot, 'scopes', scope);
  writeFileSync(join(dir, '2026-02.jsonl'), 'not the same prefix');
  assert.throws(() => session.appendMessages(batch), /Conflicting/);
  assert.ok(existsSync(join(dir, '.pending')));
  assert.equal(existsSync(join(dir, '.checkpoints.jsonl')), false);
});
