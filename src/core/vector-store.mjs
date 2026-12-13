import { DatabaseSync } from 'node:sqlite';

const encode = vector => {
  const buffer = Buffer.allocUnsafe(vector.length * 4);
  vector.forEach((x, i) => buffer.writeFloatLE(x, i * 4));
  return buffer;
};
function decode(blob, dimensions) {
  if (blob.length !== dimensions * 4) return null;
  const buffer = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  const vector = Array.from({ length: dimensions }, (_, i) => buffer.readFloatLE(i * 4));
  return vector.every(Number.isFinite) ? vector : null;
}

export function createVectorStore(path) {
  const db = new DatabaseSync(path);
  try {
    db.exec(`PRAGMA busy_timeout = 3000;
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS embedding_generation (
        scope TEXT NOT NULL, generation TEXT NOT NULL, source_version TEXT NOT NULL,
        PRIMARY KEY (scope, generation)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS embedding_chunk (
        scope TEXT NOT NULL, generation TEXT NOT NULL, record_type TEXT NOT NULL,
        record_id TEXT NOT NULL, ordinal INTEGER NOT NULL, text_hash TEXT NOT NULL, vector BLOB NOT NULL,
        PRIMARY KEY (scope, generation, record_type, record_id, ordinal)
      ) STRICT;`);
    const generation = db.prepare('SELECT source_version FROM embedding_generation WHERE scope=? AND generation=?');
    const rows = db.prepare(`SELECT record_type, record_id, ordinal, text_hash, vector
      FROM embedding_chunk WHERE scope=? AND generation=?`);
    const remove = db.prepare(`DELETE FROM embedding_chunk
      WHERE scope=? AND generation=? AND record_type=? AND record_id=? AND ordinal=?`);
    const insert = db.prepare('INSERT OR REPLACE INTO embedding_chunk VALUES (?, ?, ?, ?, ?, ?, ?)');
    const activate = db.prepare('INSERT OR REPLACE INTO embedding_generation VALUES (?, ?, ?)');
    return {
      read(scope, key, dimensions) {
        // A single read transaction ensures the version and vectors agree with each other.
        db.exec('BEGIN');
        try {
          const meta = generation.get(scope, key);
          const chunks = meta ? rows.all(scope, key).map(row => ({
            type: row.record_type, id: row.record_id, ordinal: row.ordinal, hash: row.text_hash,
            vector: decode(row.vector, dimensions)
          })) : [];
          db.exec('COMMIT');
          return meta ? { sourceVersion: meta.source_version, chunks } : null;
        } catch (e) { db.exec('ROLLBACK'); throw e; }
      },
      publish(scope, key, previousVersion, sourceVersion, changed, obsolete) {
        db.exec('BEGIN IMMEDIATE');
        try {
          if (generation.get(scope, key)?.source_version !== previousVersion) {
            db.exec('ROLLBACK');
            return false;
          }
          for (const c of obsolete) remove.run(scope, key, c.type, c.id, c.ordinal);
          for (const c of changed) insert.run(scope, key, c.type, c.id, c.ordinal, c.hash, encode(c.vector));
          activate.run(scope, key, sourceVersion);
          db.exec('COMMIT');
          return true;
        } catch (e) { db.exec('ROLLBACK'); throw e; }
      },
      close: () => db.close()
    };
  } catch (error) { db.close(); throw error; }
}
