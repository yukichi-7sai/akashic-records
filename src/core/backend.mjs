import { z } from 'zod';
import { createIndex } from './index.mjs';
import { derivedPath } from './index-storage.mjs';
import { scopeSchema } from './schema.mjs';
import { appendInput, checkpointInput, contextInput, historyInput, readInput, searchInput } from './contracts.mjs';
import { context, history, sources } from './references.mjs';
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
    function readOperation(schema, operation) {
      return input => {
        const request = schema.parse(input);
        allow(readScopes, request.scope);
        return operation(store.snapshot(request.scope), request);
      };
    }
    return Object.freeze({
      readable: readScopes.size > 0,
      writable: writeScopes.size > 0,
      async search(input) {
        const { scope, ...options } = searchInput.parse(input);
        allow(readScopes, scope);
        return index.search(scope, store.snapshot(scope), options);
      },
      get: readOperation(readInput, ({ rows }, { id }) => rows.get(id) ?? null),
      sources: readOperation(readInput, sources),
      context: readOperation(contextInput, context),
      history: readOperation(historyInput, history),
      checkpoint(input) {
        const request = checkpointInput.parse(input);
        allow(readScopes, request.scope);
        return { message_id: store.checkpoint(request) };
      },
      appendMessages(input) {
        allow(writeScopes, input.scope);
        return store.appendMessages(input);
      },
      recover(scope, options) {
        allow(writeScopes, scope);
        return store.recover(scope, options);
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
