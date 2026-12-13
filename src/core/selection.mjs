export const normalize = text => text.normalize('NFKC').toLowerCase();
export const timeOf = row => Date.parse(row.sent_at ?? row.created_at);
export const newest = (a, b) => timeOf(b) - timeOf(a) || a.id.localeCompare(b.id);

const projectOf = row => row.project ?? row.legacy?.project;
const tagsOf = row => row.tags ?? row.legacy?.tags ?? [];

export function documentText(row) {
  if (row.record_type === 'conversation_message') return [row.text, row.conversation_title].filter(Boolean).join('\n');
  return [
    row.title, row.summary, row.rationale, ...(row.observations ?? []), ...(row.attempts ?? []),
    ...(row.uncertainties ?? []), projectOf(row), ...tagsOf(row), row.applies_to,
    ...(row.rejected_alternatives ?? []).flatMap(item => [item.option, item.reason]),
    row.outcome, row.verification, row.revision_reason, row.author,
    ...(row.open_questions ?? []), ...(row.next_actions ?? []),
    ...(row.artifacts ?? []).flatMap(item => [item.name, item.location, item.version]),
    ...(row.legacy?.unresolved_sources ?? [])
  ].filter(Boolean).join('\n');
}

export function boundary(value, end = false) {
  if (value.length !== 10) return Date.parse(value);
  return Date.parse(value + (end ? 'T23:59:59.999+09:00' : 'T00:00:00+09:00'));
}

export function validityOf(row, at) {
  if (row.valid_from && Date.parse(row.valid_from) > at) return 'upcoming';
  if (row.valid_until && Date.parse(row.valid_until) <= at) return 'expired';
  return 'active';
}

// A scheduled correction leaves its predecessor effective until the start.
// Expiration never resurrects a superseded policy.
export function versionsAt(snapshot, now, asOf) {
  const at = asOf ? boundary(asOf, true) : now;
  const rows = asOf ? new Map([...snapshot.rows].filter(([, row]) => timeOf(row) <= at)) : snapshot.rows;
  const replaced = new Set();
  for (const row of rows.values()) {
    if (!row.supersedes || validityOf(row, at) === 'upcoming') continue;
    let previous = row.supersedes;
    while (previous && !replaced.has(previous)) {
      replaced.add(previous);
      previous = rows.get(previous)?.supersedes;
    }
  }
  return { ...snapshot, rows, replaced, at };
}

function range(from, through) {
  const start = from ? boundary(from) : -Infinity;
  const end = through ? boundary(through, true) : Infinity;
  if (end < start) throw new Error('Inverted date range');
  return value => value >= start && value <= end;
}

// Apply exact field matches before truncating either literal or semantic rankings.
export function predicate(filters = {}, { rows, at }, defaultValidity = 'active') {
  const { from, through, tag, project, applies_to, validity, verified_from, verified_through,
    has_open_items, failed, artifact, month_day, source, evidence_source, ...exact } = filters;
  const registered = source && new Set([source].flat());
  // Build this from the authorized, time-limited snapshot, not the text index.
  // Links can arrive after indexing, before their target, and on different revisions.
  const supported = evidence_source && new Set();
  if (supported) {
    const services = new Set([evidence_source].flat());
    for (const link of rows.values()) {
      if (link.record_type === 'source_link' && services.has(link.target.source)) supported.add(link.experience_id);
    }
  }
  const wanted = validity ?? defaultValidity;
  const recorded = range(from, through);
  const verified = range(verified_from, verified_through);
  const entries = Object.entries(exact).filter(([, value]) => value !== undefined);
  const matches = (text, expected) => text !== undefined && normalize(text) === normalize(expected);
  return row => {
    if (registered && !registered.has(row.source)) return false;
    if (supported && !supported.has(row.id)) return false;
    if (!recorded(timeOf(row))) return false;
    if (month_day && new Date(timeOf(row) + 9 * 3600_000).toISOString().slice(5, 10) !== month_day) return false;
    if (row.record_type === 'experience') {
      if (wanted !== 'all' && validityOf(row, at) !== wanted) return false;
      const open = row.status !== 'resolved' && Boolean(row.status === 'open' || row.open_questions?.length || row.next_actions?.length);
      const failure = ['failed', 'rolled_back'].includes(row.implementation_status) || row.verification_status === 'failed';
      if (has_open_items !== undefined && open !== has_open_items) return false;
      if (failed !== undefined && failure !== failed) return false;
    } else if (validity || has_open_items !== undefined || failed !== undefined) return false;
    if ((verified_from || verified_through) && !verified(Date.parse(row.verified_at))) return false;
    if (artifact && !row.artifacts?.some(item => matches(item.name, artifact))) return false;
    if (project && !matches(projectOf(row), project)) return false;
    if (tag && !tagsOf(row).some(value => matches(value, tag))) return false;
    if (applies_to && !matches(row.applies_to, applies_to)) return false;
    return entries.every(([field, value]) => row[field] === value);
  };
}
