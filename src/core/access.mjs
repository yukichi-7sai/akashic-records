import {
  closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync
} from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { scopeSchema } from './schema.mjs';

const grants = z.array(z.union([scopeSchema, z.literal('*')]));
const names = { read: ['read-pin.txt', 'read_pin.txt'], write: ['write-pin.txt', 'write_pin.txt'] };
const files = new Set([...names.read, ...names.write]);
export const isAccessFile = name => files.has(name);
const denied = () => new Error('Scope is not authorized or unavailable');

function checkOwner(stat) {
  if (typeof process.getuid === 'function' && (stat.uid !== process.getuid() || (stat.mode & 0o022))) throw denied();
}
function directory(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || realpathSync(path) !== path) throw denied();
  checkOwner(stat);
}
function readPin(path) {
  const before = lstatSync(path);
  checkOwner(before);
  if (!before.isFile() || before.nlink !== 1 || before.size > 64) throw denied();
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const current = fstatSync(fd);
    checkOwner(current);
    if (!current.isFile() || current.nlink !== 1 || current.size > 64 ||
        current.dev !== before.dev || current.ino !== before.ino) throw denied();
    const value = readFileSync(fd, 'utf8').trim();
    if (!/^\d{6,12}$/u.test(value)) throw denied();
    return value;
  } finally { closeSync(fd); }
}
function matches(expected, supplied) {
  if (expected === undefined) return supplied === undefined;
  if (typeof supplied !== 'string' || !/^\d{6,12}$/u.test(supplied)) return false;
  return supplied.length === expected.length && timingSafeEqual(Buffer.from(expected), Buffer.from(supplied));
}

function folderPolicy(root, scope, required) {
  directory(root);
  const candidates = readdirSync(root).filter(name => name.toLowerCase() === scope.toLowerCase());
  if (!candidates.length && !required) return {};
  if (candidates.length !== 1 || candidates[0] !== scope) throw denied();
  const dir = join(root, scope);
  directory(dir);
  const entries = readdirSync(dir);
  const policy = {};
  for (const [kind, accepted] of Object.entries(names)) {
    const hits = entries.filter(name => accepted.includes(name.toLowerCase()));
    // Never interpret a broken, duplicated, or incorrectly cased read PIN as
    // an unprotected folder, even on a case-insensitive volume.
    if (hits.length > 1 || (hits.length && !accepted.includes(hits[0]))) throw denied();
    if (hits.length) policy[kind] = readPin(join(dir, hits[0]));
  }
  if ((required || policy.read !== undefined) && policy.write === undefined) throw denied();
  return policy;
}

// Grants come from the host, not tool arguments. A wildcard can only access
// existing provisioned folders and never creates a folder from a user input.
export function createAccess({ dataRoot, folderAccess }, { read = [], write = [] } = {}) {
  const root = join(dataRoot, 'scopes');
  const permitted = { read: new Set(grants.parse(read)), write: new Set(grants.parse(write)) };
  function requireAccess(kind, scope, pin) {
    const allowed = permitted[kind];
    if (!scopeSchema.safeParse(scope).success || !(allowed.has(scope) || allowed.has('*'))) throw denied();
    let policy;
    try { policy = folderPolicy(root, scope, folderAccess || allowed.has('*')); }
    catch { throw denied(); }
    if (!matches(policy[kind], pin)) throw denied();
  }
  function list(readPins = {}) {
    if (!permitted.read.size) throw denied();
    const pins = new Map(Object.entries(readPins));
    for (const [scope, pin] of pins) requireAccess('read', scope, pin);
    directory(root);
    return readdirSync(root).sort().filter(scope => {
      try { requireAccess('read', scope, pins.get(scope)); return true; }
      catch { return false; }
    });
  }
  return {
    readable: Boolean(permitted.read.size), writable: Boolean(permitted.write.size), list,
    read: (scope, pin) => requireAccess('read', scope, pin),
    write: (scope, pin) => requireAccess('write', scope, pin)
  };
}
