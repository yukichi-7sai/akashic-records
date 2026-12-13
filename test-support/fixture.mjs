import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createBackend } from '../src/core/backend.mjs';
import { initializeStore } from '../src/core/store.mjs';

export const scope = 'sample';
export const note = {
  record_type: 'experience', experience_key: 'note-1', title: '花壇の配置',
  kind: 'decision', status: 'confirmed', created_at: '2026-01-31T15:00:00Z', summary: '風を避ける。'
};
export const msg = {
  record_type: 'conversation_message', source: 'fixture', conversation_id: 'thread-1', message_id: 'msg-1',
  role: 'user', sent_at: '2026-01-31T14:59:59Z', text: '花壇はどこに置く？'
};
export function fixture(t, models = [], options = {}) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'akashic-integration-')));
  const dataRoot = initializeStore(join(parent, 'original'));
  const indexRoot = join(parent, 'index');
  const backend = createBackend({ dataRoot, indexRoot, models, ...options });
  t.after(() => {
    backend.close();
    rmSync(parent, { recursive: true, force: true });
  });
  const session = backend.session({ read: [scope], write: [scope] });
  const append = record => session.append({ scope, record }).id;
  const search = options => session.search({ scope, ...options });
  return { dataRoot, indexRoot, parent, backend, session, append, search };
}
