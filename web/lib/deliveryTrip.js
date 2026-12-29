export const stopFields = ['address_id', 'street', 'landmark', 'location', 'city', 'district', 'quartier', 'zone_id', 'name', 'phone', 'email'];

export function swapStops(form) {
  const next = { ...form };
  for (const field of stopFields) {
    next['pickup_' + field] = form['dropoff_' + field];
    next['dropoff_' + field] = form['pickup_' + field];
  }
  return next;
}

export function missingStop(form, prefix) {
  return [
    !form[prefix + '_location'] && 'a map address',
    !form[prefix + '_zone_id'] && 'a supported address',
    !form[prefix + '_name']?.trim() && 'a name',
    !form[prefix + '_phone']?.trim() && 'a phone number',
  ].filter(Boolean);
}

export function sortQuotes(quotes, mode) {
  const minutes = q => Number(q.estimated_delivery_minutes) > 0 ? Number(q.estimated_delivery_minutes) : Infinity;
  return [...quotes].sort((a,b) => (mode === 'fast' && minutes(a) - minutes(b)) || a.price - b.price);
}

/** "~42 min", "~1h 25 min", plus "rider nearby" when timed from a live rider position. */
export function etaLabel(q) {
  const min = Math.round(Number(q?.estimated_delivery_minutes));
  if (!Number.isFinite(min) || min < 1 || min > 3 * 24 * 60) return '';
  const h = Math.floor(min / 60), m = min % 60;
  const text = min < 60 ? `~${min} min` : m ? `~${h}h ${m} min` : `~${h}h`;
  return q.eta_basis === 'rider' ? `${text} · rider nearby` : text;
}
