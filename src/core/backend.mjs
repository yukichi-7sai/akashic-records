import { z } from 'zod';
import { createIndex } from './index.mjs';
import { derivedPath } from './index-storage.mjs';
import { messageId, scopeSchema } from './schema.mjs';
import { appendInput, readInput, searchInput } from './contracts.mjs';
import { openStore } from './store.mjs';

export { readInput, searchInput } from './contracts.mjs';

export function createBackend({ dataRoot, indexRoot, models = [] }) {
  const store = openStore(dataRoot);
  const path = models.length || indexRoot !== undefined
    ? derivedPath(store.dataRoot, { indexRoot, prepare: models.length > 0 })
    : undefined;
  const index = createIndex({ models, derivedPath: models.length ? path : undefined });
  function session({ read = [], write = [] } = {}) {
    const readScopes = new Set(z.array(scopeSchema).parse(read));
    const writeScopes = new Set(z.array(scopeSchema).parse(write));
    function allow(scopes, scope) {
      if (!scopes.has(scopeSchema.parse(scope))) throw new Error('Scope is not authorized');
    }
    return Object.freeze({
      readable: readScopes.size > 0,
      writable: writeScopes.size > 0,
      async search(input) {
        const { scope, query, limit } = searchInput.parse(input);
        allow(readScopes, scope);
        return index.search(scope, store.snapshot(scope), query, limit);
      },
      get(input) {
        const { scope, id } = readInput.parse(input);
        allow(readScopes, scope);
        return store.snapshot(scope).rows.get(id) ?? null;
      },
      sources(input) {
        const { scope, id } = readInput.parse(input);
        allow(readScopes, scope);
        const { rows } = store.snapshot(scope);
        if (rows.get(id)?.record_type !== 'experience') return [];
        return [...rows.values()].filter(r => r.record_type === 'source_link' && r.experience_id === id).map(link => ({
          link, message: rows.get(messageId(scope, link.target)) ?? null
        }));
      },
      append(input) {
        const { scope, record } = appendInput.parse(input);
        allow(writeScopes, scope);
        // A write-only capability must not reveal the payload of an existing row.
        const { row, duplicate } = store.append(scope, record);
        return { id: row.id, duplicate };
      },
      async rebuild(scope) {
        allow(readScopes, scope);
        return index.rebuild(scope, store.snapshot(scope), () => store.snapshot(scope));
      }
    });
  }
  return { session, close: index.close };
}
