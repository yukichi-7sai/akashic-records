import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { checkSkills } from '../test-support/skills.mjs';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));
function setup(t, ...flags) {
  const parent = mkdtempSync(join(tmpdir(), 'akashic-mcp-'));
  const path = join(parent, 'dev');
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  assert.match(execFileSync(process.execPath, [cli, 'init', '--root', path, ...flags], { encoding: 'utf8' }), /Initialized/);
  return path;
}
async function attach(root, permissions, modern = false) {
  const client = new Client({ name: 'fixture-client', version: '0.1.0' }, modern ? { versionNegotiation: { mode: { pin: '2026-07-28' } } } : {});
  const transport = new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp', '--root', root, ...permissions], stderr: 'pipe' });
  await client.connect(transport, { timeout: 5000 });
  return client;
}
const call = (client, name, args) => client.callTool({ name, arguments: args }, { timeout: 5000 });
const readTools = ['list_scopes', 'read_checkpoint', 'read_context', 'read_history', 'read_record', 'read_related', 'read_sources', 'read_timeline', 'search_records'];

test('stdio exposes only the bundled skills for the granted operations', async t => {
  const root = setup(t);
  const grants = {
    reader: ['--read', 'sample'], writer: ['--write', 'sample'], editor: ['--read', 'sample', '--write', 'sample']
  };
  for (const modern of [false, true]) {
    for (const [role, permissions] of Object.entries(grants)) {
      const client = await attach(root, permissions, modern);
      try { await checkSkills(client, role, modern); }
      finally { await client.close(); }
    }
  }
});

test('the three skill examples work together when the experience precedes the daily conversation import', async t => {
  function example(skill) {
    const file = new URL('../skills/akashic-records-' + skill + '/SKILL.md', import.meta.url);
    const [, block] = readFileSync(file, 'utf8').match(/^```json\r?\n([\s\S]*?)\r?\n```/mu) ?? [];
    assert.ok(block, 'Missing MCP example in ' + skill);
    return JSON.parse(block);
  }
  const note = example('save-experience');
  const batch = example('save-conversation');
  const search = example('search');
  const { scope, source, conversation_id, messages } = batch.arguments;
  const decision = messages.find(message => message.role === 'user');
  const root = setup(t);
  const editor = await attach(root, ['--read', scope, '--write', scope]);
  let reader;
  try {
    reader = await attach(root, ['--read', scope]);
    const saved = await editor.callTool(note);
    const { id } = saved.structuredContent.result;
    const group = { scope, source, conversation_id };
    const checkpoint = async () => (await call(editor, 'read_checkpoint', group)).structuredContent.result.message_id;
    const sources = async () => (await call(reader, 'read_sources', { scope, id })).structuredContent.result;
    await call(editor, 'append_record', { scope, record: {
      record_type: 'source_link', experience_id: id, created_at: note.arguments.record.created_at,
      target: { source, conversation_id, message_id: decision.message_id }
    } });
    assert.equal((await sources())[0].message, null);
    assert.deepEqual((await reader.callTool(search)).structuredContent.result.experiences.map(r => r.id), [id]);
    assert.equal(await checkpoint(), null);
    assert.equal((await editor.callTool(batch)).structuredContent.result.written, messages.length);
    assert.equal(await checkpoint(), messages.at(-1).message_id);
    assert.equal((await editor.callTool(batch)).structuredContent.result.skipped, messages.length);
    const [{ message }] = await sources();
    assert.equal(message.text, decision.text);
    const context = (await call(reader, 'read_context', { scope, id: message.id })).structuredContent.result;
    assert.equal(context.before[0].text, messages[0].text);
  } finally {
    await Promise.all([editor.close(), reader?.close()]);
  }
});

