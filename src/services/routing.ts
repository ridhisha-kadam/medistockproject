// Server-backed & browser-safe road routing + geocoding service.
// Never uses hardcoded coordinates or straight-line Haversine fallbacks for road distance.

export interface RoadRouteResult {
  distanceKm: number | null;
  durationMinutes?: number | null;
  status: 'OK' | 'ROUTE_UNAVAILABLE' | 'INVALID_COORDINATES';
  error?: string;
  provider?: string;
}

export interface GeocodedLocation {
  lat: number;
  lng: number;
  source: 'database' | 'geocoded';
}

export interface PharmacyLocationInput {
  id: string;
  name?: string;
  address?: string;
  city?: string;
  state?: string;
  pin_code?: string;
  latitude?: number | string | null;
  longitude?: number | string | null;
}

const routeCache = new Map<string, RoadRouteResult>();
const inFlightRoutes = new Map<string, Promise<RoadRouteResult>>();

const geocodeCache = new Map<string, GeocodedLocation | null>();
const inFlightGeocodes = new Map<string, Promise<GeocodedLocation | null>>();

export function isValidCoord(lat: unknown, lng: unknown): boolean {
  const nLat = Number(lat);
  const nLng = Number(lng);
  return (
    Number.isFinite(nLat) &&
    Number.isFinite(nLng) &&
    nLat >= -90 &&
    nLat <= 90 &&
    nLng >= -180 &&
    nLng <= 180 &&
    !(nLat === 0 && nLng === 0)
  );
}

/**
 * Legacy SQL schema DEFAULT (15.4589, 75.0078) and legacy fallback (15.4520, 75.0110)
 * indicate unverified placeholder coordinates unless the registered address actually matches them.
 */
export function isLegacyPlaceholderCoord(
  lat: unknown,
  lng: unknown,
  addressContext: string = ''
): boolean {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!isValidCoord(nLat, nLng)) return true;

  const ctx = addressContext.toLowerCase();
  const isSqlStationDefault =
    Math.abs(nLat - 15.4589) < 0.00005 && Math.abs(nLng - 75.0078) < 0.00005;
  if (isSqlStationDefault) {
    return !(ctx.includes('station') || ctx.includes('jubilee') || ctx.includes('cbt'));
  }

  const isLegacyCollegeFallback =
    Math.abs(nLat - 15.4520) < 0.00005 && Math.abs(nLng - 75.0110) < 0.00005;
  if (isLegacyCollegeFallback) {
    return !(ctx.includes('sdmcet') || ctx.includes('sdm'));
  }

  return false;
}

function getAddressCacheKey(p: PharmacyLocationInput): string {
  return [
    p.id || '',
    (p.address || '').trim().toLowerCase(),
    (p.city || '').trim().toLowerCase(),
    (p.state || '').trim().toLowerCase(),
    (p.pin_code || '').trim().toLowerCase(),
  ].join('|');
}

function getRouteCacheKey(originLat: number, originLng: number, destLat: number, destLng: number): string {
  return `${originLat.toFixed(5)},${originLng.toFixed(5)}->${destLat.toFixed(5)},${destLng.toFixed(5)}:DRIVING`;
}

function buildAddressCandidates(params: {
  address: string;
  city: string;
  state: string;
  pinCode: string;
}): string[] {
  const { address, city, state, pinCode } = params;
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

  const rawCandidates = [
    [address, city, state, pinCode, 'India'].filter(Boolean).join(', '),
    cleanedStreet ? [cleanedStreet, city, state, pinCode, 'India'].filter(Boolean).join(', ') : '',
    tailLocality ? [tailLocality, city, state, pinCode, 'India'].filter(Boolean).join(', ') : '',
    [address, city, pinCode, 'India'].filter(Boolean).join(', '),
    [pinCode, city, state, 'India'].filter(Boolean).join(', '),
    [city, state, pinCode, 'India'].filter(Boolean).join(', '),
  ];

  return rawCandidates.filter((q, idx, arr) => Boolean(q) && arr.indexOf(q) === idx);
}

