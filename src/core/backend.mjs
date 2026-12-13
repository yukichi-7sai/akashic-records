import { createAccess } from './access.mjs';
import { createIndex } from './index.mjs';
import { derivedPath } from './index-storage.mjs';
import {
  appendInput, batchInput, checkpointInput, contextInput, historyInput, listInput, readInput,
  relatedInput, searchInput, timelineInput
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
  const queued = new Map();
  let indexing, closed = false;
  function ensureOpen() {
    if (closed) throw new Error('Backend closed');
  }
  const view = (scope, asOf) => versionsAt(store.snapshot(scope), now(), asOf);
  async function rebuild(scope, authorize) {
    const current = () => {
      authorize();
      return view(scope);
    };
    const result = await index.rebuild(scope, current(), current);
    authorize();
    return result;
  }
  function enqueue(scope, authorize) {
    if (!autoIndex || !models.length || closed) return;
    // A write PIN alone never conveys permission to read a protected scope.
    try { authorize(); } catch { return; }
    queued.set(scope, authorize);
    if (indexing) return;
    indexing = new Promise(resolve => setImmediate(resolve)).then(async () => {
      try {
        while (!closed && queued.size) {
          const [next, check] = queued.entries().next().value;
          queued.delete(next);
          // A concurrent write schedules another pass. A failed index must
          // never invalidate the append; search checks actual coverage.
          try { await rebuild(next, check); } catch { /* retry on next write or explicit rebuild */ }
        }
      } finally { indexing = undefined; }
    });
  }
  function session(permissions) {
    ensureOpen();
    const access = createAccess(store, permissions);
    function read(scope, pin) {
      ensureOpen();
      access.read(scope, pin);
    }
    function readOperation(schema, operation) {
      return input => {
        const { read_pin, ...request } = schema.parse(input);
        read(request.scope, read_pin);
        const result = operation(view(request.scope, request.as_of), request);
        read(request.scope, read_pin);
        return result;
      };
    }
    function writeOperation(schema, operation) {
      return input => {
        ensureOpen();
        const { pin, read_pin, ...request } = schema.parse(input);
        const { scope } = request;
        const authorize = () => access.write(scope, pin);
        const mayIndex = () => read(scope, read_pin);
        authorize();
        if (read_pin !== undefined) mayIndex();
        const result = operation(request, authorize);
        if (result.written || result.duplicate === false) enqueue(scope, mayIndex);
        return result;
      };
    }
    return Object.freeze({
      readable: access.readable,
      writable: access.writable,
      listScopes(input = {}) {
        ensureOpen();
        return { scopes: access.list(listInput.parse(input).read_pins) };
      },
      async search(input) {
        const { scope, read_pin, ...options } = searchInput.parse(input);
        // A correction or a PIN change may land during embedding.
        for (let attempt = 0; attempt < 2; attempt++) {
          read(scope, read_pin);
          const snapshot = view(scope, options.as_of);
          const result = await index.search(scope, snapshot, options);
          read(scope, read_pin);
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
        const { read_pin, ...request } = checkpointInput.parse(input);
        read(request.scope, read_pin);
        const message_id = store.checkpoint(request);
        read(request.scope, read_pin);
        return { message_id };
      },
      appendMessages: writeOperation(batchInput, store.appendMessages),
      recover(scope, { abandoned = false, pin } = {}) {
        ensureOpen();
        access.write(scope, pin);
        return store.recover(scope, { abandoned });
      },
      append: writeOperation(appendInput, ({ scope, record }, authorize) => {
        // A write-only capability must not reveal the payload of an existing row.
        const { row, duplicate } = store.append(scope, record, authorize);
        return { id: row.id, duplicate };
      }),
      rebuild(scope, { read_pin } = {}) {
        return rebuild(scope, () => read(scope, read_pin));
      }
    });
  }
  return {
    session,
    async idle() { await indexing; },
    close() { closed = true; queued.clear(); index.close(); }
  };
}
