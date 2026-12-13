import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createBackend } from '../src/core/backend.mjs';
import { digest } from '../src/core/schema.mjs';
import { importLegacy, prepareLegacyStage } from '../src/legacy/converter.mjs';

const oldMessage = {
  schema_version: 1, message_id: 'old-message', role: 'user', sent_at: '2026-01-31T16:01:02.123Z',
  source: 'legacy-fixture', conversation_id: 'old-conversation', text: '元の文\r\n末尾の空白 '
};
function memo(title, previous) {
  // Old normalized field order and defaults, independently constructed.
  const original = {
    title, kind: 'finding', status: 'confirmed', summary: '合成データの覚え書き。',
    observations: ['観察'], attempts: [], uncertainties: [],
    tags: ['試作'], project: '庭園', sources: ['手元のメモ #1'],
    ...(previous ? { supersedes: previous } : {})
  };
  return { schema_version: 1, id: digest(JSON.stringify(original)), created_at: '2026-02-01T09:00:00.001Z', ...original };
}
function lines(path, rows) { writeFileSync(path, rows.map(r => JSON.stringify(r) + '\n').join('')); }
function setup(t) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'akashic-legacy-test-')));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  const inputRoot = join(parent, 'stage');
  const output = join(parent, 'destination');
  prepareLegacyStage(inputRoot);
  const dot = join(inputRoot, 'dots');
  const exp = join(inputRoot, 'memos');
  mkdirSync(dot); mkdirSync(exp);
  const messagePath = join(dot, '2026-02.jsonl'), memoPath = join(exp, '2026-02.jsonl');
  lines(messagePath, [oldMessage]);
  const original = memo('初版');
  const revision = memo('新版', original.id);
  lines(memoPath, [original, revision]);
  const selections = [
    { scope: 'sample', directory: 'dots', kind: 'conversation' },
    { scope: 'sample', directory: 'memos', kind: 'experience' }
  ];
  return { parent, dot, exp, messagePath, memoPath, original, revision, options: { inputRoot, output, selections } };
}

test('dry run is read only; reconcile preserves anchors, text and experience revision/source provenance', t => {
  const { options, dot, exp, original, revision } = setup(t);
  writeFileSync(join(dot, 'write-pin.txt'), 'synthetic-pin-do-not-copy');
  writeFileSync(join(exp, 'index.sqlite'), 'synthetic-index');
  writeFileSync(join(exp, 'checkpoint.json'), '{}');
  const dry = importLegacy(options);
  assert.deepEqual(dry.counts, { selected_sources: 2, jsonl_files: 2, conversations: 1, experiences: 2, unresolved_sources: 2 });
  assert.equal(existsSync(options.output), false);
  assert.doesNotMatch(JSON.stringify(dry), /旧|庭園|手元|legacy-fixture|pin|old-message/u);
  const applied = importLegacy({ ...options, apply: true });
  assert.equal(applied.source_sha256, dry.source_sha256);
  assert.equal(applied.output_sha256, dry.output_sha256);
  assert.deepEqual(readdirSync(options.output).sort(), ['.akashic-legacy-receipt.json', '.akashic-records-dev', 'scopes']);
  const content = readFileSync(join(options.output, 'scopes', 'sample', '2026-02.jsonl'), 'utf8');
  const rows = content.trimEnd().split('\n').map(JSON.parse);
  const [message, first, second] = rows;
  assert.equal(message.message_id, oldMessage.message_id);
  assert.equal(message.source, oldMessage.source);
  assert.equal(message.conversation_id, oldMessage.conversation_id);
  assert.equal(message.sent_at, oldMessage.sent_at);
  assert.equal(message.text, oldMessage.text);
  assert.equal(first.legacy.id, original.id);
  assert.equal(second.legacy.id, revision.id);
  assert.equal(second.legacy.supersedes, original.id);
  assert.equal(second.supersedes, first.id);
  assert.deepEqual(second.legacy.unresolved_sources, ['手元のメモ #1']);
  assert.deepEqual(second.legacy.tags, ['試作']);
  assert.equal(second.legacy.project, '庭園');
  assert.equal(second.project, '庭園');
  assert.equal(second.origin, 'import');
  assert.deepEqual(second.tags, ['試作']);
  assert.doesNotMatch(content, /synthetic-pin|synthetic-index/);
  assert.equal(importLegacy({ ...options, selections: options.selections.slice().reverse(), apply: true }).mode, 'unchanged');
  assert.equal(readFileSync(join(options.output, 'scopes', 'sample', '2026-02.jsonl'), 'utf8'), content);
});

test('independent scopes stay separate and legacy long and empty text remains exact', t => {
  const { options, messagePath } = setup(t);
  const long = '長'.repeat(25_000);
  lines(messagePath, [{ ...oldMessage, text: long }, { ...oldMessage, message_id: 'empty', text: '' }]);
  options.selections[0].scope = 'messages';
  options.selections[1].scope = 'experience';
  importLegacy({ ...options, apply: true });
  const backend = createBackend({ dataRoot: options.output });
  try {
    const reader = backend.session({ read: ['messages'] });
    const content = readFileSync(join(options.output, 'scopes', 'messages', '2026-02.jsonl'), 'utf8').trimEnd().split('\n').map(JSON.parse);
    assert.ok(content.some(r => r.text === long));
    assert.ok(content.some(r => r.text === ''));
    assert.throws(() => reader.get({ scope: 'experience', id: 'a'.repeat(64) }), /not authorized/);
  } finally { backend.close(); }
});

