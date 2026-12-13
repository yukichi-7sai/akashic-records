import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createMcpServer } from './adapter.mjs';

export function startStdio(session, close) {
  const handle = serveStdio(() => createMcpServer(session), { maxSubscriptions: 0 });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => void handle.close().finally(close));
  process.stdin.once('end', close);
}