test('actual stdio MCP can append and search, with unauthorized scopes rejected', async t => {
  const client = await attach(setup(t), ['--read', 'sample', '--write', 'sample']);
  try {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(x => x.name).sort(), ['append_messages', 'append_record', ...readTools]);
    const msg = { record_type: 'conversation_message', source: 'fixture', conversation_id: 'test',
      message_id: 'message', sent_at: '2026-02-01T07:15:00Z', role: 'user', text: '青空と風。' };
    const note = { record_type: 'experience', experience_key: 'note', created_at: '2026-02-01T07:20:00Z',
      kind: 'finding', status: 'confirmed', title: '青空', summary: '観察の記録。', project: '空模様', tags: ['晴れ'],
      source: 'editor', device: 'workstation', model: 'demo', origin: 'observation' };
    const a = await call(client, 'append_record', { scope: 'sample', record: msg });
    const b = await call(client, 'append_record', { scope: 'sample', record: note });
    assert.equal(a.isError, undefined);
    assert.equal(b.isError, undefined);
    const id = b.structuredContent.result.id;
    const linked = await call(client, 'append_record', { scope: 'sample', record: {
      record_type: 'source_link', experience_id: id, created_at: note.created_at, target: {
        source: msg.source, conversation_id: msg.conversation_id, message_id: msg.message_id
      }
    }});
    assert.equal(linked.isError, undefined);
    const response = await call(client, 'search_records', { scope: 'sample', query: '青空' });
    assert.equal(response.structuredContent.result.conversations.length, 1);
    assert.equal(response.structuredContent.result.experiences.length, 1);
    const filtered = await call(client, 'search_records', { scope: 'sample', filters: { tag: '晴れ' } });
    assert.equal(filtered.structuredContent.result.experiences[0].project, '空模様');
    assert.deepEqual(filtered.structuredContent.result.conversations, []);
    const provenance = await call(client, 'search_records', { scope: 'sample',
      filters: { source: ['editor', 'other'], evidence_source: 'fixture', model: 'demo' } });
    assert.equal(provenance.structuredContent.result.experiences[0].id, id);
    assert.deepEqual(provenance.structuredContent.result.conversations, []);
    assert.equal((await call(client, 'read_sources', { scope: 'sample', id })).structuredContent.result[0].message.text, msg.text);
    const context = await call(client, 'read_context', { scope: 'sample', id: a.structuredContent.result.id });
    assert.equal(context.structuredContent.result.anchor.text, msg.text);
    const history = await call(client, 'read_history', { scope: 'sample', id });
    assert.equal(history.structuredContent.result.versions[0].sources[0].message.text, msg.text);
    const related = await call(client, 'read_related', { scope: 'sample', id, relation: 'source' });
    assert.equal(related.structuredContent.result.items[0].record.id, a.structuredContent.result.id);
    const timeline = await call(client, 'read_timeline', { scope: 'sample', related_to: id, as_of: '2026-02-01' });
    assert.deepEqual(timeline.structuredContent.result.items.map(x => x.record.id), [a.structuredContent.result.id, id]);
    const correction = await call(client, 'append_record', { scope: 'sample', record: {
      ...note, experience_key: 'next', created_at: '2026-02-02T00:10:00+09:00', supersedes: id, revision_reason: '再観察'
    } });
    const current = correction.structuredContent.result.id;
    const relation = await call(client, 'append_record', { scope: 'sample', record: {
      record_type: 'record_link', from_id: current, to_id: a.structuredContent.result.id, relation: 'related',
      created_at: '2026-02-02T00:12:00+09:00'
    } });
    assert.equal(relation.isError, undefined);
    const previous = await call(client, 'search_records', { scope: 'sample', as_of: '2026-02-01', filters: { tag: '晴れ' } });
    assert.deepEqual(previous.structuredContent.result.experiences.map(row => row.id), [id]);
    const now = await call(client, 'read_history', { scope: 'sample', id: current });
    assert.deepEqual(now.structuredContent.result.versions.map(v => v.sources.length), [1, 0]);
    const earlier = await call(client, 'read_related', { scope: 'sample', id: a.structuredContent.result.id, as_of: '2026-02-01' });
    assert.equal(earlier.structuredContent.result.total, 1);
    for (const name of readTools.filter(n => n.startsWith('read_') && n !== 'read_checkpoint')) {
      const response = await call(client, name, { scope: 'not-allowed', ...(name !== 'read_timeline' && { id }) });
      assert.equal(response.isError, true);
    }
    assert.equal((await call(client, 'search_records', { scope: 'not-allowed', query: '青空' })).isError, true);
  } finally { await client.close(); }
});

test('read-only MCP process on 2026-07-28 does not advertise an append tool', async t => {
  const client = await attach(setup(t), ['--read', 'sample'], true);
  try {
    assert.deepEqual((await client.listTools()).tools.map(x => x.name).sort(), readTools);
  } finally { await client.close(); }
});

