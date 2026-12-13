import { z } from 'zod';
import { experience, idSchema, inputSchema, key, message, scopeSchema, timestamp } from './schema.mjs';

const querySchema = z.string().trim().min(1).max(500).refine(q => !q.includes('\0'));
const dateOrTime = z.union([z.iso.date(), timestamp]);
export const filtersSchema = z.strictObject({
  record_type: z.enum(['conversation_message', 'experience']).optional(),
  project: key.optional(),
  tag: key.optional(),
  applies_to: key.optional(),
  kind: experience.shape.kind.optional(),
  status: experience.shape.status.optional(),
  implementation_status: experience.shape.implementation_status,
  verification_status: experience.shape.verification_status,
  source: key.optional(),
  conversation_id: key.optional(),
  role: message.shape.role.optional(),
  from: dateOrTime.optional(),
  through: dateOrTime.optional()
});
export const searchInput = z.strictObject({
  scope: scopeSchema, query: querySchema.optional(), filters: filtersSchema.optional(),
  limit: z.int().min(1).max(20).default(5)
}).refine(v => v.query || Object.values(v.filters ?? {}).some(x => x !== undefined), 'Provide a query or a filter');
export const readInput = z.strictObject({ scope: scopeSchema, id: idSchema });
export const appendInput = z.strictObject({ scope: scopeSchema, record: inputSchema });
