import { createBackend } from '../src/core/backend.mjs';

if (process.argv.length !== 3) throw Error('Pass the path of a freshly initialized development root');
const backend = createBackend({ dataRoot: process.argv[2] });
try {
  const session = backend.session({ write: ['sample'] });
  session.append({ scope: 'sample', record: {
    record_type: 'conversation_message', source: 'fixture', conversation_id: 'garden', message_id: 'flowers',
    role: 'user', sent_at: '2026-02-01T12:00:00+09:00',
    text: '日が暮れてから花壇を眺めたら、つぼみの先がひらいていた。'
  }});
  session.append({ scope: 'sample', record: {
    record_type: 'experience', experience_key: 'garden-finding', kind: 'finding', status: 'confirmed',
    created_at: '2026-02-01T13:00:00+09:00', title: '花壇の観察',
    summary: '夜になると花がひらく種類を見つけた。'
  }});
} finally { backend.close(); }
