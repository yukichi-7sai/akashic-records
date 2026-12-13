import { createHash } from 'node:crypto';
import { z } from 'zod';

export const SCHEMA_VERSION = 1;
export const scopeSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/u)
  .refine(name => !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/iu.test(name), 'Reserved path component');
export const idSchema = z.string().regex(/^[a-f0-9]{64}$/u);
export const key = z.string().min(1).max(512).regex(/^[^\u0000-\u001f\u007f]+$/u);
export const timestamp = z.iso.datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)));
const line = z.string().min(1).max(20_000).refine(text => !text.includes('\0'));
const lines = z.array(line).max(32);
export const anchorSchema = z.strictObject({ source: key, conversation_id: key, message_id: key });
export const message = z.strictObject({
  record_type: z.literal('conversation_message'),
  ...anchorSchema.shape,
  sent_at: timestamp,
  sequence: z.int().nonnegative().optional(),
  parent_message_id: key.optional(),
  conversation_title: key.optional(),
  device: key.optional(),
  model: key.optional(),
  role: z.enum(['user', 'assistant', 'tool', 'system']),
  text: z.string().max(1_000_000)
});
export const experience = z.strictObject({
  record_type: z.literal('experience'),
  experience_key: key,
  source: key.optional(),
  device: key.optional(),
  model: key.optional(),
  created_at: timestamp,
  kind: z.enum(['decision', 'finding', 'experiment', 'hypothesis', 'issue', 'preference', 'constraint', 'event']),
  status: z.enum(['confirmed', 'tentative', 'open', 'resolved']),
  title: line,
  summary: line,
  project: line.optional(),
  tags: lines.optional(),
  applies_to: line.optional(),
  rejected_alternatives: z.array(z.strictObject({ option: line, reason: line })).max(32).optional(),
  implementation_status: z.enum(['planned', 'in_progress', 'implemented', 'failed', 'rolled_back', 'cancelled']).optional(),
  outcome: line.optional(),
  verification_status: z.enum(['untested', 'passed', 'failed', 'inconclusive']).optional(),
  verification: line.optional(),
  verified_at: timestamp.optional(),
  revision_reason: line.optional(),
  author: key.optional(),
  origin: z.enum(['user_statement', 'assistant_suggestion', 'inference', 'observation', 'import']).optional(),
  valid_from: timestamp.optional(),
  valid_until: timestamp.optional(),
  open_questions: lines.optional(),
  next_actions: lines.optional(),
  artifacts: z.array(z.strictObject({ name: key, location: line.optional(), version: key.optional() })).max(32).optional(),
  rationale: line.optional(),
  observations: lines.optional(),
  attempts: lines.optional(),
  uncertainties: lines.optional(),
  legacy: z.strictObject({
    id: idSchema,
    supersedes: idSchema.optional(),
    project: line.optional(),
    tags: lines,
    unresolved_sources: lines
  }).optional(),
  supersedes: idSchema.optional()
});
const link = z.strictObject({
  record_type: z.literal('source_link'),
  experience_id: idSchema,
  target: anchorSchema,
  created_at: timestamp
});
export const recordLink = z.strictObject({
  record_type: z.literal('record_link'),
  from_id: idSchema,
  to_id: idSchema,
  relation: z.enum(['related', 'supports', 'contradicts', 'implements', 'verifies', 'follows', 'blocks', 'resolves']),
  note: line.optional(),
  created_at: timestamp
});

function validPeriod(row) {
  return !row.valid_until || !row.valid_from || Date.parse(row.valid_from) < Date.parse(row.valid_until);
}
const recordTypes = [message, experience, link, recordLink];
export const inputSchema = z.discriminatedUnion('record_type', recordTypes)
  .refine(validPeriod, 'Invalid validity interval');
const envelope = { schema_version: z.literal(SCHEMA_VERSION), id: idSchema, scope: scopeSchema };
export const rowSchema = z.discriminatedUnion('record_type', recordTypes.map(s => s.extend(envelope)))
  .refine(validPeriod, 'Invalid validity interval');
export const digest = data => createHash('sha256').update(data).digest('hex');

const monthFmt = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit' });
export function monthOf(input) {
  const parts = Object.fromEntries(monthFmt.formatToParts(new Date(input)).map(p => [p.type, p.value]));
  const year = parts.year.padStart(4, '0');
  if (!/^\d{4}$/u.test(year)) throw new Error('Year outside storage range');
  return year + '-' + parts.month;
}
const anchorKey = a => [a.source, a.conversation_id, a.message_id];
export const messageId = (scope, anchor) => digest(JSON.stringify([scope, 'conversation_message', ...anchorKey(anchor)]));
function rowId(scope, row) {
  if (row.record_type === 'conversation_message') return messageId(scope, row);
  if (row.record_type === 'experience') {
    // Older notes have no registering service. Preserve their IDs and inbound links.
    const identity = row.source === undefined ? [row.experience_key] : [row.source, row.experience_key];
    return digest(JSON.stringify([scope, row.record_type, ...identity]));
  }
  if (row.record_type === 'record_link') return digest(JSON.stringify([scope, row.record_type, row.from_id, row.relation, row.to_id]));
  return digest(JSON.stringify([scope, row.record_type, row.experience_id, ...anchorKey(row.target)]));
}
export function makeRow(scope, input) {
  const row = inputSchema.parse(input);
  return { ...row, schema_version: SCHEMA_VERSION, id: rowId(scopeSchema.parse(scope), row), scope };
}
export function parseRow(value, scope, month) {
  const row = rowSchema.parse(value);
  if (row.scope !== scope || row.id !== rowId(scope, row) || month !== monthOf(row.sent_at ?? row.created_at)) {
    throw new Error('Record identity, scope or month does not match storage');
  }
  return row;
}
