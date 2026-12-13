import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { readInput, searchInput } from '../core/backend.mjs';
import { inputSchema, scopeSchema } from '../core/schema.mjs';

const appendInput = z.strictObject({ scope: scopeSchema, record: inputSchema });

export function createMcpServer(session, { readable = true, writable = false } = {}) {
  const server = new McpServer({ name: 'akashic-records', version: '0.1.0' });
  function tool(name, description, inputSchema, operation, readOnly) {
    server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: readOnly } }, async input => {
      try {
        const result = await operation(input);
        return { content: [{ type: 'text', text: JSON.stringify({ result }) }], structuredContent: { result } };
      } catch {
        // Keep filesystem and denied-scope details out of the public MCP response.
        return { isError: true, content: [{ type: 'text', text: 'Record operation was rejected or unavailable.' }] };
      }
    });
  }
  if (readable) {
    tool('search_records', 'Search conversation and experience records in an allowed scope.', searchInput, session.search, true);
    tool('read_record', 'Read a record by ID in an allowed scope.', readInput, session.get, true);
    tool('read_sources', 'Read source links for an experience, with messages when already recorded.', readInput, session.sources, true);
  }
  if (writable) tool('append_record', 'Append a validated record to an allowed scope.', appendInput, session.append, false);
  return server;
}