export async function geocodeRegisteredAddress(params: {
  address: string;
  city: string;
  state?: string;
  pinCode?: string;
}): Promise<{ lat: number; lng: number } | null> {
  const address = (params.address || '').trim();
  const city = (params.city || '').trim();
  const state = (params.state || '').trim();
  const pinCode = (params.pinCode || '').trim();

  if (!address && !city && !pinCode) return null;

  // 1. Try server-side Vercel /api/geocode endpoint first (uses Google Geocoding API if configured, else Nominatim)
  if (typeof window !== 'undefined') {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const res = await fetch('/api/geocode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address, city, state, pinCode }),
        signal: controller.signal,
      });
      clearTimeout(timer);

      const contentType = res.headers.get('content-type') || '';
      if (res.ok && contentType.includes('application/json')) {
        const data = await res.json();
        if (data?.status === 'OK' && isValidCoord(data.lat, data.lng)) {
          return { lat: Number(data.lat), lng: Number(data.lng) };
        }
        if (data?.status === 'NOT_FOUND') {
          return null;
        }
      }
    } catch {
      // /api/geocode not served (e.g. plain Vite dev server) -> fall back to browser Nominatim request
    }
  }

  // 2. Direct OpenStreetMap Nominatim geocoding fallback with progressive street/locality stripping
  const queries = buildAddressCandidates({ address, city, state, pinCode });

  for (const q of queries) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=in&q=${encodeURIComponent(q)}`;
      const res = await fetch(url, {
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      if (!res.ok) continue;
      const list = await res.json();
      if (Array.isArray(list) && list.length > 0) {
        const lat = Number(list[0].lat);
        const lng = Number(list[0].lon);
        if (isValidCoord(lat, lng)) {
          return { lat, lng };
        }
      }
    } catch {
      // Try next query candidate
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

/**
 * Resolves verified coordinates for a single pharmacy record using its stored Supabase
 * coordinates when valid & verified, or geocoding its exact registered address otherwise.
 */
export async function resolvePharmacyDestinationCoordinates(
  pharmacy: PharmacyLocationInput
): Promise<GeocodedLocation | null> {
  const nLat = Number(pharmacy.latitude);
  const nLng = Number(pharmacy.longitude);
  const addrCtx = `${pharmacy.name || ''} ${pharmacy.address || ''} ${pharmacy.city || ''}`;

  if (isValidCoord(nLat, nLng) && !isLegacyPlaceholderCoord(nLat, nLng, addrCtx)) {
    return { lat: nLat, lng: nLng, source: 'database' };
  }

  const cacheKey = getAddressCacheKey(pharmacy);
  if (geocodeCache.has(cacheKey)) {
    return geocodeCache.get(cacheKey) ?? null;
  }

  if (typeof sessionStorage !== 'undefined') {
    try {
      const stored = sessionStorage.getItem(`medistock_geo_${cacheKey}`);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && isValidCoord(parsed.lat, parsed.lng)) {
          const val: GeocodedLocation = { lat: parsed.lat, lng: parsed.lng, source: 'geocoded' };
          geocodeCache.set(cacheKey, val);
          return val;
        }
      }
    } catch {
      // Ignore storage access errors
    }
  }

  const pending = inFlightGeocodes.get(cacheKey);
  if (pending) return pending;

  const task = (async (): Promise<GeocodedLocation | null> => {
    const geocoded = await geocodeRegisteredAddress({
      address: pharmacy.address || '',
      city: pharmacy.city || '',
      state: pharmacy.state || '',
      pinCode: pharmacy.pin_code || '',
    });

    if (geocoded) {
      const resolved: GeocodedLocation = { lat: geocoded.lat, lng: geocoded.lng, source: 'geocoded' };
      geocodeCache.set(cacheKey, resolved);
      if (typeof sessionStorage !== 'undefined') {
        try {
          sessionStorage.setItem(`medistock_geo_${cacheKey}`, JSON.stringify(resolved));
        } catch {}
      }
      return resolved;
    }

    // Do not return unverified legacy placeholder coordinates for a different address
    geocodeCache.set(cacheKey, null);
    return null;
  })().finally(() => {
    inFlightGeocodes.delete(cacheKey);
  });

  inFlightGeocodes.set(cacheKey, task);
  return task;
}

async function fetchServerRoadDistance(
  originLat: number,
  originLng: number,
  destLat: number,
  destLng: number,
  destAddress?: string
): Promise<RoadRouteResult | null> {
  if (typeof window === 'undefined') return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch('/api/road-distance', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({
        originLat,
        originLng,
        destLat,
        destLng,
        destAddress: destAddress || '',
      }),
      signal: controller.signal,
    });

    const contentType = res.headers.get('content-type') || '';
    if (!res.ok || !contentType.includes('application/json')) {
      return null;
    }

    const data = await res.json();
    if (data && typeof data.status === 'string') {
      return {
        distanceKm: typeof data.distanceKm === 'number' ? data.distanceKm : null,
        durationMinutes: typeof data.durationMinutes === 'number' ? data.durationMinutes : null,
        status: data.status,
        error: data.error,
        provider: data.provider || 'server_api',
      };
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchOsrmDrivingRoute(
  originLat: number,
  originLng: number,
  destLat: number,
  destLng: number
): Promise<RoadRouteResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${originLng},${originLat};${destLng},${destLat}?overview=false&alternatives=false`;
    const res = await fetch(url, {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });

    if (!res.ok) {
      return {
        distanceKm: null,
        status: 'ROUTE_UNAVAILABLE',
        error: 'Distance unavailable',
        provider: 'osrm_driving',
      };
    }

    const data = await res.json();
    if (data?.code === 'Ok' && Array.isArray(data.routes) && data.routes.length > 0 && typeof data.routes[0].distance === 'number') {
      const meters = data.routes[0].distance;
      const durationSec = typeof data.routes[0].duration === 'number' ? data.routes[0].duration : 0;
      return {
        distanceKm: Math.round((meters / 1000) * 10) / 10,
        durationMinutes: durationSec > 0 ? Math.max(1, Math.round(durationSec / 60)) : null,
        status: 'OK',
        provider: 'osrm_driving',
      };
    }

    return {
      distanceKm: null,
      status: 'ROUTE_UNAVAILABLE',
      error: 'Distance unavailable',
      provider: 'osrm_driving',
    };
  } catch {
    return {
      distanceKm: null,
      status: 'ROUTE_UNAVAILABLE',
      error: 'Distance unavailable',
      provider: 'osrm_driving',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calculates actual road driving distance from (originLat, originLng) to (destLat, destLng).
 * Uses backend /api/road-distance (Google Maps Routes API when configured) with OSRM driving fallback.
 * Strictly never returns straight-line distance.
 */
export async function calculateDrivingRoadDistance(
  originLat: number,
  originLng: number,
  destLat: number,
  destLng: number,
  destAddress?: string
): Promise<RoadRouteResult> {
  if (!isValidCoord(originLat, originLng) || !isValidCoord(destLat, destLng)) {
    return {
      distanceKm: null,
      status: 'INVALID_COORDINATES',
      error: 'Distance unavailable',
    };
  }

  if (Math.abs(originLat - destLat) < 1e-6 && Math.abs(originLng - destLng) < 1e-6) {
    return {
      distanceKm: 0,
      durationMinutes: 0,
      status: 'OK',
    };
  }

  const cacheKey = getRouteCacheKey(originLat, originLng, destLat, destLng);
  const cached = routeCache.get(cacheKey);
  if (cached && cached.status === 'OK') {
    return cached;
  }

  const existingFlight = inFlightRoutes.get(cacheKey);
  if (existingFlight) {
    return existingFlight;
  }

  const promise = (async (): Promise<RoadRouteResult> => {
    const serverResult = await fetchServerRoadDistance(originLat, originLng, destLat, destLng, destAddress);
    if (serverResult) {
      if (serverResult.status === 'OK') {
        routeCache.set(cacheKey, serverResult);
      }
      return serverResult;
    }

    const osrmResult = await fetchOsrmDrivingRoute(originLat, originLng, destLat, destLng);
    if (osrmResult.status === 'OK') {
      routeCache.set(cacheKey, osrmResult);
    }
    return osrmResult;
  })().finally(() => {
    inFlightRoutes.delete(cacheKey);
  });

  inFlightRoutes.set(cacheKey, promise);
  return promise;
}

/**
 * Resolves destination coordinates and calculates driving road distance independently
 * for every pharmacy target. Never reuses or copies one pharmacy's distance to another.
 */
export async function calculateRoadDistancesIndependently(
  originLat: number,
  originLng: number,
  targets: Array<{
    key: string;
    pharmacy: PharmacyLocationInput;
  }>
): Promise<Map<string, { route: RoadRouteResult; resolvedCoords: GeocodedLocation | null }>> {
  const results = new Map<string, { route: RoadRouteResult; resolvedCoords: GeocodedLocation | null }>();
  if (targets.length === 0) return results;

  const CONCURRENCY = 4;
  for (let i = 0; i < targets.length; i += CONCURRENCY) {
    const batch = targets.slice(i, i + CONCURRENCY);
    const settled = await Promise.all(
      batch.map(async (target) => {
        const resolvedCoords = await resolvePharmacyDestinationCoordinates(target.pharmacy);
        if (!resolvedCoords) {
          return {
            key: target.key,
            resolvedCoords: null,
            route: {
              distanceKm: null,
              status: 'INVALID_COORDINATES' as const,
              error: 'Distance unavailable',
            },
          };
        }

        const destAddress = formatPharmacyRegisteredAddress({
          pharmacyName: target.pharmacy.name,
          address: target.pharmacy.address,
          city: target.pharmacy.city,
          state: target.pharmacy.state,
          pinCode: target.pharmacy.pin_code,
        });

        const route = await calculateDrivingRoadDistance(
          originLat,
          originLng,
          resolvedCoords.lat,
          resolvedCoords.lng,
          destAddress
        );
        return { key: target.key, resolvedCoords, route };
      })
    );
    for (const item of settled) {
      results.set(item.key, { route: item.route, resolvedCoords: item.resolvedCoords });
    }
  }

  return results;
}

/**
 * Formats a pharmacy's exact registered address cleanly without repeating city/state/PIN.
 */
export function formatPharmacyRegisteredAddress(params: {
  pharmacyName?: string;
  address?: string;
  city?: string;
  state?: string;
  pinCode?: string;
}): string {
  const rawAddr = (params.address || '').trim();
  const city = (params.city || '').trim();
  const state = (params.state || '').trim();
  const pinCode = (params.pinCode || '').trim();

  const lower = rawAddr.toLowerCase();
  const parts: string[] = [];
  if (rawAddr) parts.push(rawAddr);
  if (city && !lower.includes(city.toLowerCase())) parts.push(city);
  if (state && !lower.includes(state.toLowerCase())) parts.push(state);
  if (pinCode && !rawAddr.includes(pinCode)) parts.push(pinCode);

  if (parts.length === 0 && params.pharmacyName?.trim()) {
    parts.push(params.pharmacyName.trim());
  }

  return parts.join(', ');
}

/**
 * Builds a consistent Google Maps Driving Directions URL using the exact customer GPS origin
 * and the pharmacy's exact registered address as the destination (so Google Maps shows the
 * pharmacy's registered address instead of an unnamed pin or random nearby place).
 */
export function buildGoogleMapsDirectionsUrl(params: {
  originLat?: number;
  originLng?: number;
  destLat?: number | null;
  destLng?: number | null;
  pharmacyName?: string;
  address?: string;
  city?: string;
  state?: string;
  pinCode?: string;
}): string {
  const hasOrigin = isValidCoord(params.originLat, params.originLng);
  const originQuery = hasOrigin ? `&origin=${params.originLat},${params.originLng}` : '';

  const registeredAddress = formatPharmacyRegisteredAddress({
    pharmacyName: params.pharmacyName,
    address: params.address,
    city: params.city,
    state: params.state,
    pinCode: params.pinCode,
  });

  const hasDestCoords = isValidCoord(params.destLat, params.destLng);
  const destinationQuery = registeredAddress
    ? encodeURIComponent(registeredAddress)
    : hasDestCoords
      ? `${Number(params.destLat)},${Number(params.destLng)}`
      : '';

  return `https://www.google.com/maps/dir/?api=1${originQuery}&destination=${destinationQuery}&travelmode=driving`;
}
