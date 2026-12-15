/** Reads "1h 30m", "1h30", "90m", "1:30", "1.5" or "1,5" as minutes. A plain number is hours. NaN if unreadable. */
export function parseMinutes(text) {
  const v = text.trim().toLowerCase().replace(',', '.');
  let m;
  if ((m = v.match(/^(\d+):([0-5]\d)$/))) return +m[1] * 60 + +m[2];
  if ((m = v.match(/^(\d+)\s*h\s*(\d+)\s*m?$/))) return +m[1] * 60 + +m[2];
  if ((m = v.match(/^(\d*\.?\d+)\s*h?$/))) return Math.round(+m[1] * 60);
  if ((m = v.match(/^(\d+)\s*m$/))) return +m[1];
  return NaN;
}

export function formatMinutes(total) {
  const h = Math.floor(total / 60);
  const m = total % 60;
  return [h && `${h}h`, (m || !h) && `${m}m`].filter(Boolean).join(' ');
}

export function formatClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n) => String(n).padStart(2, '0');
  return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

/** Today in the person's own time zone, as YYYY-MM-DD. */
export function today(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
