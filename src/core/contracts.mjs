import { z } from 'zod';
import { experience, idSchema, inputSchema, key, message, recordLink, scopeSchema, timestamp } from './schema.mjs';

const querySchema = z.string().trim().min(1).max(500).refine(q => !q.includes('\0'));
const dateOrTime = z.union([z.iso.date(), timestamp]);
const sourceFilter = z.union([key, z.array(key).min(1).max(64)]);
const readAccess = { scope: scopeSchema, read_pin: z.string().optional().describe('Read PIN for this scope, if required.') };
const writeAccess = { ...readAccess, pin: z.string().optional().describe('Write PIN for the selected folder, including leading zeroes.') };
export const listInput = z.strictObject({ read_pins: z.record(scopeSchema, z.string()).optional() });
export const filtersSchema = z.strictObject({
  record_type: z.enum(['conversation_message', 'experience']).optional(),
  project: key.optional(),
  tag: key.optional(),
  applies_to: key.optional(),
  kind: experience.shape.kind.optional(),
  status: experience.shape.status.optional(),
  implementation_status: experience.shape.implementation_status,
  verification_status: experience.shape.verification_status,
  author: key.optional(),
  origin: experience.shape.origin,
  validity: z.enum(['active', 'upcoming', 'expired', 'all']).optional(),
  verified_from: dateOrTime.optional(),
  verified_through: dateOrTime.optional(),
  artifact: key.optional(),
  has_open_items: z.boolean().optional(),
  failed: z.boolean().optional(),
  source: sourceFilter.optional().describe('Registering service of a message or experience. Any of the selected services.'),
  evidence_source: sourceFilter.optional().describe('Experiences with a direct source link to any selected service, including pending links.'),
  conversation_id: key.optional(),
  device: key.optional(),
  model: key.optional(),
  role: message.shape.role.optional(),
  month_day: z.string().regex(/^\d{2}-\d{2}$/u).refine(value => z.iso.date().safeParse('2000-' + value).success).optional(),
  from: dateOrTime.optional(),
  through: dateOrTime.optional()
});
export const searchInput = z.strictObject({
  ...readAccess, query: querySchema.optional(), filters: filtersSchema.optional(), as_of: dateOrTime.optional(),
  limit: z.int().min(1).max(20).default(5)
}).refine(v => v.query || v.as_of || Object.values(v.filters ?? {}).some(x => x !== undefined), 'Provide a query, a time or a filter');
export const readInput = z.strictObject({ ...readAccess, id: idSchema, as_of: dateOrTime.optional() });
export const contextInput = readInput.extend({
  before: z.int().min(0).max(20).default(3), after: z.int().min(0).max(20).default(3)
});
export const page = { offset: z.int().min(0).default(0), limit: z.int().min(1).max(50).default(10) };
export const historyInput = readInput.extend(page);
export const relatedInput = readInput.extend({
  ...page,
  direction: z.enum(['incoming', 'outgoing', 'both']).default('both'),
  relation: z.enum([...recordLink.shape.relation.options, 'source', 'supersedes', 'reply_to']).optional()
});
export const timelineInput = z.strictObject({
  ...page, ...readAccess, query: querySchema.optional(), filters: filtersSchema.optional(),
  as_of: dateOrTime.optional(), related_to: idSchema.optional(),
  include_revisions: z.boolean().default(true), order: z.enum(['asc', 'desc']).default('asc')
});
export const appendInput = z.strictObject({ ...writeAccess, record: inputSchema });
export const checkpointInput = z.strictObject({ ...readAccess, source: key, conversation_id: key });
export const batchInput = checkpointInput.extend({
  ...writeAccess,
  messages: z.array(message.omit({ record_type: true, source: true, conversation_id: true })).min(1).max(500),
  checkpoint: z.strictObject({ expected_message_id: key.nullable(), new_message_id: key }).optional()
}).refine(({ scope, source, conversation_id, messages, checkpoint }) =>
  Buffer.byteLength(JSON.stringify({ scope, source, conversation_id, messages, checkpoint })) <= 8 * 1024 * 1024,
  'Batch exceeds 8 MiB');
