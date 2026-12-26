// Server time and Mongo row id make history snapshots and live events mergeable.
export const HISTORY_LIMIT = 500;
export const COMMAND_LIMIT = 10;

export function validSample(row) {
  return !!row && typeof row._id === 'string' && Number.isFinite(Date.parse(row.ts)) &&
    Number.isFinite(row.temperature) && Number.isFinite(row.humidity);
}

export function mergeHistory(base = [], incoming = [], limit = HISTORY_LIMIT, since = -Infinity) {
  const rows = new Map();
  for (const row of [...base, ...incoming]) {
    if (validSample(row) && Date.parse(row.ts) >= since) rows.set(row._id, row);
  }
  return [...rows.values()].sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts) ||
    a._id.localeCompare(b._id)).slice(-limit);
}

// A slow GET or POST response must not overwrite a newer SSE terminal ack.
export function mergeCommands(base = [], incoming = []) {
  const commands = new Map();
  for (const row of [...base, ...incoming]) {
    if (!row || typeof row._id !== 'string') continue;
    const current = commands.get(row._id);
    if (current && ((current.status !== 'pending' && row.status === 'pending') ||
        (current.status === 'pending' && row.status === 'pending' && current.attempts > row.attempts))) continue;
    commands.set(row._id, row);
  }
  return [...commands.values()].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
    b._id.localeCompare(a._id)).slice(0, COMMAND_LIMIT);
}

export function chartPoints(rows, metric, width = 300, height = 72) {
  if (!rows.length) return '';
  const min = Math.min(...rows.map(r => r[metric]));
  const max = Math.max(...rows.map(r => r[metric]));
  const start = Date.parse(rows[0].ts), end = Date.parse(rows.at(-1).ts);
  return rows.map(r => {
    const x = end === start ? width / 2 : 3 + (Date.parse(r.ts) - start) / (end - start) * (width - 6);
    const y = max === min ? height / 2 : height - 4 - (r[metric] - min) / (max - min) * (height - 8);
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  }).join(' ');
}
