import { messageId } from './schema.mjs';
import { documentText, newest, normalize, predicate, timeOf, validityOf } from './selection.mjs';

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

export function history({ rows, replaced, at }, { id, offset, limit }) {
  let first = rows.get(id);
  if (first?.record_type !== 'experience') return null;
  // The store verifies that each chain is acyclic and has at most one successor.
  while (first.supersedes && rows.has(first.supersedes)) first = rows.get(first.supersedes);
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
    effective_id: chain.find(r => !replaced.has(r.id) && validityOf(r, at) === 'active')?.id ?? null,
    next_offset: offset + limit < chain.length ? offset + limit : null,
    versions: chain.slice(offset, offset + limit).map(record => ({
      record, sources: (links.get(record.id) ?? []).map(link => resolveSource(rows, link))
    }))
  };
}

function neighbors(rows, id) {
  const links = [];
  function add(from, to, relation, link) {
    if (from === to || (id !== from && id !== to)) return;
    const outgoing = from === id;
    const record = rows.get(outgoing ? to : from);
    if (!record) return;
    links.push({ direction: outgoing ? 'outgoing' : 'incoming', relation, record, ...(link && { link }) });
  }
  for (const row of rows.values()) {
    switch (row.record_type) {
      case 'record_link':
        add(row.from_id, row.to_id, row.relation, row);
        break;
      case 'source_link':
        add(row.experience_id, messageId(row.scope, row.target), 'source', row);
        break;
      case 'experience':
        if (row.supersedes) add(row.id, row.supersedes, 'supersedes');
        break;
      case 'conversation_message':
        if (row.parent_message_id) {
          add(row.id, messageId(row.scope, { ...row, message_id: row.parent_message_id }), 'reply_to');
        }
        break;
    }
  }
  return links;
}

function page(items, { offset, limit }) {
  return {
    total: items.length, next_offset: offset + limit < items.length ? offset + limit : null,
    items: items.slice(offset, offset + limit)
  };
}

export function related({ rows }, request) {
  const { id, relation, direction } = request;
  if (!['experience', 'conversation_message'].includes(rows.get(id)?.record_type)) return null;
  const matches = neighbors(rows, id)
    .filter(item => (!relation || relation === item.relation) && (direction === 'both' || item.direction === direction))
    .sort((a, b) => newest(a.record, b.record) || a.relation.localeCompare(b.relation));
  return page(matches, request);
}

export function timeline({ rows, replaced, at }, request) {
  const { query, filters, order, include_revisions, related_to } = request;
  if (related_to && !rows.has(related_to)) return page([], request);
  const ids = related_to && new Set([related_to, ...neighbors(rows, related_to).map(edge => edge.record.id)]);
  const matches = predicate(filters, { rows, at }, include_revisions ? 'all' : 'active');
  const text = query && normalize(query);
  const items = [];
  for (const record of rows.values()) {
    if (record.record_type !== 'experience' && record.record_type !== 'conversation_message') continue;
    if (ids && !ids.has(record.id)) continue;
    if (!include_revisions && replaced.has(record.id)) continue;
    if (matches(record) && (!text || normalize(documentText(record)).includes(text))) items.push(record);
  }
  items.sort(order === 'desc' ? newest : (a, b) => newest(b, a));
  const result = page(items, request);
  result.items = result.items.map(record => record.record_type === 'experience'
    ? { record, superseded: replaced.has(record.id), validity: validityOf(record, at) }
    : { record });
  return result;
}
