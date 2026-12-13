import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { ollamaProfiles, ollamaProvider } from './ollama.mjs';
import { ruriProvider } from './ruri.mjs';

const label = z.string().min(1).max(100);
const common = { name: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/u), dimensions: z.number().int().min(1).max(4096) };
const provider = z.discriminatedUnion('provider', [
  z.strictObject({ ...common, provider: z.literal('ollama'), model: label, url: z.string().url(), profile: z.enum(ollamaProfiles).optional() }),
  z.strictObject({ ...common, provider: z.literal('ruri-v3'), python: z.string().min(1), checkpoint: z.string().min(1), revision: label })
]);
const configuration = z.strictObject({ models: z.array(provider).max(8) });

export function parseModels(raw) {
  return configuration.parse(raw).models.map(model => model.provider === 'ollama' ? ollamaProvider(model) : ruriProvider(model));
}
export const loadModels = path => parseModels(JSON.parse(readFileSync(path, 'utf8')));
