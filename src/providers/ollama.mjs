import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

const PREFIX = 'Instruct: Given a search query, retrieve relevant passages from conversation and experience records.\nQuery:';
const profiles = {
  qwen: { query: PREFIX, document: '', fingerprint: PREFIX + '|raw-document-v1' },
  'ruri-v3': { query: '検索クエリ: ', document: '検索文書: ', fingerprint: '検索クエリ: |検索文書: |ruri-v3-ollama-v1' }
};
export const ollamaProfiles = Object.freeze(Object.keys(profiles));

export function ollamaProvider({ name, model, url, dimensions, profile = 'qwen' }, { fetchImpl = fetch } = {}) {
  if (!Object.hasOwn(profiles, profile)) throw new Error('Unknown Ollama embedding profile');
  const prompts = profiles[profile];
  const origin = new URL(url);
  const isLocal = () => ['127.0.0.1', '[::1]'].includes(origin.hostname) || (
    isIPv4(origin.hostname) && Object.values(networkInterfaces()).flat().some(net => net?.address === origin.hostname)
  );
  if (origin.protocol !== 'http:' || !isLocal() ||
      origin.pathname !== '/' || origin.search || origin.hash || origin.username || origin.password) {
    throw new Error('Ollama URL must be an HTTP origin on this host’s literal address');
  }
  async function getJson(path, options, timeout) {
    if (!isLocal()) throw new Error('Configured Ollama address is no longer local');
    const response = await fetchImpl(new URL(path, origin), { ...options, redirect: 'error', signal: AbortSignal.timeout(timeout) });
    if (!response.ok) throw new Error('Ollama request was unavailable');
    return response.json();
  }
  async function identify() {
    const installed = await getJson('/api/tags', { method: 'GET' }, 5000);
    const info = installed.models?.find(item => item.name === model || item.model === model);
    if (typeof info?.digest !== 'string' || !/^(?:sha256:)?[a-f0-9]{64}$/u.test(info.digest)) {
      throw new Error('Configured Ollama model is missing or has no verifiable digest');
    }
    return info.digest;
  }
  async function embed(input, revision) {
    const { embeddings } = await getJson('/api/embed', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, input, truncate: false })
    }, 90_000);
    if (await identify() !== revision) throw new Error('Ollama model digest changed during inference');
    return embeddings;
  }
  return {
    name, dimensions, revision: 'ollama:' + model, preprocessing: prompts.fingerprint, identify,
    embedDocuments: (documents, revision) => embed(documents.map(text => prompts.document + text), revision),
    async embedQuery(query, revision) { return (await embed([prompts.query + query], revision))?.[0]; }
  };
}
