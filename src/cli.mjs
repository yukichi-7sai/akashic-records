import { parseArgs } from 'node:util';
import { createBackend } from './core/backend.mjs';
import { initializeStore } from './core/store.mjs';

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      root: { type: 'string' }, 'index-root': { type: 'string' }, read: { type: 'string', multiple: true, default: [] },
      write: { type: 'string', multiple: true, default: [] }, config: { type: 'string' },
      query: { type: 'string' }, filters: { type: 'string' }, limit: { type: 'string' }
    }
  });
  const [command] = positionals;
  if (positionals.length !== 1 || !values.root || !['init', 'mcp', 'rebuild', 'search'].includes(command)) {
    throw new Error('Usage: node src/cli.mjs init|mcp|rebuild|search --root <development directory> [--index-root <absolute directory>] [--read <scope>] [--write <scope>] [--config <JSON>] [--query <text>]');
  }
  if (command === 'init') {
    if (values['index-root'] !== undefined) throw new Error('--index-root applies to MCP, rebuild, and search only');
    initializeStore(values.root);
    console.log('Initialized a new development store.');
    return;
  }
  if (!values.read.length && !values.write.length) throw new Error('Provide at least one explicit read or write scope');
  if (command === 'search' && values.read.length !== 1) throw new Error('Search requires one --read scope');
  if (command === 'rebuild' && !values.read.length) throw new Error('Rebuild requires at least one --read scope');
  const { loadModels } = await import('./providers/config.mjs');
  const backend = createBackend({ dataRoot: values.root, indexRoot: values['index-root'], models: values.config ? loadModels(values.config) : [] });
  let mcpStarted = false;
  try {
    const session = backend.session({ read: values.read, write: values.write });
    if (command === 'rebuild') {
      const out = [];
      for (const scope of new Set(values.read)) out.push({ scope, models: await session.rebuild(scope) });
      console.log(JSON.stringify(out));
      return;
    }
    if (command === 'search') {
      const filters = values.filters === undefined ? undefined : JSON.parse(values.filters);
      const limit = values.limit === undefined ? undefined : Number(values.limit);
      console.log(JSON.stringify(await session.search({ scope: values.read[0], query: values.query, filters, limit })));
      return;
    }
    // This is the composition root; neither storage nor search depends on MCP.
    const { startStdio } = await import('./mcp/stdio.mjs');
    startStdio(session, backend.close);
    mcpStarted = true;
  } finally {
    if (!mcpStarted) backend.close();
  }
}
main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
