import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { createBackend } from './core/backend.mjs';
import { initializeStore } from './core/store.mjs';

async function serveHttp(backend, values) {
  const { startHttp } = await import('./mcp/http.mjs');
  const port = values.port ?? '0';
  if (!/^\d{1,5}$/u.test(port)) throw new Error('Invalid HTTP port');
  const http = await startHttp(backend, {
    port: Number(port), httpConfig: values['http-config'], tokenFile: values['token-file'],
    read: values.read, write: values.write
  });
  try {
    await new Promise(resolve => {
      function stop() {
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
        resolve();
      }
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      console.log(JSON.stringify({ url: http.url }));
    });
  } finally {
    await http.close();
    await backend.idle();
  }
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' }, 'index-root': { type: 'string' }, read: { type: 'string', multiple: true, default: [] },
      write: { type: 'string', multiple: true, default: [] }, config: { type: 'string' },
      query: { type: 'string' }, filters: { type: 'string' }, limit: { type: 'string' }, abandoned: { type: 'boolean' },
      'as-of': { type: 'string' }, 'related-to': { type: 'string' }, offset: { type: 'string' },
      order: { type: 'string' }, 'current-only': { type: 'boolean' },
      'folder-access': { type: 'boolean' }, 'pin-stdin': { type: 'boolean' },
      port: { type: 'string' }, 'token-file': { type: 'string' }, 'http-config': { type: 'string' }
    }
  });
  const [command] = positionals;
  if (positionals.length !== 1 || !values.root || !['init', 'scopes', 'mcp', 'http', 'rebuild', 'search', 'timeline', 'recover'].includes(command)) {
    throw new Error('Usage: node src/cli.mjs init|scopes|mcp|http|rebuild|search|timeline|recover --root <directory> [--read <scope>] [--write <scope>] [--http-config <file> | --token-file <file>] [--port <number>]');
  }
  if (command !== 'http' && ['port', 'token-file', 'http-config'].some(key => key in values)) {
    throw new Error('HTTP options require the http command');
  }
  if (values['folder-access'] && command !== 'init') throw new Error('--folder-access applies only to init');
  if (values['pin-stdin'] && !['search', 'timeline', 'rebuild', 'recover'].includes(command)) {
    throw new Error('--pin-stdin requires a single-scope operation');
  }
  const pin = values['pin-stdin'] ? readFileSync(0, 'utf8').trim() : undefined;
  if (command !== 'timeline' && ['order', 'related-to', 'offset', 'current-only'].some(key => key in values)) {
    throw new Error('Ordering, related records and offsets require timeline');
  }
  if (values.abandoned && command !== 'recover') throw new Error('--abandoned is for offline recovery only');
  if (command === 'recover') {
    if (values.write.length !== 1 || values.write.includes('*')) throw new Error('Recovery requires one explicit --write scope');
    const backend = createBackend({ dataRoot: values.root });
    try {
      const writer = backend.session({ write: values.write });
      console.log(JSON.stringify(writer.recover(values.write[0], { abandoned: values.abandoned, pin })));
    } finally { backend.close(); }
    return;
  }
  if (command === 'init') {
    if (values['index-root'] !== undefined) throw new Error('--index-root is not used during initialization');
    initializeStore(values.root, { folderAccess: values['folder-access'] });
    console.log(values['folder-access'] ? 'Initialized a new folder-managed store.' : 'Initialized a new development store.');
    return;
  }
  if (!values.read.length && !values.write.length && !values['http-config']) throw new Error('Provide at least one explicit read or write scope');
  if (['search', 'timeline'].includes(command) && (values.read.length !== 1 || values.read.includes('*'))) {
    throw new Error('Search requires one explicit --read scope');
  }
  if (pin !== undefined && (values.read.length !== 1 || values.read.includes('*'))) {
    throw new Error('Supply one --read scope per PIN');
  }
  if (command === 'rebuild' && !values.read.length) throw new Error('Rebuild requires at least one --read scope');
  const { loadModels } = await import('./providers/config.mjs');
  const backend = createBackend({ dataRoot: values.root, indexRoot: values['index-root'],
    models: values.config ? loadModels(values.config) : [], autoIndex: command === 'mcp' || command === 'http' });
  let stdioStarted = false;
  try {
    if (command === 'http') return await serveHttp(backend, values);
    const session = backend.session({ read: values.read, write: values.write });
    if (command === 'scopes') {
      console.log(JSON.stringify(session.listScopes()));
      return;
    }
    if (command === 'rebuild') {
      const out = [];
      const scopes = values.read.includes('*') ? session.listScopes().scopes : new Set(values.read);
      for (const scope of scopes) out.push({ scope, models: await session.rebuild(scope, { read_pin: pin }) });
      console.log(JSON.stringify(out));
      return;
    }
    if (command === 'search' || command === 'timeline') {
      const filters = values.filters === undefined ? undefined : JSON.parse(values.filters);
      const limit = values.limit === undefined ? undefined : Number(values.limit);
      const request = { scope: values.read[0], query: values.query, filters, limit, as_of: values['as-of'], read_pin: pin };
      const result = command === 'search' ? await session.search(request) : session.timeline({
        ...request, order: values.order, related_to: values['related-to'], include_revisions: !values['current-only'],
        offset: values.offset === undefined ? undefined : Number(values.offset)
      });
      console.log(JSON.stringify(result));
      return;
    }
    // This is the composition root; neither storage nor search depends on MCP.
    const { startStdio } = await import('./mcp/stdio.mjs');
    startStdio(session, backend.close);
    stdioStarted = true;
  } finally {
    if (!stdioStarted) backend.close();
  }
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
