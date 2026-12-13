// Server-side Vercel Serverless Function for Geocoding exact pharmacy registered addresses.
// Uses Google Geocoding API when server-side GOOGLE_MAPS_API_KEY is configured, otherwise OpenStreetMap Nominatim.

async function geocodeWithGoogle(apiKey, query) {
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(query)}&region=in&key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Google Geocode HTTP ${res.status}`);
  const data = await res.json();
  if (data?.status === 'OK' && data?.results?.[0]?.geometry?.location) {
    const loc = data.results[0].geometry.location;
    return {
      lat: Number(loc.lat),
      lng: Number(loc.lng),
      formattedAddress: data.results[0].formatted_address || query,
      status: 'OK',
      provider: 'google_geocoding',
    };
  }
  return null;
}

async function geocodeWithNominatim(query) {
  const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=in&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: {
      Accept: 'application/json',
      'User-Agent': 'MediStock-Healthcare-Web/1.0',
    },
  });
  if (!res.ok) throw new Error(`Nominatim HTTP ${res.status}`);
  const data = await res.json();
  if (Array.isArray(data) && data.length > 0) {
    const lat = Number(data[0].lat);
    const lng = Number(data[0].lon);
    if (Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0)) {
      return {
        lat,
        lng,
        formattedAddress: data[0].display_name || query,
        status: 'OK',
        provider: 'nominatim',
      };
    }
  }
  return null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'public, max-age=3600');

  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const input = req.method === 'POST' ? (req.body || {}) : (req.query || {});
  const address = typeof input.address === 'string' ? input.address.trim() : '';
  const city = typeof input.city === 'string' ? input.city.trim() : '';
  const state = typeof input.state === 'string' ? input.state.trim() : '';
  const pinCode = typeof input.pinCode === 'string' ? input.pinCode.trim() : '';

  const cleanedStreet = address
    .replace(/\b(shop|plot|flat|door|house|no\.?|#)\s*[a-z0-9\-\/]+,?/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^,+|,+$/g, '');

  const segments = address
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const tailLocality = segments.length > 1 ? segments[segments.length - 1] : '';

  const candidates = [
    [address, city, state, pinCode, 'India'].filter(Boolean).join(', '),
    cleanedStreet ? [cleanedStreet, city, state, pinCode, 'India'].filter(Boolean).join(', ') : '',
    tailLocality ? [tailLocality, city, state, pinCode, 'India'].filter(Boolean).join(', ') : '',
    [address, city, pinCode, 'India'].filter(Boolean).join(', '),
    [pinCode, city, state, 'India'].filter(Boolean).join(', '),
    [city, state, pinCode, 'India'].filter(Boolean).join(', '),
  ].filter((q, idx, arr) => Boolean(q) && arr.indexOf(q) === idx);

  if (candidates.length === 0) {
    res.status(400).json({ lat: null, lng: null, status: 'INVALID_ADDRESS', error: 'Address is required for geocoding' });
    return;
  }

  const googleApiKey = process.env.GOOGLE_MAPS_API_KEY;

  for (const query of candidates) {
    if (googleApiKey && googleApiKey.trim()) {
      try {
        const gRes = await geocodeWithGoogle(googleApiKey.trim(), query);
        if (gRes) {
          res.status(200).json(gRes);
          return;
        }
      } catch {
        // Fallback to Nominatim on network failure
      }
    }

    try {
      const nRes = await geocodeWithNominatim(query);
      if (nRes) {
        res.status(200).json(nRes);
        return;
      }
    } catch {
      // Try next less-specific candidate
    }
  }

  res.status(200).json({
    lat: null,
    lng: null,
    status: 'NOT_FOUND',
    error: 'Could not geocode the registered pharmacy address',
  });
}
