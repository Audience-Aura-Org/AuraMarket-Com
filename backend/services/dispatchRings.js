/**
 * services/dispatchRings.js
 * How far from the pickup the dispatcher looks for a rider. The search starts
 * in a small ring and widens one ring per step; after the last ring there is no
 * distance limit (every online rider of the agency, as before rings existed).
 *
 *   DISPATCH_RINGS_KM      comma list of ring radii in km (default 3,6,10)
 *   DISPATCH_RING_SECONDS  seconds spent in each ring (default 60)
 */
const DEFAULT_RINGS = [3, 6, 10];
const DEFAULT_STEP = 60;

const ringConfig = () => {
  const parsed = String(process.env.DISPATCH_RINGS_KM || '').split(',').map(Number).filter((n) => Number.isFinite(n) && n > 0);
  const step = Number(process.env.DISPATCH_RING_SECONDS);
  return {
    rings: parsed.length ? parsed.sort((a, b) => a - b) : DEFAULT_RINGS,
    stepSeconds: Number.isFinite(step) && step > 0 ? step : DEFAULT_STEP,
  };
};

/** Current search radius in km, or Infinity once the rings are exhausted. */
const ringRadiusKm = (searchStartedAt, now = new Date()) => {
  const { rings, stepSeconds } = ringConfig();
  const start = searchStartedAt ? new Date(searchStartedAt).getTime() : NaN;
  if (!Number.isFinite(start)) return rings[0];
  const index = Math.floor(Math.max(0, now.getTime() - start) / 1000 / stepSeconds);
  return index >= rings.length ? Infinity : rings[index];
};

module.exports = { ringRadiusKm, ringConfig };
