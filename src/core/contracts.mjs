import { z } from 'zod';
import { idSchema, inputSchema, scopeSchema } from './schema.mjs';

const querySchema = z.string().trim().min(1).max(500).refine(q => !q.includes('\0'));
export const searchInput = z.strictObject({ scope: scopeSchema, query: querySchema, limit: z.int().min(1).max(20).default(5) });
export const readInput = z.strictObject({ scope: scopeSchema, id: idSchema });
export const appendInput = z.strictObject({ scope: scopeSchema, record: inputSchema });
