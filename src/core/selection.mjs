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
    row.outcome, row.verification, row.revision_reason, ...(row.legacy?.unresolved_sources ?? [])
  ].filter(Boolean).join('\n');
}

export function boundary(value, end = false) {
  if (value.length !== 10) return Date.parse(value);
  return Date.parse(value + (end ? 'T23:59:59.999+09:00' : 'T00:00:00+09:00'));
}

// Apply exact field matches before truncating either literal or semantic rankings.
export function predicate({ from, through, tag, project, applies_to, ...exact } = {}) {
  const start = from ? boundary(from) : -Infinity;
  const end = through ? boundary(through, true) : Infinity;
  if (end < start) throw new Error('Inverted date range');
  const entries = Object.entries(exact).filter(([, value]) => value !== undefined);
  const matches = (text, expected) => text !== undefined && normalize(text) === normalize(expected);
  return row => {
    if (timeOf(row) < start || timeOf(row) > end) return false;
    if (project && !matches(projectOf(row), project)) return false;
    if (tag && !tagsOf(row).some(value => matches(value, tag))) return false;
    if (applies_to && !matches(row.applies_to, applies_to)) return false;
    return entries.every(([field, value]) => row[field] === value);
  };
}
