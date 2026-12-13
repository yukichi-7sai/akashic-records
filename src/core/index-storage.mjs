import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const marker = '.akashic-index-root-v1';
const markerValue = 'akashic-records derived index v1\n';
const databaseName = 'embeddings-v1.sqlite';
const sqliteFiles = ['', '-wal', '-shm', '-journal'].map(suffix => databaseName + suffix);
const allowed = new Set([marker, ...sqliteFiles]);
const rawMarkers = ['.akashic-records-dev', '.akashic-legacy-staging'];

function inspection(p) {
  try { return lstatSync(p); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function realDirectory(p) {
  const st = inspection(p);
  if (!st?.isDirectory() || realpathSync(p) !== p) throw new Error('Index root requires physical directories (symbolic links are not allowed)');
  return st;
}
function sameDirectory(a, b) { return a?.dev === b?.dev && a?.ino === b?.ino; }
function inside(parent, child) {
  const delta = relative(parent, child);
  return delta === '' || (delta !== '..' && !delta.startsWith('..' + sep) && !isAbsolute(delta));
}
function ancestors(path) {
  const out = [];
  for (let at = path;; at = dirname(at)) {
    out.push(at);
    if (at === dirname(at)) return out;
  }
}
function validateAside(dataRoot, desired) {
  // Check physical ancestors too: case variants can resolve to the same
  // directory on a case-insensitive file system without a symlink.
  if (inside(dataRoot, desired) || inside(desired, dataRoot)) throw new Error('Index root and original data must be separate');
  const source = realDirectory(dataRoot);
  const parents = ancestors(dirname(desired));
  for (const p of parents) {
    const st = realDirectory(p);
    if (sameDirectory(source, st) || rawMarkers.some(name => inspection(join(p, name)))) {
      throw new Error('Index root is inside an original or staged record store');
    }
  }
  const existing = inspection(desired);
  if (existing) {
    realDirectory(desired);
    if (ancestors(dataRoot).some(p => sameDirectory(existing, inspection(p))) || rawMarkers.some(name => inspection(join(desired, name)))) {
      throw new Error('Index root and original data must be separate');
    }
  }
  return existing;
}
function verifyRegular(path) {
  const st = inspection(path);
  if (st && (!st.isFile() || st.nlink !== 1)) throw new Error('Index files must be regular, unlinked files');
  return st;
}
function checkMarker(dir) {
  const path = join(dir, marker);
  const st = verifyRegular(path);
  if (!st) return false;
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const current = fstatSync(fd);
    if (!current.isFile() || current.nlink !== 1 || current.dev !== st.dev || current.ino !== st.ino || current.size !== markerValue.length ||
        readFileSync(fd, 'utf8') !== markerValue) {
      throw new Error('Invalid derived index directory marker');
    }
    return true;
  } finally { closeSync(fd); }
}
function verifyPrivate(dir) {
  const st = realDirectory(dir);
  if (typeof process.getuid === 'function' && (st.uid !== process.getuid() || (st.mode & 0o077))) {
    throw new Error('External index root must be owned by the current user and private (0700)');
  }
}
export function derivedPath(dataRoot, { indexRoot, prepare }) {
  const standalone = indexRoot !== undefined;
  let dir;
  if (standalone) {
    if (typeof indexRoot !== 'string' || !isAbsolute(indexRoot)) throw new Error('External index root must be an absolute physical path');
    dir = resolve(indexRoot);
    const existing = validateAside(dataRoot, dir);
    if (!existing && prepare) {
      try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    }
    if (existing || prepare) {
      // No file or marker is created until overlap and link checks succeed.
      validateAside(dataRoot, dir);
      verifyPrivate(dir);
      const files = readdirSync(dir);
      if (files.some(file => !allowed.has(file)) || (!checkMarker(dir) && files.length)) {
        throw new Error('External index root must be empty or initialized by this application');
      }
      if (prepare && !checkMarker(dir)) {
        try {
          writeFileSync(join(dir, marker), markerValue, { mode: 0o600, flag: 'wx' });
        } catch (e) { if (e.code !== 'EEXIST') throw e; checkMarker(dir); }
      }
    }
  } else {
    dir = join(dataRoot, 'derived');
    if (prepare) {
      try { mkdirSync(dir, { mode: 0o700 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      realDirectory(dir);
    }
  }
  for (const filename of sqliteFiles) verifyRegular(join(dir, filename));
  return join(dir, databaseName);
}