test('batch and checkpoint tools use independent permissions over stdio', async t => {
  const root = setup(t);
  const writer = await attach(root, ['--write', 'sample']);
  const key = { scope: 'sample', source: 'example', conversation_id: 'one' };
  const messages = [{ message_id: '1', role: 'user', text: '例', sent_at: '2026-01-01T00:00:00Z' }];
  try {
    assert.deepEqual((await writer.listTools()).tools.map(t => t.name).sort(), ['append_messages', 'append_record']);
    const result = await call(writer, 'append_messages', { ...key, messages, checkpoint: { expected_message_id: null, new_message_id: '1' } });
    assert.deepEqual(result.structuredContent.result, { written: 1, skipped: 0 });
  } finally { await writer.close(); }
  const reader = await attach(root, ['--read', 'sample']);
  try {
    assert.deepEqual((await call(reader, 'read_checkpoint', key)).structuredContent.result, { message_id: '1' });
    assert.equal((await call(reader, 'read_checkpoint', { ...key, scope: 'denied' })).isError, true);
  } finally { await reader.close(); }
});

test('a running MCP discovers new folders, observes PIN changes, and keeps persona grants separate', async t => {
  const root = setup(t, '--folder-access');
  const scope = 'Main_Desk';
  const pin = '00504368', read_pin = '00257041';
  const client = await attach(root, ['--read', '*', '--write', '*']);
  const names = async (args = {}) => (await call(client, 'list_scopes', args)).structuredContent.result.scopes;
  const record = { record_type: 'experience', experience_key: 'demo', source: 'editor',
    kind: 'decision', status: 'confirmed', title: '試験', summary: '作物の記録', created_at: '2026-01-01T00:00:00Z' };
  const write = { scope, pin, record };
  const dir = join(root, 'scopes', scope);
  try {
    assert.deepEqual(await names(), []);
    assert.equal((await call(client, 'append_record', write)).isError, true);
    assert.equal(existsSync(dir), false);
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(dir, 'write-pin.txt'), pin, { mode: 0o600 });
    assert.deepEqual(await names(), [scope]);
    const response = await call(client, 'append_record', write);
    assert.equal(response.structuredContent.result.duplicate, false);
    writeFileSync(join(dir, 'read-pin.txt'), read_pin, { mode: 0o600 });
    assert.deepEqual(await names(), []);
    assert.deepEqual(await names({ read_pins: { [scope]: read_pin } }), [scope]);
    const request = { scope, filters: { source: ['editor', 'mobile'] } };
    for (const wrong of [undefined, pin]) {
      const rejected = await call(client, 'search_records', { ...request, read_pin: wrong });
      assert.equal(rejected.isError, true);
      assert.ok(!JSON.stringify(rejected).includes(pin));
    }
    const result = await call(client, 'search_records', { ...request, read_pin });
    assert.equal(result.structuredContent.result.experiences[0].summary, record.summary);
    assert.ok(!JSON.stringify(result).includes(read_pin));
    const next = join(root, 'scopes', 'NewScope');
    mkdirSync(next, { mode: 0o700 });
    writeFileSync(join(next, 'write-pin.txt'), '01127654', { mode: 0o600 });
    assert.deepEqual(await names(), ['NewScope']);
    const scoped = await attach(root, ['--read', 'NewScope']);
    try {
      assert.equal((await call(scoped, 'search_records', { ...request, read_pin })).isError, true);
      const res = await call(scoped, 'search_records', { ...request, scope: 'NewScope' });
      assert.deepEqual(res.structuredContent.result.experiences, []);
    } finally { await scoped.close(); }
  } finally { await client.close(); }
  const run = (args, input) => JSON.parse(execFileSync(process.execPath, [cli, ...args, '--root', root], { encoding: 'utf8', input }));
  assert.deepEqual(run(['scopes', '--read', '*']).scopes, ['NewScope']);
  const search = run(['search', '--read', scope, '--pin-stdin', '--query', '作物'], read_pin + '\n');
  assert.equal(search.experiences[0].title, '試験');
  assert.equal(run(['recover', '--write', scope, '--pin-stdin'], pin).recovered, false);
  assert.deepEqual(run(['rebuild', '--read', scope, '--pin-stdin'], read_pin)[0].models, []);
});
