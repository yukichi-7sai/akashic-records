import { z } from 'zod';
import { createIndex } from './index.mjs';
import { derivedPath } from './index-storage.mjs';
import { idSchema, messageId, scopeSchema } from './schema.mjs';
import { openStore } from './store.mjs';

const querySchema = z.string().trim().min(1).max(500).refine(q => !q.includes('\0'));
export const searchInput = z.strictObject({ scope: scopeSchema, query: querySchema, limit: z.number().int().min(1).max(20).default(5) });
export const readInput = z.strictObject({ scope: scopeSchema, id: idSchema });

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
      append({ scope, record }) {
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
