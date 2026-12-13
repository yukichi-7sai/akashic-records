import {
  constants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readSync, readdirSync, renameSync, rmdirSync, unlinkSync, writeFileSync
} from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { digest, idSchema, key, parseRow, scopeSchema } from './schema.mjs';
import { isAccessFile } from './access.mjs';

export const monthFile = /^\d{4}-(?:0[1-9]|1[0-2])\.jsonl$/u;
export const checkpointFile = '.checkpoints.jsonl';
export const checkpointRow = z.strictObject({
  scope: scopeSchema, source: key, conversation_id: key, expected_message_id: key.nullable(),
  new_message_id: key, batch_hash: idSchema
});
const journal = '.pending';
const local = digest(hostname());
const noFollow = (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

function stat(path) {
  try { return lstatSync(path, { bigint: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
function regular(path) {
  const s = stat(path);
  if (s && (!s.isFile() || s.nlink !== 1n)) throw new Error('Expected an unlinked regular file');
  return s;
}
function openRegular(path, flags) {
  const before = regular(path);
  const fd = openSync(path, flags | noFollow, 0o600);
  const s = fstatSync(fd, { bigint: true });
  if (!s.isFile() || s.nlink !== 1n || (before && (s.dev !== before.dev || s.ino !== before.ino))) {
    closeSync(fd);
    throw new Error('File changed during open');
  }
  return fd;
}
export function privateRead(path) {
  const fd = openRegular(path, constants.O_RDONLY);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(fd)); }
  finally { closeSync(fd); }
}
export function syncDirectory(dir) {
  if (process.platform === 'win32') return;
  const fd = openSync(dir, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// An exclusive directory serializes local writers. A unique owner name makes
// takeover of a dead process an atomic rename of that exact owner's file.
export function withWriter(dir, operation, { abandoned = false } = {}) {
  const lock = join(dir, '.write-lock');
  const owner = join(lock, 'owner-' + local + '-' + process.pid + '-' + randomUUID());
  let acquired = false;
  try { mkdirSync(lock, { mode: 0o700 }); }
  catch (e) {
    if (e.code !== 'EEXIST' || !stat(lock)?.isDirectory()) throw e;
    const files = readdirSync(lock);
    if (!files.length && abandoned) {
      // Explicit offline recovery only, e.g. an ownerless v1 lock.
      rmdirSync(lock);
      mkdirSync(lock, { mode: 0o700 });
    } else {
      const old = files.length === 1 && /^owner-([a-f0-9]{64})-(\d+)-[a-f0-9-]{36}$/u.exec(files[0]);
      if (!old || old[1] !== local) throw new Error('Cannot verify lock owner');
      try { process.kill(Number(old[2]), 0); throw new Error('Writer is active'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
      const previous = join(lock, old[0]);
      regular(previous);
      renameSync(previous, owner);
      acquired = true;
    }
  }
  if (!acquired) writeFileSync(owner, '', { flag: 'wx', mode: 0o600 });
  try { return operation(); }
  finally { unlinkSync(owner); rmdirSync(lock); }
}

// A cache is valid only for the same regular files, identities, sizes and times.
export function manifest(dir) {
  if (stat(join(dir, journal))) throw new Error('Pending append needs recovery');
  const files = new Map();
  for (const name of readdirSync(dir).sort()) {
    if (isAccessFile(name) || (name.startsWith('.') && name !== checkpointFile)) continue;
    if (!monthFile.test(name) && name !== checkpointFile) throw new Error('Unexpected file in record scope');
    const s = regular(join(dir, name));
    if (!s || s.size > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Invalid file size');
    files.set(name, { size: Number(s.size), stamp: [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':') });
  }
  if (stat(join(dir, journal))) throw new Error('Pending append needs recovery');
  return { files, version: digest(JSON.stringify([...files])) };
}

const segment = z.strictObject({
  name: z.union([z.string().regex(monthFile), z.literal(checkpointFile)]),
  start: z.int().nonnegative(), data: z.string().min(1).endsWith('\n')
});
const transaction = z.strictObject({ scope: scopeSchema, segments: z.array(segment).min(1).max(501) });

function finish(dir, segments) {
  for (const { name, start, data } of segments) {
    const path = join(dir, name);
    const bytes = Buffer.from(data);
    const fd = openRegular(path, constants.O_RDWR | constants.O_APPEND | (start ? 0 : constants.O_CREAT));
    try {
      // Replaying an interrupted transaction can only fill in a matching prefix.
      const present = fstatSync(fd).size - start;
      if (present < 0 || present > bytes.length) throw new Error('Unexpected append position');
      if (present) {
        const prefix = Buffer.alloc(present);
        if (readSync(fd, prefix, 0, present, start) !== present ||
            !prefix.equals(bytes.subarray(0, present))) throw new Error('Conflicting partial append');
      }
      if (present < bytes.length) writeFileSync(fd, bytes.subarray(present));
      fsyncSync(fd);
    } finally { closeSync(fd); }
  }
  syncDirectory(dir);
  unlinkSync(join(dir, journal));
  syncDirectory(dir);
}

export function recoverPending(dir, scope) {
  const path = join(dir, journal);
  if (!regular(path)) return false;
  const { payload, hash } = JSON.parse(privateRead(path));
  if (digest(JSON.stringify(payload)) !== hash) throw new Error('Invalid append journal');
  const tx = transaction.parse(payload);
  if (tx.scope !== scope) throw new Error('Journal scope mismatch');
  const seen = new Set();
  for (const { name, data } of tx.segments) {
    if (seen.has(name) || seen.has(checkpointFile)) throw new Error('Invalid journal order');
    seen.add(name);
    for (const line of data.slice(0, -1).split('\n')) {
      const value = JSON.parse(line);
      if (name !== checkpointFile) parseRow(value, scope, name.slice(0, 7));
      else if (checkpointRow.parse(value).scope !== scope) throw new Error('Checkpoint scope mismatch');
    }
  }
  finish(dir, tx.segments);
  return true;
}

export function commitSegments(dir, scope, files, additions) {
  const segments = [...additions].map(([name, data]) => ({ name, start: files.get(name)?.size ?? 0, data }));
  const payload = { scope, segments };
  const temp = join(dir, '.append-' + randomUUID());
  const fd = openSync(temp, 'wx', 0o600);
  try {
    try {
      writeFileSync(fd, JSON.stringify({ payload, hash: digest(JSON.stringify(payload)) }));
      fsyncSync(fd);
    } finally { closeSync(fd); }
    renameSync(temp, join(dir, journal));
  } finally { if (stat(temp)) unlinkSync(temp); }
  syncDirectory(dir);
  finish(dir, segments);
}
