import { spawn } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { digest } from '../core/schema.mjs';

const worker = fileURLToPath(new URL('./ruri-worker.py', import.meta.url));
const queryPrefix = '検索クエリ: ';
const documentPrefix = '検索文書: ';

export function ruriProvider({ name, python, checkpoint, dimensions, revision }, { launch = spawn } = {}) {
  if (!isAbsolute(python) || !isAbsolute(checkpoint)) throw new Error('Ruri requires absolute paths to the dedicated Python and local checkpoint');
  let processState, seq = 0;
  function identify() {
    // Pin the declared model revision and detect common changes to the local artifacts.
    const files = [];
    for (const n of readdirSync(checkpoint).sort()) {
      if (!/\.(?:json|model|safetensors)$/u.test(n) && n !== '1_Pooling') continue;
      const names = n === '1_Pooling' ? ['1_Pooling/config.json'] : [n];
      for (const filename of names) {
        const s = statSync(join(checkpoint, filename));
        if (!s.isFile()) throw Error('Unexpected local model artifact');
        files.push([filename, s.size, s.mtimeMs, s.ctimeMs]);
      }
    }
    if (!files.some(([name]) => name.endsWith('.safetensors'))) throw new Error('Expected local Ruri safetensors');
    return digest(JSON.stringify([revision, files]));
  }
  function close(state = processState) {
    if (!state) return;
    if (processState === state) processState = undefined;
    state.output.close();
    for (const req of state.pending.values()) {
      clearTimeout(req.timer);
      req.reject(new Error('Local Ruri worker stopped'));
    }
    state.pending.clear();
    state.child.stdin.destroy();
    if (state.child.exitCode === null && state.child.signalCode === null) state.child.kill('SIGKILL');
  }
  function start(fingerprint) {
    const child = launch(python, ['-u', worker, checkpoint], {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: {
        PATH: process.env.PATH ?? dirname(python),
        ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
        ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
        HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', HF_HUB_DISABLE_TELEMETRY: '1',
        TOKENIZERS_PARALLELISM: 'false', PYTHONNOUSERSITE: '1'
      }
    });
    const state = { child, fingerprint, output: createInterface({ input: child.stdout, crlfDelay: Infinity }), pending: new Map() };
    state.output.on('line', line => {
      let result;
      try { result = JSON.parse(line); } catch { return close(state); }
      const request = state.pending.get(result?.id);
      if (!request) return close(state);
      state.pending.delete(result.id);
      clearTimeout(request.timer);
      if (!Array.isArray(result.vectors)) return request.reject(new Error('Local Ruri inference failed'));
      try {
        if (identify() !== state.fingerprint) throw new Error('Local Ruri checkpoint changed during inference');
        request.resolve(result.vectors);
      } catch (e) { request.reject(e); close(state); }
    });
    child.once('error', () => close(state));
    child.once('close', () => close(state));
    child.stdin.on('error', () => close(state));
    return state;
  }
  function embed(texts, fingerprint) {
    if (processState && processState.fingerprint !== fingerprint) close();
    processState ??= start(fingerprint);
    const state = processState;
    if (state.pending.size >= 8) return Promise.reject(new Error('Local Ruri worker is busy'));
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => close(state), 120_000);
      state.pending.set(id, { timer, resolve, reject });
      state.child.stdin.write(JSON.stringify({ id, texts }) + '\n');
    });
  }
  return {
    name, dimensions, revision: 'ruri-v3:' + revision, preprocessing: queryPrefix + '|' + documentPrefix + '|normalize-v1',
    identify, close, embedDocuments: (texts, fingerprint) => embed(texts.map(s => documentPrefix + s), fingerprint),
    async embedQuery(query, fingerprint) { return (await embed([queryPrefix + query], fingerprint))?.[0]; }
  };
}
