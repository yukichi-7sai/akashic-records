import { constants, closeSync, existsSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { makeRow, monthOf, parseRow, scopeSchema } from './schema.mjs';

const marker = '.akashic-records-dev';
const signature = 'akashic-records development store v1\n';
const monthFile = /^\d{4}-(?:0[1-9]|1[0-2])\.jsonl$/u;

function directory(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('Expected a real directory');
}
function privateRead(path) {
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    if (!fstatSync(fd).isFile()) throw new Error('Expected a regular file');
    return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd));
  } finally { closeSync(fd); }
}
export function initializeStore(location) {
  const path = resolve(location);
  const root = join(realpathSync(dirname(path)), basename(path));
  // Intentionally refuse all preexisting paths, even empty directories.
  mkdirSync(root, { mode: 0o700 });
  writeFileSync(join(root, marker), signature, { mode: 0o600, flag: 'wx' });
  mkdirSync(join(root, 'scopes'), { mode: 0o700 });
  return root;
}
function verifyRelations(rows) {
  const replaced = new Set();
  for (const r of rows.values()) {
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
function syncDirectory(dir) {
  if (process.platform === 'win32') return;
  const fd = openSync(dir, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
export function openStore(location) {
  const chosen = resolve(location);
  directory(chosen);
  const root = realpathSync(chosen);
  if (privateRead(join(root, marker)) !== signature) throw new Error('Not an isolated development store');
  const scopes = join(root, 'scopes');
  directory(scopes);
  function readAt(dir, scope) {
    const rows = new Map(), files = new Map();
    for (const name of readdirSync(dir).filter(name => !name.startsWith('.')).sort()) {
      if (!monthFile.test(name)) throw new Error('Unexpected file in record scope');
      const body = privateRead(join(dir, name));
      if (body && !body.endsWith('\n')) throw new Error('Incomplete JSONL record');
      files.set(name, body);
      if (!body) continue;
      for (const line of body.slice(0, -1).split('\n')) {
        const row = parseRow(JSON.parse(line), scope, name.slice(0, 7));
        if (rows.has(row.id)) throw new Error('Duplicate record identity');
        rows.set(row.id, row);
      }
    }
    return { rows, files, replaced: verifyRelations(rows) };
  }
  function scopePath(scope, create = false) {
    const path = join(scopes, scopeSchema.parse(scope));
    if (create) {
      try { mkdirSync(path, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    try { directory(path); } catch (e) { if (!create && e.code === 'ENOENT') return null; throw e; }
    return path;
  }
  function snapshot(scope) {
    const dir = scopePath(scope);
    return dir ? readAt(dir, scope) : { rows: new Map(), replaced: new Set(), files: new Map() };
  }
  function append(scope, input) {
    const row = makeRow(scope, input);
    const dir = scopePath(scope, true);
    const lock = join(dir, '.write-lock');
    // Directory creation is exclusive, including across separate processes.
    mkdirSync(lock, { mode: 0o700 });
    try {
      const { rows, files } = readAt(dir, scope);
      const existing = rows.get(row.id);
      if (existing) {
        if (JSON.stringify(existing) !== JSON.stringify(row)) throw new Error('Record identity already exists with different content');
        return { row: existing, duplicate: true };
      }
      rows.set(row.id, row);
      verifyRelations(rows);
      const name = monthOf(row.sent_at ?? row.created_at) + '.jsonl';
      const temp = join(dir, '.append-' + randomUUID());
      try {
        const fd = openSync(temp, 'wx', 0o600);
        try {
          writeFileSync(fd, (files.get(name) ?? '') + JSON.stringify(row) + '\n');
          fsyncSync(fd);
        } finally { closeSync(fd); }
        renameSync(temp, join(dir, name));
        syncDirectory(dir);
      } finally { if (existsSync(temp)) unlinkSync(temp); }
      return { row, duplicate: false };
    } finally { rmdirSync(lock); }
  }
  return { dataRoot: root, snapshot, append };
}
