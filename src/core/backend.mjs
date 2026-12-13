import { z } from 'zod';
import { createIndex } from './index.mjs';
import { derivedPath } from './index-storage.mjs';
import { scopeSchema } from './schema.mjs';
import {
  appendInput, checkpointInput, contextInput, historyInput, readInput, relatedInput, searchInput, timelineInput
} from './contracts.mjs';
import { context, history, related, sources, timeline } from './references.mjs';
import { versionsAt } from './selection.mjs';
import { openStore } from './store.mjs';

export { readInput, searchInput } from './contracts.mjs';

export function createBackend({ dataRoot, indexRoot, models = [], autoIndex = false, now = Date.now }) {
  const store = openStore(dataRoot);
  const path = models.length || indexRoot !== undefined
    ? derivedPath(store.dataRoot, { indexRoot, prepare: models.length > 0 })
    : undefined;
  const index = createIndex({ models, derivedPath: models.length ? path : undefined });
  const queued = new Set();
  let indexing, closed = false;
  const view = (scope, asOf) => versionsAt(store.snapshot(scope), now(), asOf);
  const rebuild = scope => index.rebuild(scope, view(scope), () => view(scope));
  function enqueue(scope) {
    if (!autoIndex || !models.length || closed) return;
    queued.add(scope);
    if (indexing) return;
    indexing = new Promise(resolve => setImmediate(resolve)).then(async () => {
      try {
        while (!closed && queued.size) {
          const [next] = queued;
          queued.delete(next);
          // A concurrent write schedules another pass. A failed index must
          // never invalidate the append; search checks actual coverage.
          try { await rebuild(next); } catch { /* retry on next write or explicit rebuild */ }
        }
      } finally { indexing = undefined; }
    });
  }
  function session({ read = [], write = [] } = {}) {
    const readScopes = new Set(z.array(scopeSchema).parse(read));
    const writeScopes = new Set(z.array(scopeSchema).parse(write));
    function allow(scopes, scope) {
      if (closed) throw new Error('Backend closed');
      if (!scopes.has(scopeSchema.parse(scope))) throw new Error('Scope is not authorized');
    }
    function readOperation(schema, operation) {
      return input => {
        const request = schema.parse(input);
        allow(readScopes, request.scope);
        return operation(view(request.scope, request.as_of), request);
      };
    }
    return Object.freeze({
      readable: readScopes.size > 0,
      writable: writeScopes.size > 0,
      async search(input) {
        const { scope, ...options } = searchInput.parse(input);
        allow(readScopes, scope);
        // A correction may land while an embedding provider is answering.
        for (let attempt = 0; attempt < 2; attempt++) {
          const snapshot = view(scope, options.as_of);
          const result = await index.search(scope, snapshot, options);
          if (store.current(scope, snapshot)) return result;
        }
        throw new Error('Records changed during search');
      },
      get: readOperation(readInput, ({ rows }, { id }) => rows.get(id) ?? null),
      sources: readOperation(readInput, sources),
      context: readOperation(contextInput, context),
      history: readOperation(historyInput, history),
      related: readOperation(relatedInput, related),
      timeline: readOperation(timelineInput, timeline),
      checkpoint(input) {
        const request = checkpointInput.parse(input);
        allow(readScopes, request.scope);
        return { message_id: store.checkpoint(request) };
      },
      appendMessages(input) {
        allow(writeScopes, input.scope);
        const result = store.appendMessages(input);
        if (result.written && readScopes.has(input.scope)) enqueue(input.scope);
        return result;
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
        if (!duplicate && readScopes.has(scope)) enqueue(scope);
        return { id: row.id, duplicate };
      },
      async rebuild(scope) {
        allow(readScopes, scope);
        return rebuild(scope);
      }
    });
  }
  return {
    session,
    async idle() { await indexing; },
    close() { closed = true; queued.clear(); index.close(); }
  };
}
