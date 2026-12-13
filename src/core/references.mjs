import { messageId } from './schema.mjs';
import { timeOf } from './selection.mjs';

function resolveSource(rows, link) {
  return { link, message: rows.get(messageId(link.scope, link.target)) ?? null };
}

export function sources({ rows }, { id }) {
  if (rows.get(id)?.record_type !== 'experience') return [];
  const result = [];
  for (const link of rows.values()) {
    if (link.record_type === 'source_link' && link.experience_id === id) result.push(resolveSource(rows, link));
  }
  return result;
}

export function context({ rows }, { id, before, after }) {
  const anchor = rows.get(id);
  if (anchor?.record_type !== 'conversation_message') return null;
  const messages = [...rows.values()].filter(r => r.record_type === 'conversation_message' &&
    r.source === anchor.source && r.conversation_id === anchor.conversation_id);
  const sequenced = messages.every(r => r.sequence !== undefined);
  // Incomplete sequence metadata cannot define a consistent pairwise ordering.
  // Stable sorting preserves file order for equal timestamps.
  messages.sort((a, b) => (sequenced ? a.sequence - b.sequence : 0) || timeOf(a) - timeOf(b));
  const at = messages.indexOf(anchor);
  const start = Math.max(0, at - before);
  const end = at + after + 1;
  return {
    anchor, before: messages.slice(start, at), after: messages.slice(at + 1, end),
    has_more_before: start > 0, has_more_after: end < messages.length,
    order: sequenced ? 'sequence' : 'sent_at'
  };
}

export function history({ rows }, { id, offset, limit }) {
  let first = rows.get(id);
  if (first?.record_type !== 'experience') return null;
  // The store verifies that each chain is acyclic and has at most one successor.
  while (first.supersedes) first = rows.get(first.supersedes);
  const successors = new Map();
  const links = new Map();
  for (const row of rows.values()) {
    if (row.record_type === 'experience' && row.supersedes) successors.set(row.supersedes, row);
    if (row.record_type === 'source_link') {
      if (!links.has(row.experience_id)) links.set(row.experience_id, []);
      links.get(row.experience_id).push(row);
    }
  }
  const chain = [];
  for (let next = first; next; next = successors.get(next.id)) chain.push(next);
  return {
    current_id: chain.at(-1).id, total: chain.length,
    next_offset: offset + limit < chain.length ? offset + limit : null,
    versions: chain.slice(offset, offset + limit).map(record => ({
      record, sources: (links.get(record.id) ?? []).map(link => resolveSource(rows, link))
    }))
  };
}
