/**
 * Recently chosen places, kept on this device per account (like ride-hailing
 * apps' "recent" list). Only what is needed to choose the place again: name,
 * quartier, city, zone and the exact point. Newest first, at most MAX.
 */
const MAX = 6;
const key = (owner) => 'aura.recentPlaces.' + (owner || 'guest');

const same = (a, b) => a.location && b.location
  && Math.abs(a.location.lat - b.location.lat) < 0.0002 && Math.abs(a.location.lng - b.location.lng) < 0.0002;

export function readRecentPlaces(owner) {
  try {
    const list = JSON.parse(localStorage.getItem(key(owner)) || '[]');
    return Array.isArray(list) ? list.filter((p) => p?.location && p.zone_id) : [];
  } catch { return []; }
}

export function rememberPlace(owner, spot) {
  if (!spot?.location || !spot.zone_id || spot.address_id) return; // saved addresses have their own list
  const entry = {
    place_name: spot.place_name || '', quartier: spot.quartier || '', city: spot.city || '', district: spot.district || '',
    zone_id: spot.zone_id, location: { lat: spot.location.lat, lng: spot.location.lng, source: 'saved' },
  };
  try {
    const next = [entry, ...readRecentPlaces(owner).filter((p) => !same(p, entry))].slice(0, MAX);
    localStorage.setItem(key(owner), JSON.stringify(next));
  } catch { /* storage full or blocked: recents are optional */ }
}

export function forgetPlace(owner, spot) {
  try {
    localStorage.setItem(key(owner), JSON.stringify(readRecentPlaces(owner).filter((p) => !same(p, spot))));
  } catch { /* optional */ }
}
