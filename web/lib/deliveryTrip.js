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
