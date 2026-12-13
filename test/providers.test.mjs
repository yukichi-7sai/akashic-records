import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ollamaProvider } from '../src/providers/ollama.mjs';
import { ruriProvider } from '../src/providers/ruri.mjs';
import { parseModels } from '../src/providers/config.mjs';

test('Ollama verifies digest, rejects remote origins, and prefixes only query inputs', async () => {
  const parts = { name: 'fixture', model: 'embedding:fixture', url: 'http://127.0.0.1:11434', dimensions: 2 };
  let current = 'a'.repeat(64);
  const bodies = [];
  const model = ollamaProvider(parts, {
    async fetchImpl(url, request) {
      assert.equal(url.origin, parts.url);
      assert.equal(request.redirect, 'error');
      if (url.pathname === '/api/tags') return Response.json({ models: [{ name: parts.model, digest: current }] });
      assert.equal(url.pathname, '/api/embed');
      const body = JSON.parse(request.body);
      assert.equal(body.truncate, false);
      bodies.push(body.input);
      return Response.json({ embeddings: body.input.map(() => [1, 0]) });
    }
  });
  assert.throws(() => ollamaProvider({ ...parts, url: 'https://host.invalid:11434' }), /this host/);
  assert.throws(() => ollamaProvider({ ...parts, url: 'http://example.invalid:11434' }), /this host/);
  const revision = await model.identify();
  assert.deepEqual(await model.embedDocuments(['晴天'], revision), [[1, 0]]);
  assert.deepEqual(await model.embedQuery('空模様', revision), [1, 0]);
  assert.deepEqual(bodies[0], ['晴天']);
  assert.match(bodies[1][0], /^Instruct:[^\n]+\nQuery:空模様$/u);
  current = 'b'.repeat(64);
  await assert.rejects(model.embedQuery('空模様', revision), /changed/);
});

test('Ruri applies different Japanese prefixes, runs offline and detects changed model files', async t => {
  const checkpoint = mkdtempSync(join(tmpdir(), 'akashic-ruri-fixture-'));
  t.after(() => rmSync(checkpoint, { recursive: true, force: true }));
  const weights = join(checkpoint, 'model.safetensors');
  writeFileSync(weights, 'synthetic');
  let workers = 0;
  const p = ruriProvider({ name: 'fixture', python: process.execPath, checkpoint, dimensions: 2, revision: 'fixture' }, {
    launch(command, _args, options) {
      workers++;
      assert.equal(options.env.HF_HUB_OFFLINE, '1');
      assert.equal(options.env.TRANSFORMERS_OFFLINE, '1');
      return spawn(command, ['--input-type=module', '-e', `
        import {createInterface} from 'node:readline';
        for await (const line of createInterface({input:process.stdin})) {
          const request=JSON.parse(line);
          const vectors=request.texts.map(t => t.startsWith('検索文書: ') ? [1,0] : t.startsWith('検索クエリ: ') ? [0,1] : []);
          console.log(JSON.stringify({id:request.id,vectors}));
        }`], options);
    }
  });
  try {
    const old = p.identify();
    assert.deepEqual(await p.embedDocuments(['記録'], old), [[1, 0]]);
    assert.deepEqual(await p.embedQuery('検索', old), [0, 1]);
    assert.equal(workers, 1);
    writeFileSync(weights, 'changed-synthetic');
    const updated = p.identify();
    assert.notEqual(old, updated);
    assert.deepEqual(await p.embedQuery('検索', updated), [0, 1]);
    assert.equal(workers, 2);
  } finally { p.close(); }
});

test('Ollama Ruri profile explicitly uses both Japanese prefixes and remains distinct from default Qwen', async () => {
  const options = { name: 'fixture', model: 'embedding:fixture', url: 'http://127.0.0.1:11434', dimensions: 2 };
  const inputs = [];
  const fetchImpl = async (url, options) => {
    if (url.pathname === '/api/tags') return Response.json({ models: [{ name: 'embedding:fixture', digest: 'a'.repeat(64) }] });
    assert.equal(url.pathname, '/api/embed');
    const { input } = JSON.parse(options.body);
    inputs.push(input[0]);
    return Response.json({ embeddings: [[1, 0]] });
  };
  const ruri = ollamaProvider({ ...options, profile: 'ruri-v3' }, { fetchImpl });
  const qwen = ollamaProvider(options, { fetchImpl });
  assert.notEqual(qwen.preprocessing, ruri.preprocessing);
  assert.equal(qwen.preprocessing, ollamaProvider({ ...options, profile: 'qwen' }, { fetchImpl }).preprocessing);
  const revision = await ruri.identify();
  await ruri.embedDocuments(['晴天'], revision);
  await ruri.embedQuery('空模様', revision);
  assert.deepEqual(inputs, ['検索文書: 晴天', '検索クエリ: 空模様']);
});

test('model configuration accepts explicit Ollama profiles and rejects unknown profile names', () => {
  const model = { provider: 'ollama', name: 'fixture', dimensions: 2, model: 'embedding:fixture', url: 'http://127.0.0.1:11434' };
  const [qwen] = parseModels({ models: [model] });
  const [ruri] = parseModels({ models: [{ ...model, profile: 'ruri-v3' }] });
  assert.notEqual(qwen.preprocessing, ruri.preprocessing);
  assert.throws(() => parseModels({ models: [{ ...model, profile: 'unknown' }] }));
});
