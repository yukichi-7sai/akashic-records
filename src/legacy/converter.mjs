import { constants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { digest, idSchema, makeRow, monthOf, scopeSchema } from '../core/schema.mjs';
import { initializeStore, openStore } from '../core/store.mjs';

export const migrationVersion = 3;
const stageMarker = '.akashic-legacy-staging';
const lexical = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const stageSignature = 'akashic-records staged legacy JSONL v1\n';
const outputMarker = '.akashic-records-dev';
const receiptName = '.akashic-legacy-receipt.json';
const monthFile = /^\d{4}-(?:0[1-9]|1[0-2])\.jsonl$/u;
const sourceSegment = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u;
const maxBytes = 256 * 1024 * 1024;

class LegacyImportError extends Error {}
export { LegacyImportError };
const fail = message => { throw new LegacyImportError(message); };
const cleanText = max => z.string().trim().min(1).max(max).refine(s => !s.includes('\0'));
const timestamp = z.iso.datetime({ offset: true }).refine(v => Number.isFinite(Date.parse(v)));
const legacyKey = z.string().min(1).max(512).regex(/^[^\u0000-\u001f\u007f]+$/u);
const oldMessage = z.strictObject({
  message_id: legacyKey, role: z.enum(['user', 'assistant']), sent_at: timestamp, text: z.string().max(1_000_000),
  schema_version: z.literal(1), source: legacyKey, conversation_id: legacyKey
});
// The field order matches the old content ID input exactly.
const legacyExperience = z.strictObject({
  title: cleanText(160), kind: z.enum(['decision', 'finding', 'experiment', 'hypothesis', 'issue']),
  status: z.enum(['confirmed', 'tentative', 'open', 'resolved']), summary: cleanText(3000), rationale: cleanText(3000).optional(),
  observations: z.array(cleanText(1000)).max(12).default([]), attempts: z.array(cleanText(1000)).max(12).default([]),
  uncertainties: z.array(cleanText(1000)).max(12).default([]), tags: z.array(cleanText(80)).max(16).default([]),
  project: cleanText(160).optional(), sources: z.array(cleanText(1000)).max(12).default([]), supersedes: idSchema.optional()
});
const oldExperience = legacyExperience.extend({
  schema_version: z.literal(1), id: idSchema, created_at: z.iso.datetime()
});

function localPath(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) fail('An absolute physical path is required');
  return resolve(path);
}
function directDirectory(path) {
  try {
    if (!lstatSync(path).isDirectory() || realpathSync(path) !== path) fail('Directory aliases and symbolic links are not allowed');
  } catch (e) {
    if (e instanceof LegacyImportError) throw e;
    fail('A physical directory could not be verified');
  }
}
function nested(parent, child) {
  const delta = relative(parent, child);
  return delta === '' || (!delta.split(/[\\/]/u).includes('..') && !isAbsolute(delta));
}
function inspection(path) {
  try { return lstatSync(path); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function readFile(path, budget, maximum = maxBytes) {
  const info = inspection(path);
  if (!info?.isFile() || info.nlink !== 1) fail('A selected file is absent, linked, or not a regular file');
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || before.ino !== info.ino || before.dev !== info.dev) fail('A staged file changed during inspection');
    if (before.size > maximum) fail('A staged or generated file exceeds its size limit');
    if (budget) {
      budget.bytes += before.size;
      if (budget.bytes > maxBytes) fail('Selected staged JSONL exceeds the 256 MiB import limit');
    }
    const data = readFileSync(fd);
    const after = fstatSync(fd);
    if (data.length !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) fail('A staged file changed while reading');
    return data;
  } finally { closeSync(fd); }
}
export function prepareLegacyStage(path) {
  const root = localPath(path);
  directDirectory(dirname(root));
  if (inspection(root)) fail('Staging must be a new directory');
  mkdirSync(root, { mode: 0o700 });
  writeFileSync(join(root, stageMarker), stageSignature, { mode: 0o600, flag: 'wx', flush: true });
  return root;
}
function stageSource(root, path) {
  if (typeof path !== 'string') fail('A staged source directory is required');
  const parts = path.split('/');
  if (!parts.every(p => sourceSegment.test(p))) fail('Use a relative child directory of the prepared stage');
  let dir = root;
  for (const part of parts) {
    dir = join(dir, part);
    directDirectory(dir);
  }
  if (!nested(root, dir) || dir === root) fail('Source must be inside the prepared stage');
  return dir;
}
function messageInput(old) {
  const { schema_version: _version, ...record } = old;
  return { record_type: 'conversation_message', ...record };
}
function experienceInput(old, mapped) {
  const { schema_version: _version, id, supersedes, sources, project, tags, ...record } = old;
  return {
    record_type: 'experience', experience_key: 'legacy:' + id, ...record, project, tags, origin: 'import',
    legacy: { id, supersedes, project, tags, unresolved_sources: sources },
    ...(supersedes && mapped ? { supersedes: mapped } : {})
  };
}
function followRevisions(items, scope) {
  const map = new Map(items.map(old => [old.id, makeRow(scope, experienceInput(old)).id]));
  const edges = new Map(), replaced = new Set();
  for (const old of items) if (old.supersedes) {
    if (!map.has(old.supersedes) || replaced.has(old.supersedes) || old.supersedes === old.id) fail('A legacy experience revision is invalid or outside its selected scope');
    edges.set(old.id, old.supersedes); replaced.add(old.supersedes);
  }
  const visited = new Set();
  for (const id of map.keys()) {
    const path = new Set();
    for (let at = id; edges.has(at) && !visited.has(at); at = edges.get(at)) {
      if (path.has(at)) fail('Cyclic legacy experience revisions');
      path.add(at);
    }
    for (const step of path) visited.add(step);
  }
  return items.map(old => makeRow(scope, experienceInput(old, map.get(old.supersedes))));
}
function publishedFingerprint(files) {
  return digest(JSON.stringify([...files.entries()].sort(([a], [b]) => lexical(a, b)).map(([path, text]) => [path, digest(text)])));
}
function convert(inputRoot, selections, folderAccess) {
  const seenDirectories = new Set(), sourceHashes = [], outputLines = new Map();
  const spellings = new Map();
  const ids = new Set(), byScope = new Map(), budget = { bytes: 0 };
  const counts = { selected_sources: selections.length, jsonl_files: 0, conversations: 0, experiences: 0, unresolved_sources: 0 };
  const put = (scope, row) => {
    if (ids.has(row.id)) fail('Duplicate legacy record identity within a destination scope');
    ids.add(row.id);
    const path = scope + '/' + monthOf(row.sent_at ?? row.created_at) + '.jsonl';
    if (!outputLines.has(path)) outputLines.set(path, []);
    outputLines.get(path).push(JSON.stringify(row) + '\n');
  };
  for (const entry of selections) {
    const { kind, scope, directory, source } = entry;
    if (!['conversation', 'experience'].includes(kind)) fail('Unknown legacy source kind');
    if (!scopeSchema.safeParse(scope).success) fail('Invalid destination scope');
    if (source !== undefined && (kind !== 'experience' || !legacyKey.safeParse(source).success)) {
      fail('A source override is only valid for legacy experiences');
    }
    const folded = scope.toLowerCase();
    if (spellings.has(folded) && spellings.get(folded) !== scope) fail('Conflicting destination scope spelling');
    spellings.set(folded, scope);
    const dir = stageSource(inputRoot, directory);
    const stat = lstatSync(dir);
    const dirKey = stat.dev + ':' + stat.ino;
    if (seenDirectories.has(dirKey)) fail('The same physical source directory was selected more than once');
    seenDirectories.add(dirKey);
    const children = readdirSync(dir);
    if (children.some(name => name.endsWith('.jsonl') && !monthFile.test(name))) fail('A selected source has an invalid month filename');
    const names = children.filter(name => monthFile.test(name)).sort();
    if (!names.length) fail('A selected source has no month JSONL files');
    for (const name of names) {
      const bytes = readFile(join(dir, name), budget);
      sourceHashes.push([kind, scope, source ?? null, directory, name, digest(bytes)]);
      counts.jsonl_files++;
      let raw;
      try { raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
      catch { fail('A staged file contains invalid UTF-8'); }
      if (raw && !raw.endsWith('\n')) fail('A staged JSONL file has an incomplete final line');
      if (!raw) continue;
      for (const [line, value] of raw.slice(0, -1).split('\n').entries()) {
        try {
          const input = JSON.parse(value);
          if (kind === 'conversation') {
            const old = oldMessage.parse(input);
            if (monthOf(old.sent_at) !== name.slice(0, 7)) throw Error();
            put(scope, makeRow(scope, messageInput(old)));
            counts.conversations++;
          } else {
            const old = oldExperience.parse(input);
            const { id, created_at, schema_version: _version, ...record } = old;
            if (digest(JSON.stringify(record)) !== id || monthOf(created_at) !== name.slice(0, 7)) throw Error();
            // Normalized defaults are part of the original content ID. Do not
            // silently trim, repair or fill missing durable source values.
            if (Object.keys(old).some(k => JSON.stringify(old[k]) !== JSON.stringify(input[k]))) throw Error();
            if (!byScope.has(scope)) byScope.set(scope, []);
            // Attach known provenance only after validating the legacy digest.
            byScope.get(scope).push(source === undefined ? old : { ...old, source });
            counts.experiences++;
            counts.unresolved_sources += old.sources.length;
          }
        } catch (e) {
          if (e instanceof LegacyImportError) throw e;
          fail('Malformed legacy record at month ' + name.slice(0, 7) + ', line ' + (line + 1));
        }
      }
    }
  }
  for (const [scope, items] of byScope) {
    if (new Set(items.map(old => old.id)).size !== items.length) fail('Duplicate legacy experience ID within a destination scope');
    for (const row of followRevisions(items, scope)) put(scope, row);
  }
  const files = new Map([...outputLines.entries()].map(([name, lines]) => [name, lines.join('')]));
  const report = {
    migration_version: migrationVersion,
    folder_access: folderAccess,
    source_sha256: digest(JSON.stringify(sourceHashes)),
    output_sha256: publishedFingerprint(files),
    counts
  };
  return { files, report };
}
function syncDirectory(dir) {
  if (process.platform === 'win32') return;
  const fd = openSync(dir, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
}
function materialize(dir, files, report) {
  initializeStore(dir, { folderAccess: report.folder_access });
  const scopes = new Set();
  for (const [path, contents] of files) {
    const [scope, file] = path.split('/');
    const folder = join(dir, 'scopes', scope);
    if (!scopes.has(scope)) { mkdirSync(folder, { mode: 0o700 }); scopes.add(scope); }
    writeFileSync(join(folder, file), contents, { mode: 0o600, flag: 'wx', flush: true });
  }
  for (const scope of scopes) syncDirectory(join(dir, 'scopes', scope));
  syncDirectory(join(dir, 'scopes'));
  writeFileSync(join(dir, receiptName), JSON.stringify(report) + '\n', { mode: 0o600, flag: 'wx', flush: true });
  reconcile(dir, files, report);
  syncDirectory(dir);
}
function reconcile(dir, expected, report) {
  directDirectory(dir);
  directDirectory(join(dir, 'scopes'));
  const manifest = JSON.parse(readFile(join(dir, receiptName), undefined, 8192).toString('utf8'));
  if (JSON.stringify(manifest) !== JSON.stringify(report)) fail('Destination was not produced by this exact conversion');
  const checked = openStore(dir);
  if (checked.folderAccess !== report.folder_access) fail('Destination access mode did not reconcile');
  const actual = new Map();
  for (const scope of readdirSync(join(dir, 'scopes')).sort()) {
    if (!scopeSchema.safeParse(scope).success) fail('Destination contains an unexpected scope');
    const { files } = checked.snapshot(scope);
    if (!files.size) fail('Destination contains an unexpected empty scope');
    for (const [key, data] of files) actual.set(scope + '/' + key, data);
  }
  if (actual.size !== expected.size || publishedFingerprint(actual) !== report.output_sha256) fail('Destination records did not reconcile exactly');
}

export function importLegacy({ inputRoot, output, selections, apply = false, folderAccess = false }) {
  if (typeof folderAccess !== 'boolean') fail('Invalid folder access mode');
  inputRoot = localPath(inputRoot);
  output = localPath(output);
  directDirectory(inputRoot);
  directDirectory(dirname(output));
  if (nested(inputRoot, output) || nested(output, inputRoot)) fail('Staged input and destination must be separate');
  if (readFile(join(inputRoot, stageMarker), undefined, 1024).toString('utf8') !== stageSignature) fail('Use an explicitly prepared staging copy');
  if (!Array.isArray(selections) || !selections.length) fail('Select at least one explicit source directory');
  const normalized = selections.slice().sort((a, b) => lexical(JSON.stringify([a.scope, a.kind, a.directory]), JSON.stringify([b.scope, b.kind, b.directory])));
  const { files, report } = convert(inputRoot, normalized, folderAccess);
  if (inspection(output)) {
    try { reconcile(output, files, report); } catch { fail('Destination already exists and does not reconcile as an exact repeat'); }
    return { mode: apply ? 'unchanged' : 'dry_run', ...report };
  }
  if (!apply) return { mode: 'dry_run', ...report };
  // Reserve an empty destination exclusively. The normal store cannot open
  // an incomplete import because its own marker is the final published file.
  mkdirSync(output, { mode: 0o700 });
  const temp = join(output, '.import-' + randomUUID());
  try {
    materialize(temp, files, report);
    for (const name of ['scopes', receiptName]) renameSync(join(temp, name), join(output, name));
    syncDirectory(output);
    renameSync(join(temp, outputMarker), join(output, outputMarker));
    rmdirSync(temp);
    syncDirectory(output);
    syncDirectory(dirname(output));
    reconcile(output, files, report);
  } catch (e) {
    rmSync(output, { recursive: true, force: true });
    throw e;
  }
  return { mode: 'applied', ...report };
}
