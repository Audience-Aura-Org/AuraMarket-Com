// Read explicit pin coordinates locally. A map's @camera position need not
// be the selected address, and shortened links do not contain a pin.
export function mapAddress(query) {
  let text = query.trim();
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      if (!['maps.google.com', 'google.com', 'www.google.com', 'maps.apple.com'].includes(url.hostname)) return null;
      const place = url.pathname.match(/!3d(-?[\d.]+)!4d(-?[\d.]+)/);
      text = place ? place[1] + ',' + place[2] : url.searchParams.get('destination') || url.searchParams.get('query') || url.searchParams.get('q') || url.searchParams.get('ll') || '';
    } catch { return null; }
  }
  const pair = text.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (!pair) return null;
  const lat = Number(pair[1]), lng = Number(pair[2]);
  return lat >= 1.6 && lat <= 13.1 && lng >= 8.4 && lng <= 16.2 ? { lat, lng } : null;
}
