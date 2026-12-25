const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
export const money = (n) => (Number.isFinite(n) ? usd.format(n) : '');
export const range = (p) => (!p || !Number.isFinite(p.low) ? '' : p.low === p.high ? money(p.low) : `${money(p.low)} – ${money(p.high)}`);

// Dates from date fields are "2024-05-01"; read them as local days.
export const day = (iso) => {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? iso + 'T12:00:00' : iso);
  return isNaN(d) ? '' : d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
};
export const localToday = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const newValue = (w) => w.manualNew ?? w.info?.new_price?.low ?? null;
export const resaleValue = (w) => w.manualResale ?? w.info?.resale_price?.typical ?? null;
export const title = (w) => [w.brand, w.model].filter(Boolean).join(' ') || 'Unnamed watch';

export function serviceDue(w) {
  if (!w.lastService || !w.serviceYears) return null;
  const d = new Date(w.lastService + 'T12:00:00');
  if (isNaN(d)) return null;
  d.setFullYear(d.getFullYear() + w.serviceYears);
  return d;
}

// "3 years, 2 months" since the watch was acquired.
export function ownedFor(iso, now = new Date()) {
  if (!iso) return '';
  const d = new Date(iso + 'T00:00:00');
  if (isNaN(d) || d > now) return '';
  let months = (now.getFullYear() - d.getFullYear()) * 12 + now.getMonth() - d.getMonth();
  if (now.getDate() < d.getDate()) months--;
  const say = (n, unit) => (n ? `${n} ${unit}${n === 1 ? '' : 's'}` : '');
  if (months < 1) { const days = Math.floor((now - d) / 864e5); return days < 1 ? 'since today' : say(days, 'day'); }
  return [say(Math.floor(months / 12), 'year'), say(months % 12, 'month')].filter(Boolean).join(', ');
}

export const SORTS = {
  recent: ['Newest first', (a, b) => b.addedAt.localeCompare(a.addedAt)],
  acquired: ['Date acquired', (a, b) => (b.acquired || '').localeCompare(a.acquired || '')],
  value: ['Highest value', (a, b) => (resaleValue(b) ?? -1) - (resaleValue(a) ?? -1)],
  brand: ['Brand A–Z', (a, b) => title(a).localeCompare(title(b))],
  rest: ['Longest unworn', (a, b) => (a.worn?.at(-1) ?? '').localeCompare(b.worn?.at(-1) ?? '')],
};