test('bad content, altered experience digest and duplicate anchors fail before writing anything', t => {
  const { options, messagePath, memoPath, original, revision } = setup(t);
  lines(messagePath, [oldMessage, { ...oldMessage, text: 'different' }]);
  assert.throws(() => importLegacy({ ...options, apply: true }), /Duplicate/);
  assert.equal(existsSync(options.output), false);
  lines(messagePath, [oldMessage]);
  lines(memoPath, [original, { ...revision, summary: 'tampered' }]);
  assert.throws(() => importLegacy({ ...options, apply: true }), /Malformed legacy record/);
  assert.equal(existsSync(options.output), false);
  lines(memoPath, [revision]);
  assert.throws(() => importLegacy(options), /revision/);
  writeFileSync(messagePath, Buffer.from([0xff, 10]));
  assert.throws(() => importLegacy(options), /invalid UTF-8/);
});

test('aliases, overlapping locations, unmarked inputs and changed destinations are rejected', t => {
  const { parent, options, messagePath, dot } = setup(t);
  assert.throws(() => importLegacy({ ...options, inputRoot: parent }), /separate/);
  assert.throws(() => importLegacy({ ...options, output: join(options.inputRoot, 'out') }), /separate/);
  assert.throws(() => importLegacy({ ...options, selections: [...options.selections, options.selections[0]] }), /physical source/);
  if (process.platform !== 'win32') {
    symlinkSync(dot, join(options.inputRoot, 'alias'));
    assert.throws(() => importLegacy({ ...options, selections: [{ ...options.selections[0], directory: 'alias' }] }), /symbolic links/);
    linkSync(messagePath, join(parent, 'hard-link'));
    assert.throws(() => importLegacy(options), /linked/);
    rmSync(join(parent, 'hard-link'));
  }
  importLegacy({ ...options, apply: true });
  writeFileSync(join(options.output, 'scopes', 'sample', '2026-02.jsonl'), '{}\n');
  assert.throws(() => importLegacy({ ...options, apply: true }), /already exists/);
  assert.equal(readFileSync(join(options.output, 'scopes', 'sample', '2026-02.jsonl'), 'utf8'), '{}\n');
});

test('CLI never echoes malformed JSON contents or file paths', t => {
  const { options, messagePath } = setup(t);
  writeFileSync(messagePath, '{synthetic-private-marker}\n');
  const file = fileURLToPath(new URL('../src/legacy/cli.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [file, 'dry-run', '--input-root', options.inputRoot,
    '--output', options.output, '--conversation', 'sample=dots'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Malformed legacy record/);
  assert.equal(result.stderr.includes('synthetic-private-marker'), false);
  assert.equal(result.stderr.includes(options.inputRoot), false);
});

test('a folder-managed conversion merges multiple services into one scope without copying credentials or inventing origins', async t => {
  const { options, original, revision, exp } = setup(t);
  const { inputRoot, output } = options;
  for (const source of ['editor', 'mobile']) {
    const dir = join(inputRoot, source);
    mkdirSync(dir);
    lines(join(dir, '2026-02.jsonl'), [{ ...oldMessage, source }]);
  }
  writeFileSync(join(exp, 'write-pin.txt'), 'synthetic-not-an-input');
  const cli = fileURLToPath(new URL('../src/legacy/cli.mjs', import.meta.url));
  const run = mode => {
    const r = spawnSync(process.execPath, [cli, mode, '--input-root', inputRoot, '--output', output,
      '--folder-access', '--conversation', 'Main=dots', '--conversation', 'Main=editor',
      '--conversation', 'Main=mobile', '--experience', 'Main:desk=memos'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const dry = run('dry-run');
  assert.equal(dry.folder_access, true);
  assert.equal(dry.counts.conversations, 3);
  assert.equal(existsSync(output), false);
  assert.equal(run('apply').output_sha256, dry.output_sha256);
  const dir = join(output, 'scopes', 'Main');
  assert.deepEqual(readdirSync(dir), ['2026-02.jsonl']);
  const backend = createBackend({ dataRoot: output });
  try {
    const client = backend.session({ read: ['*'], write: ['*'] });
    assert.deepEqual(client.listScopes().scopes, []);
    writeFileSync(join(dir, 'write-pin.txt'), '00097435', { mode: 0o600 });
    assert.deepEqual(client.listScopes().scopes, ['Main']);
    const scope = 'Main';
    const all = await client.search({ scope, query: '元の文' });
    assert.deepEqual(all.conversations.map(r => r.source).sort(), ['editor', 'legacy-fixture', 'mobile']);
    const only = await client.search({ scope, filters: { source: 'desk' } });
    assert.equal(only.experiences.length, 1);
    const [current] = only.experiences;
    assert.equal(current.legacy.id, revision.id);
    assert.equal(current.origin, 'import');
    const versions = client.history({ scope, id: current.id }).versions;
    assert.deepEqual(versions.map(v => v.record.legacy.id), [original.id, revision.id]);
    assert.ok(versions.every(v => v.record.source === 'desk' && v.sources.length === 0));
    assert.equal(current.supersedes, versions[0].record.id);
    assert.equal(run('apply').mode, 'unchanged');
  } finally { backend.close(); }
});

test('case-only scope collisions, conversation source overrides and mismatched access mode are rejected', t => {
  const { options } = setup(t);
  const [chat, history] = options.selections;
  assert.throws(() => importLegacy({ ...options, selections: [chat, { ...history, scope: 'Sample' }] }), /spelling/);
  assert.throws(() => importLegacy({ ...options, selections: [{ ...chat, source: 'different' }] }), /override/);
  importLegacy({ ...options, folderAccess: true, apply: true });
  assert.throws(() => importLegacy({ ...options, apply: true }), /already exists/);
  assert.throws(() => importLegacy({ ...options, folderAccess: true, apply: true,
    selections: [chat, { ...history, source: 'desk' }] }), /already exists/);
});
