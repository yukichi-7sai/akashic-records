import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { scopeSchema } from './schema.mjs';

const grants = z.array(z.union([scopeSchema, z.literal('*')]));
// Legacy metadata is never read or treated as archive content.
const legacyAccessFiles = new Set(['read-pin.txt', 'read_pin.txt', 'write-pin.txt', 'write_pin.txt']);
export const isAccessFile = name => legacyAccessFiles.has(name.toLowerCase());
const denied = () => new Error('Scope is not authorized or unavailable');

function checkOwner(stat) {
  if (typeof process.getuid === 'function' && (stat.uid !== process.getuid() || (stat.mode & 0o022))) throw denied();
}
function directory(path) {
  const stat = lstatSync(path);
  if (!stat.isDirectory() || realpathSync(path) !== path) throw denied();
  checkOwner(stat);
}
// Folder-managed stores and wildcard grants can only use provisioned folders.
export function createAccess({ dataRoot, folderAccess }, { read = [], write = [] } = {}) {
  const root = join(dataRoot, 'scopes');
  const permitted = { read: new Set(grants.parse(read)), write: new Set(grants.parse(write)) };
  function requireAccess(kind, scope) {
    const allowed = permitted[kind];
    if (!scopeSchema.safeParse(scope).success || !(allowed.has(scope) || allowed.has('*'))) throw denied();
    try {
      directory(root);
      const candidates = readdirSync(root).filter(name => name.toLowerCase() === scope.toLowerCase());
      if (!candidates.length && !folderAccess && !allowed.has('*')) return;
      if (candidates.length !== 1 || candidates[0] !== scope) throw denied();
      directory(join(root, scope));
    } catch { throw denied(); }
  }
  function list() {
    if (!permitted.read.size) throw denied();
    directory(root);
    return readdirSync(root).sort().filter(scope => {
      try { requireAccess('read', scope); return true; }
      catch { return false; }
    });
  }
  return {
    readable: Boolean(permitted.read.size), writable: Boolean(permitted.write.size), list,
    read: scope => requireAccess('read', scope),
    write: scope => requireAccess('write', scope)
  };
}
