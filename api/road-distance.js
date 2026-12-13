// Server-side Vercel Serverless Function for secure Google Maps Routes API / OSRM Driving Distance
// Private API key (GOOGLE_MAPS_API_KEY) stays strictly on the server and is never exposed to frontend code.

function isValidCoord(lat, lng) {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(lat === 0 && lng === 0)
  );
}

async function computeGoogleRoutesV2(apiKey, originLat, originLng, destLat, destLng, destAddress) {
  const destination = isValidCoord(destLat, destLng)
    ? { location: { latLng: { latitude: destLat, longitude: destLng } } }
    : { address: destAddress };

  const res = await fetch('https://routes.googleapis.com/directions/v2:computeRoutes', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': 'routes.distanceMeters,routes.duration',
    },
    body: JSON.stringify({
      origin: {
        location: {
          latLng: { latitude: originLat, longitude: originLng },
        },
      },
      destination,
      travelMode: 'DRIVE',
      routingPreference: 'TRAFFIC_UNAWARE',
      units: 'METRIC',
    }),
  });

  if (!res.ok) {
    throw new Error(`Google Routes API HTTP ${res.status}`);
  }

  const data = await res.json();
  const route = Array.isArray(data?.routes) ? data.routes[0] : null;
  if (!route || typeof route.distanceMeters !== 'number') {
    return { distanceKm: null, status: 'ROUTE_UNAVAILABLE', error: 'No driving route found', provider: 'google_routes_v2' };
  }

  const durationSec = typeof route.duration === 'string'
    ? parseInt(route.duration.replace('s', ''), 10) || 0
    : 0;

  return {
    distanceKm: Math.round((route.distanceMeters / 1000) * 10) / 10,
    durationMinutes: durationSec > 0 ? Math.max(1, Math.round(durationSec / 60)) : null,
    status: 'OK',
    provider: 'google_routes_v2',
  };
}

async function computeGoogleDirectionsLegacy(apiKey, originLat, originLng, destLat, destLng, destAddress) {
  const destParam = isValidCoord(destLat, destLng)
    ? `${destLat},${destLng}`
    : encodeURIComponent(destAddress);
  const url = `https://maps.googleapis.com/maps/api/directions/json?origin=${originLat},${originLng}&destination=${destParam}&mode=driving&key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Google Directions HTTP ${res.status}`);
  }

  const data = await res.json();
  if (data?.status === 'OK' && data?.routes?.[0]?.legs?.[0]?.distance?.value != null) {
    const meters = Number(data.routes[0].legs[0].distance.value);
    const durSec = Number(data.routes[0].legs[0].duration?.value ?? 0);
    return {
      distanceKm: Math.round((meters / 1000) * 10) / 10,
      durationMinutes: durSec > 0 ? Math.max(1, Math.round(durSec / 60)) : null,
      status: 'OK',
      provider: 'google_directions',
    };
  }

  return {
    distanceKm: null,
    status: 'ROUTE_UNAVAILABLE',
    error: `No driving route found (${data?.status || 'UNKNOWN'})`,
    provider: 'google_directions',
  };
}

async function computeOsrmDrivingRoute(originLat, originLng, destLat, destLng) {
  const url = `https://router.project-osrm.org/route/v1/driving/${originLng},${originLat};${destLng},${destLat}?overview=false&alternatives=false`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) {
    return { distanceKm: null, status: 'ROUTE_UNAVAILABLE', error: 'Road routing service unavailable', provider: 'osrm_driving' };
  }

  const data = await res.json();
  if (data?.code === 'Ok' && Array.isArray(data.routes) && data.routes.length > 0 && typeof data.routes[0].distance === 'number') {
    const meters = data.routes[0].distance;
    const durSec = typeof data.routes[0].duration === 'number' ? data.routes[0].duration : 0;
    return {
      distanceKm: Math.round((meters / 1000) * 10) / 10,
      durationMinutes: durSec > 0 ? Math.max(1, Math.round(durSec / 60)) : null,
      status: 'OK',
      provider: 'osrm_driving',
    };
  }

  return { distanceKm: null, status: 'ROUTE_UNAVAILABLE', error: 'No driving route available', provider: 'osrm_driving' };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const input = req.method === 'POST' ? (req.body || {}) : (req.query || {});
  const originLat = Number(input.originLat);
  const originLng = Number(input.originLng);
  const destLat = Number(input.destLat);
  const destLng = Number(input.destLng);
  const destAddress = typeof input.destAddress === 'string' ? input.destAddress.trim() : '';

  if (!isValidCoord(originLat, originLng)) {
    res.status(400).json({ distanceKm: null, status: 'INVALID_COORDINATES', error: 'Valid origin coordinates are required' });
    return;
  }

  if (!isValidCoord(destLat, destLng) && !destAddress) {
    res.status(400).json({ distanceKm: null, status: 'INVALID_COORDINATES', error: 'Valid destination coordinates or address required' });
    return;
  }

  if (isValidCoord(destLat, destLng) && Math.abs(originLat - destLat) < 1e-6 && Math.abs(originLng - destLng) < 1e-6) {
    res.status(200).json({ distanceKm: 0, durationMinutes: 0, status: 'OK' });
    return;
  }

  const googleApiKey = process.env.GOOGLE_MAPS_API_KEY;

  if (googleApiKey && googleApiKey.trim()) {
    try {
      const result = await computeGoogleRoutesV2(googleApiKey.trim(), originLat, originLng, destLat, destLng, destAddress);
      res.status(200).json(result);
      return;
    } catch {
      try {
        const legacyResult = await computeGoogleDirectionsLegacy(googleApiKey.trim(), originLat, originLng, destLat, destLng, destAddress);
        res.status(200).json(legacyResult);
        return;
      } catch {
        // Fall through to OSRM if Google Routes/Directions failed at network level
      }
    }
  }

  if (!isValidCoord(destLat, destLng)) {
    res.status(200).json({ distanceKm: null, status: 'INVALID_COORDINATES', error: 'Destination coordinates unavailable for road routing' });
    return;
  }

  try {
    const osrmResult = await computeOsrmDrivingRoute(originLat, originLng, destLat, destLng);
    res.status(200).json(osrmResult);
  } catch {
    res.status(200).json({ distanceKm: null, status: 'ROUTE_UNAVAILABLE', error: 'Unable to calculate road distance' });
  }
}
