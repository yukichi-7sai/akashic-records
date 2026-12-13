import { lstatSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { digest, makeRow, messageId, monthOf, parseRow, scopeSchema } from './schema.mjs';
import { batchInput } from './contracts.mjs';
import {
  checkpointFile, checkpointRow, commitSegments, manifest, privateRead, recoverPending, syncDirectory, withWriter
} from './journal.mjs';

const marker = '.akashic-records-dev';
const signature = 'akashic-records development store v1\n';
const folderSignature = 'akashic-records folder access v1\n';
function directory(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Expected a real directory');
}
export function initializeStore(location, { folderAccess = false } = {}) {
  const path = resolve(location);
  const root = join(realpathSync(dirname(path)), basename(path));
  // Intentionally refuse all preexisting paths, even empty directories.
  mkdirSync(root, { mode: 0o700 });
  writeFileSync(join(root, marker), folderAccess ? folderSignature : signature, { mode: 0o600, flag: 'wx' });
  mkdirSync(join(root, 'scopes'), { mode: 0o700 });
  return root;
}
function verifyRelations(rows) {
  const replaced = new Set();
  for (const r of rows.values()) {
    if (r.record_type === 'record_link') {
      const endpoint = id => ['experience', 'conversation_message'].includes(rows.get(id)?.record_type);
      if (r.from_id === r.to_id || !endpoint(r.from_id) || !endpoint(r.to_id)) {
        throw new Error('Expected two distinct records in this scope');
      }
    }
    if (r.record_type === 'source_link' && rows.get(r.experience_id)?.record_type !== 'experience') {
      throw new Error('Source link has no experience in this scope');
    }
    if (r.record_type !== 'experience' || !r.supersedes) continue;
    if (r.supersedes === r.id || rows.get(r.supersedes)?.record_type !== 'experience' || replaced.has(r.supersedes)) {
      throw new Error('Invalid experience revision');
    }
    replaced.add(r.supersedes);
  }
  const done = new Set();
  for (const r of rows.values()) {
    const visiting = new Set();
    for (let next = r; next?.supersedes && !done.has(next.id); next = rows.get(next.supersedes)) {
      if (visiting.has(next.id)) throw new Error('Cyclic experience revisions');
      visiting.add(next.id);
    }
    for (const id of visiting) done.add(id);
  }
  return replaced;
}
const conversationKey = ({ source, conversation_id }) => JSON.stringify([source, conversation_id]);

function verifyProgress(previous, records) {
  for (const row of records) {
    if (previous) {
      const backwards = previous.sequence !== undefined && row.sequence !== undefined
        ? row.sequence <= previous.sequence : Date.parse(row.sent_at) < Date.parse(previous.sent_at);
      if (row.message_id === previous.message_id || backwards) throw new Error('Checkpoint cannot move backwards');
    }
    previous = row;
  }
}

function readAt(dir, scope, before = manifest(dir)) {
  const rows = new Map(), files = new Map(), checkpoints = new Map();
  for (const name of before.files.keys()) {
    const body = privateRead(join(dir, name));
    if (body && !body.endsWith('\n')) throw new Error('Incomplete JSONL record');
    if (name !== checkpointFile) files.set(name, body);
    if (!body) continue;
    for (const line of body.slice(0, -1).split('\n')) {
      const value = JSON.parse(line);
      if (name === checkpointFile) {
        const cp = checkpointRow.parse(value);
        const key = conversationKey(cp);
        if (cp.scope !== scope || (checkpoints.get(key)?.new_message_id ?? null) !== cp.expected_message_id) {
          throw new Error('Inconsistent checkpoint chain');
        }
        checkpoints.set(key, cp);
      } else {
        const row = parseRow(value, scope, name.slice(0, 7));
        if (rows.has(row.id)) throw new Error('Duplicate record identity');
        rows.set(row.id, row);
      }
    }
  }
  for (const cp of checkpoints.values()) {
    if (!rows.has(messageId(scope, { ...cp, message_id: cp.new_message_id }))) throw new Error('Checkpoint has no message');
  }
  if (before.version !== manifest(dir).version) throw new Error('Records changed during read');
  return { rows, files, checkpoints, replaced: verifyRelations(rows), version: before.version };
}

export function openStore(location) {
  const chosen = resolve(location);
  directory(chosen);
  const root = realpathSync(chosen);
  const value = privateRead(join(root, marker));
  const folderAccess = value === folderSignature;
  if (!folderAccess && value !== signature) throw new Error('Not an initialized record store');
  const scopes = join(root, 'scopes');
  directory(scopes);
  function scopePath(scope, create = false) {
    const path = join(scopes, scopeSchema.parse(scope));
    if (create && !folderAccess) {
      try { mkdirSync(path, { mode: 0o700 }); syncDirectory(scopes); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    try { directory(path); } catch (e) { if (!create && e.code === 'ENOENT') return null; throw e; }
    return path;
  }
  function snapshot(scope) {
    const dir = scopePath(scope);
    return dir ? readAt(dir, scope) : { rows: new Map(), replaced: new Set(), files: new Map(), checkpoints: new Map() };
  }
  function current(scope, snapshot) {
    const dir = scopePath(scope);
    return (dir ? manifest(dir).version : undefined) === snapshot.version;
  }
  // Reconstructible ID lookup for a long-lived writer. Never cache returned read
  // snapshots or trust this cache after another writer or an external edit.
  const writers = new Map();
  function commit(scope, records, checkpoint, authorize) {
    const dir = scopePath(scope, true);
    return withWriter(dir, () => {
      authorize();
      recoverPending(dir, scope);
      const state = manifest(dir);
      let writer = writers.get(scope);
      if (!writer || state.version !== writer.version) {
        const { rows, checkpoints } = readAt(dir, scope, state);
        writer = { rows, checkpoints, version: state.version };
        writers.set(scope, writer);
      }
      const { rows, checkpoints } = writer;
      const additions = new Map();
      const fresh = [];
      const seen = new Set();
      for (const row of records) {
        if (seen.has(row.id)) throw new Error('Repeated identity in batch');
        seen.add(row.id);
        const existing = rows.get(row.id);
        if (existing) {
          if (JSON.stringify(existing) !== JSON.stringify(row)) throw new Error('Record identity already exists with different content');
          continue;
        }
        fresh.push(row);
        const name = monthOf(row.sent_at ?? row.created_at) + '.jsonl';
        additions.set(name, (additions.get(name) ?? '') + JSON.stringify(row) + '\n');
      }
      if (fresh.some(row => row.record_type !== 'conversation_message')) {
        const proposed = new Map(rows);
        for (const row of fresh) proposed.set(row.id, row);
        verifyRelations(proposed);
      }
      if (checkpoint) {
        const last = records.at(-1);
        const previous = checkpoints.get(conversationKey(last));
        if (last.message_id !== checkpoint.new_message_id) throw new Error('Checkpoint must be the last message');
        const change = { scope, source: last.source, conversation_id: last.conversation_id,
          ...checkpoint, batch_hash: digest(JSON.stringify(records)) };
        if (previous?.new_message_id === checkpoint.new_message_id) {
          if (previous.batch_hash !== change.batch_hash || previous.expected_message_id !== change.expected_message_id || fresh.length) {
            throw new Error('Different checkpoint replay');
          }
        } else {
          if ((previous?.new_message_id ?? null) !== checkpoint.expected_message_id) throw new Error('Checkpoint conflict');
          const prior = previous && rows.get(messageId(scope, { ...previous, message_id: previous.new_message_id }));
          verifyProgress(prior, records);
          // This is always the last segment, after all month files are durable.
          additions.set(checkpointFile, JSON.stringify(change) + '\n');
        }
      }
      if (additions.size) {
        authorize();
        writers.delete(scope);
        commitSegments(dir, scope, state.files, additions);
        for (const row of fresh) rows.set(row.id, row);
        if (additions.has(checkpointFile)) checkpoints.set(conversationKey(records.at(-1)), JSON.parse(additions.get(checkpointFile)));
        writer.version = manifest(dir).version;
        writers.set(scope, writer);
      }
      return { written: fresh.length, skipped: records.length - fresh.length };
    });
  }
  function append(scope, input, authorize = () => {}) {
    const row = makeRow(scope, input);
    const { skipped } = commit(scope, [row], undefined, authorize);
    return { row: structuredClone(row), duplicate: Boolean(skipped) };
  }
  function appendMessages(input, authorize = () => {}) {
    const { scope, source, conversation_id, messages, checkpoint } = batchInput.parse(input);
    const records = messages.map(m => makeRow(scope, { record_type: 'conversation_message', source, conversation_id, ...m }));
    return commit(scope, records, checkpoint, authorize);
  }
  function checkpoint(input) {
    return snapshot(input.scope).checkpoints.get(conversationKey(input))?.new_message_id ?? null;
  }
  function recover(scope, options) {
    const dir = scopePath(scope);
    if (!dir) throw new Error('Unknown scope');
    return withWriter(dir, () => {
      writers.delete(scope);
      const recovered = recoverPending(dir, scope);
      readAt(dir, scope);
      return { recovered };
    }, options);
  }
  return { dataRoot: root, folderAccess, snapshot, current, append, appendMessages, checkpoint, recover };
}
