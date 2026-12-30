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
  const phases=['sent','accepted','running'];
  for (const row of [...base, ...incoming]) {
    if (!row || typeof row._id !== 'string') continue;
    const current = commands.get(row._id);
    if (current && ((current.status !== 'pending' && row.status === 'pending') ||
        (current.status === 'pending' && row.status === 'pending' && (current.attempts > row.attempts || phases.indexOf(current.phase)>phases.indexOf(row.phase))))) continue;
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

export const normalize = value => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[đĐ]/g, 'd').toLowerCase().trim();

export function fleetFilter(devices, { search = '', room = '', health = 'all', live = true } = {}) {
  const term = normalize(search);
  return devices.filter(d => {
    if (!normalize(`${d._id} ${d.name ?? ''} ${d.room ?? ''} ${d.location ?? ''} ${d.group ?? ''}`).includes(term)) return false;
    if (room === 'unassigned' ? !!d.room?.trim() : room.startsWith('assigned:') && d.room !== room.slice(9)) return false;
    if (health === 'all') return true;
    if (!live) return false; // unknown is not the same thing as offline
    if (health === 'online') return d.online === true;
    if (health === 'offline') return d.online !== true && d.lifecycle!=='pending';
    if (health === 'pending') return d.lifecycle==='pending';
    if (health === 'sensor') return d.online === true && d.sensorState === 'error';
    return false;
  });
}

// No implied interpolation through missing data: split a line across >60s
// gaps (the normal sensor reporting interval is 5s).
export function chartModel(rows, metric) {
  if (!rows.length) return null;
  const values = rows.map(r => r[metric]);
  const actualMin = Math.min(...values), actualMax = Math.max(...values);
  const mid = (actualMin+actualMax)/2;
  const span = Math.max(actualMax-actualMin, metric === 'temperature' ? 2 : 5);
  const lo = metric === 'humidity' ? Math.max(0, mid-span*0.6) : mid-span*0.6;
  const hi = metric === 'humidity' ? Math.min(100, mid+span*0.6) : mid+span*0.6;
  const start = Date.parse(rows[0].ts), end = Date.parse(rows.at(-1).ts);
  const point = r => [start === end ? 170 : 36 + 264*(Date.parse(r.ts)-start)/(end-start),
    8 + 66*(hi-r[metric])/(hi-lo)];
  const groups = [];
  for (const r of rows) {
    if (!groups.length || Date.parse(r.ts)-Date.parse(groups.at(-1).last.ts)>60000) groups.push({ points: [], last: r });
    const g = groups.at(-1);
    g.points.push(point(r));
    g.last = r;
  }
  return { lo, hi, min:actualMin, max:actualMax, average:values.reduce((sum,v)=>sum+v,0)/values.length,
    first:rows[0].ts,last:rows.at(-1).ts, groups:groups.map(g=>g.points), latest: values.at(-1) };
}
