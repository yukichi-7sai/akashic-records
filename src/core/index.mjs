import { DatabaseSync } from 'node:sqlite';
import { digest } from './schema.mjs';
import { createVectorStore } from './vector-store.mjs';
import { documentText as documents, newest as order, normalize, predicate } from './selection.mjs';

const types = ['conversation_message', 'experience'];
function unit(vector, dim) {
  if (!Array.isArray(vector) || vector.length !== dim || !vector.every(Number.isFinite)) throw new Error('Invalid embedding vector');
  const max = vector.reduce((value, next) => Math.max(value, Math.abs(next)), 0);
  if (!max) return vector.slice();
  const scaled = vector.map(x => x / max);
  const norm = Math.sqrt(scaled.reduce((sum, x) => sum + x * x, 0));
  return scaled.map(x => x / norm);
}
const dot = (a, b) => a.reduce((score, x, i) => score + x * b[i], 0);
function checkModel(model) {
  if (!model || typeof model.name !== 'string' || !model.name || typeof model.revision !== 'string' || !model.revision ||
      typeof model.preprocessing !== 'string' || !model.preprocessing || !Number.isSafeInteger(model.dimensions) ||
      model.dimensions < 1 || typeof model.embedDocuments !== 'function' || typeof model.embedQuery !== 'function') {
    throw new Error('Provider requires name, revision, preprocessing, dimensions and embedding methods');
  }
  return model;
}

function updateLiteral(previous, rows) {
  const db = previous?.db ?? new DatabaseSync(':memory:');
  try {
    if (!previous) db.exec("CREATE TABLE docs (id TEXT PRIMARY KEY, body TEXT NOT NULL); CREATE VIRTUAL TABLE fts USING fts5(id UNINDEXED, body, tokenize='trigram')");
    const removeFts = db.prepare('DELETE FROM fts WHERE rowid = (SELECT rowid FROM docs WHERE id=?)');
    const remove = db.prepare('DELETE FROM docs WHERE id=?');
    const put = db.prepare('INSERT INTO docs VALUES (?, ?)');
    const putFts = db.prepare('INSERT INTO fts(rowid, id, body) VALUES (?, ?, ?)');
    db.exec('BEGIN');
    for (const id of previous?.rows.keys() ?? []) {
      if (rows.has(id)) continue;
      removeFts.run(id);
      remove.run(id);
    }
    for (const [id, row] of rows) {
      const prior = previous?.rows.get(id);
      const text = documents(row);
      if (prior) {
        if (text === documents(prior)) continue;
        removeFts.run(id);
        remove.run(id);
      }
      const body = normalize(text);
      const { lastInsertRowid } = put.run(id, body);
      putFts.run(lastInsertRowid, id, body);
    }
    db.exec('COMMIT');
    return { rows, db };
  } catch (e) {
    if (!previous) db.close();
    throw e;
  }
}
function literal({ db, rows }, query) {
  const pattern = normalize(query);
  const phrase = '"' + pattern.replaceAll('"', '""') + '"';
  const ids = [...pattern].length >= 3
    ? db.prepare('SELECT d.id FROM fts JOIN docs d ON d.id = fts.id WHERE fts MATCH ? AND instr(d.body, ?) > 0').all(phrase, pattern)
    : db.prepare('SELECT id FROM docs WHERE instr(body, ?) > 0').all(pattern);
  return ids.map(({ id }) => rows.get(id)).sort(order).map(row => row.id);
}

// Split into codepoints, not UTF-16 units; include a small overlap for phrase boundaries.
function chunks(text) {
  const chars = Array.from(text);
  const result = [];
  for (let at = 0; at < chars.length; at += 780) {
    result.push(chars.slice(at, at + 900).join(''));
    if (at + 900 >= chars.length) break;
  }
  return result;
}
function chunkKey(row) { return row.type + ':' + row.id + ':' + row.ordinal; }
async function generationOf(model) {
  const revision = model.identify ? await model.identify() : model.revision;
  if (typeof revision !== 'string' || !revision) throw new Error('Embedding model identity is unavailable');
  const key = digest(JSON.stringify([model.name, model.revision, revision, model.preprocessing, model.dimensions, '900-120-codepoints-v1']));
  return { key, revision };
}

// Querying and rebuilding share the same eligibility rule. A matching ID alone
// does not prove that an old embedding describes the current text.
function compareChunks(index, built) {
  const remaining = new Map(built?.chunks.map(c => [chunkKey(c), c]));
  const usable = [], missing = [];
  for (const [type, part] of index.partitions) for (const [id, row] of part.rows) {
    chunks(documents(row)).forEach((text, ordinal) => {
      const nextChunk = { type, id, ordinal, hash: digest(text) };
      const key = chunkKey(nextChunk);
      const prior = remaining.get(key);
      remaining.delete(key);
      if (prior?.hash === nextChunk.hash && prior.vector) usable.push(prior);
      else missing.push({ nextChunk, text });
    });
  }
  return { usable, missing, obsolete: [...remaining.values()] };
}

