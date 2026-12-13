import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const source = file => readFileSync(new URL('../src/' + file, import.meta.url), 'utf8');

test('core is independent of transports and concrete model providers', () => {
  for (const file of readdirSync(new URL('../src/core/', import.meta.url))) {
    const text = source('core/' + file);
    assert.doesNotMatch(text, /@modelcontextprotocol|node:https?|process\.std(in|out)|\.\.\/(providers|mcp|legacy|cli)/u, file);
  }
});

test('MCP registration only depends on public contracts, bundled skills and a supplied session', () => {
  const adapter = source('mcp/adapter.mjs');
  const skills = source('mcp/skills.mjs');
  const imports = [...adapter.matchAll(/from ['"]([^'"]+)['"]/gu)].map(match => match[1]);
  assert.deepEqual(imports.sort(), ['../core/contracts.mjs', './skills.mjs', '@modelcontextprotocol/server'].sort());
  for (const text of [adapter, skills]) {
    assert.doesNotMatch(text, /process\.|serveStdio|dataRoot|indexRoot|http-access|\.\.\/(providers|legacy)/u);
  }
  assert.doesNotMatch(skills, /\.\.\/core\//u);
});

test('both transports use the same MCP factory without importing storage or providers', () => {
  for (const file of ['stdio', 'http']) {
    const text = source('mcp/' + file + '.mjs');
    assert.match(text, /import \{ createMcpServer \} from '\.\/adapter\.mjs'/u);
    assert.doesNotMatch(text, /registerTool|\.\.\/(core|providers|legacy)\/|backend\.close/u);
  }
});
