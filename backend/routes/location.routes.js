const express = require('express');
const { searchLocations, resolveLocation, placeLocation, previewRoute } = require('../controllers/location.controller');

const router = express.Router();
router.get('/search', searchLocations);
router.get('/resolve', require('../middleware/rateLimiter').placeLookupLimiter, resolveLocation);
// Accept only the opaque share code. Never follow the redirect server-side.
router.post('/shared-pin', require('../middleware/rateLimiter').placeLookupLimiter, async (req,res) => {
  const code = req.body?.code;
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{5,80}$/.test(code)) return res.sendStatus(400);
  try {
    const response = await fetch('https://maps.app.goo.gl/' + code, {
      redirect:'manual', signal:AbortSignal.timeout(3500),
    });
    await response.body?.cancel();
    const target = new URL(response.headers.get('location'));
    if (target.protocol === 'https:' && ['www.google.com','google.com','maps.google.com'].includes(target.host) &&
        !target.username && !target.password && (target.host === 'maps.google.com' || target.pathname.startsWith('/maps/'))) {
      return res.json({success:true,data:{url:target.href}});
    }
  } catch { /* user can still paste coordinates */ }
  return res.status(422).json({success:false,message:'Copy the coordinates from Google Maps.'});
});
router.post('/route', require('../middleware/rateLimiter').placeLookupLimiter, previewRoute);
router.get('/place/:id', require('../middleware/rateLimiter').placeLookupLimiter, placeLocation);

module.exports = router;