export function createIndex({ models = [], derivedPath = ':memory:' } = {}) {
  const providers = models.map(checkModel);
  if (new Set(providers.map(model => model.name)).size !== providers.length) throw new Error('Duplicate provider name');
  const vectors = createVectorStore(derivedPath);
  const cache = new Map();
  function refreshLiteral(scope, { rows, replaced }) {
    const searchable = Array.from(rows.values()).filter(row => types.includes(row.record_type) && !replaced.has(row.id));
    const version = digest('documents-v2:' + JSON.stringify(searchable));
    if (cache.get(scope)?.version === version) return cache.get(scope);
    const previous = cache.get(scope)?.partitions;
    const partitions = new Map();
    try {
      for (const type of types) {
        const subset = new Map(searchable.filter(row => row.record_type === type).map(row => [row.id, row]));
        partitions.set(type, updateLiteral(previous?.get(type), subset));
      }
    } catch (e) {
      cache.delete(scope);
      const opened = new Set([...(previous?.values() ?? []), ...partitions.values()].map(p => p.db));
      for (const db of opened) db.close();
      throw e;
    }
    const entry = { version, partitions };
    cache.set(scope, entry);
    return entry;
  }
  async function rebuild(scope, snapshot, getCurrentSnapshot) {
    const index = refreshLiteral(scope, snapshot);
    const states = [];
    for (const model of providers) {
      if (closed) break;
      try {
        const { key, revision } = await generationOf(model);
        const previous = vectors.read(scope, key, model.dimensions);
        const { usable, missing, obsolete } = compareChunks(index, previous);
        const changed = [];
        for (let at = 0; at < missing.length; at += 16) {
          if (closed) break;
          const items = missing.slice(at, at + 16);
          const embeddings = await model.embedDocuments(items.map(entry => entry.text), revision);
          if (!Array.isArray(embeddings) || embeddings.length !== items.length) throw new Error('Unexpected embedding batch size');
          items.forEach(({ nextChunk }, i) => changed.push({ ...nextChunk, vector: unit(embeddings[i], model.dimensions) }));
        }
        if (closed) break;
        if (getCurrentSnapshot && refreshLiteral(scope, getCurrentSnapshot()).version !== index.version) {
          states.push({ name: model.name, status: 'stale' });
          continue;
        }
        if (previous?.sourceVersion !== index.version || changed.length || obsolete.length) {
          if (!vectors.publish(scope, key, previous?.sourceVersion, index.version, changed, obsolete)) {
            states.push({ name: model.name, status: 'stale' });
            continue;
          }
        }
        states.push({ name: model.name, status: 'ready', chunks: usable.length + changed.length,
          embedded: changed.length, reused: usable.length });
      } catch {
        states.push({ name: model.name, status: 'unavailable' });
      }
    }
    return states;
  }
  async function search(scope, snapshot, { query, filters, limit }) {
    const matches = predicate(filters, snapshot.at);
    if (!query) {
      const rows = [...snapshot.rows.values()].filter(row => !snapshot.replaced.has(row.id) && matches(row));
      const select = type => rows.filter(row => row.record_type === type).sort(order).slice(0, limit);
      return { conversations: select('conversation_message'), experiences: select('experience'), model_status: [] };
    }
    const index = refreshLiteral(scope, snapshot);
    const model_status = [];
    const pool = new Map();
    for (const [type, partition] of index.partitions) {
      const rows = new Map([...partition.rows].filter(([, row]) => matches(row)));
      pool.set(type, { rows, ranks: [literal(partition, query).filter(id => rows.has(id))] });
    }
    for (const model of providers) {
      if (closed) break;
      try {
        const { key, revision } = await generationOf(model);
        const built = vectors.read(scope, key, model.dimensions);
        if (!built) {
          model_status.push({ name: model.name, status: 'not_built' });
          continue;
        }
        const { usable, missing } = compareChunks(index, built);
        const state = { name: model.name, status: missing.length ? 'partial' : 'ready',
          indexed: usable.length, pending: missing.length };
        if (!usable.some(c => pool.get(c.type).rows.has(c.id))) {
          model_status.push(state);
          continue;
        }
        const q = unit(await model.embedQuery(query, revision), model.dimensions);
        const scored = Object.fromEntries(types.map(type => [type, new Map()]));
        for (const chunk of usable) {
          if (!pool.get(chunk.type).rows.has(chunk.id)) continue;
          const scores = scored[chunk.type];
          const similarity = dot(chunk.vector, q);
          if (similarity > (scores.get(chunk.id) ?? 0)) scores.set(chunk.id, similarity);
        }
        for (const [type, part] of pool) {
          const ranked = [...scored[type]].sort((a, b) => (b[1] - a[1]) || order(part.rows.get(a[0]), part.rows.get(b[0])));
          part.ranks.push(ranked.map(([id]) => id));
        }
        model_status.push(state);
      } catch {
        model_status.push({ name: model.name, status: 'unavailable' });
      }
    }
    const result = {};
    for (const [type, part] of pool) {
      const totals = new Map();
      for (const ranking of part.ranks) ranking.forEach((id, i) => totals.set(id, (totals.get(id) ?? 0) + 1 / (60 + i + 1)));
      result[type] = [...totals].sort((a, b) => (b[1] - a[1]) || order(part.rows.get(a[0]), part.rows.get(b[0])))
        .slice(0, limit).map(([id]) => part.rows.get(id));
    }
    return structuredClone({ conversations: result.conversation_message, experiences: result.experience, model_status });
  }
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    for (const index of cache.values()) for (const part of index.partitions.values()) part.db.close();
    cache.clear();
    vectors.close();
    for (const provider of providers) provider.close?.();
  }
  return { rebuild, search, close };
}
