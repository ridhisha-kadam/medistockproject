// Real road driving distance calculator using Google Maps Directions API (when configured)
// or OSRM OpenStreetMap Driving Routing API. Never computes or falls back to straight-line distance.

export interface RoadRouteResult {
  distanceKm: number | null;
  durationMinutes?: number | null;
  status: 'OK' | 'ROUTE_UNAVAILABLE' | 'INVALID_COORDINATES';
  error?: string;
  provider?: 'google_directions' | 'osrm_driving';
}

declare global {
  interface Window {
    google?: any;
  }
}

let googleMapsSdkPromise: Promise<any> | null = null;

function isValidCoord(lat: number, lng: number): boolean {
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

function getGoogleMapsApiKey(): string | null {
  const key = (import.meta as any)?.env?.VITE_GOOGLE_MAPS_API_KEY;
  if (typeof key === 'string' && key.trim() && !key.includes('your-') && !key.includes('placeholder')) {
    return key.trim();
  }
  return null;
}

async function loadGoogleMapsDirections(apiKey: string): Promise<any> {
  if (typeof window === 'undefined') {
    throw new Error('Google Maps JS SDK requires a browser environment');
  }
  if (window.google?.maps?.DirectionsService) {
    return window.google.maps;
  }
  if (!googleMapsSdkPromise) {
    googleMapsSdkPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector('script[data-medistock-gmaps="true"]') as HTMLScriptElement | null;
      if (existing) {
        existing.addEventListener('load', () => resolve(window.google?.maps));
        existing.addEventListener('error', () => reject(new Error('Failed to load Google Maps SDK')));
        return;
      }

      const script = document.createElement('script');
      script.dataset.medistockGmaps = 'true';
      script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}`;
      script.async = true;
      script.defer = true;
      script.onload = () => {
        if (window.google?.maps?.DirectionsService) {
          resolve(window.google.maps);
        } else {
          reject(new Error('Google Maps DirectionsService unavailable'));
        }
      };
      script.onerror = () => {
        googleMapsSdkPromise = null;
        reject(new Error('Failed to load Google Maps Directions API'));
      };
      document.head.appendChild(script);
    });
  }
  return googleMapsSdkPromise;
}

async function fetchGoogleDrivingRoute(
  apiKey: string,
  originLat: number,
  originLng: number,
  destLat: number,
  destLng: number
): Promise<RoadRouteResult> {
  const maps = await loadGoogleMapsDirections(apiKey);
  const service = new maps.DirectionsService();

  return new Promise((resolve) => {
    service.route(
      {
        origin: { lat: originLat, lng: originLng },
        destination: { lat: destLat, lng: destLng },
        travelMode: maps.TravelMode.DRIVING,
      },
      (response: any, status: string) => {
        if (status === 'OK' && response?.routes?.[0]?.legs?.[0]?.distance?.value != null) {
          const meters = Number(response.routes[0].legs[0].distance.value);
          const durationSec = Number(response.routes[0].legs[0].duration?.value ?? 0);
          resolve({
            distanceKm: Math.round((meters / 1000) * 10) / 10,
            durationMinutes: durationSec > 0 ? Math.max(1, Math.round(durationSec / 60)) : null,
            status: 'OK',
            provider: 'google_directions',
          });
        } else {
          resolve({
            distanceKm: null,
            status: 'ROUTE_UNAVAILABLE',
            error: `Driving route unavailable (${status || 'UNKNOWN'})`,
            provider: 'google_directions',
          });
        }
      }
    );
  });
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
        error: 'Unable to calculate road route right now',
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
      error: 'No driving route found between your location and this pharmacy',
      provider: 'osrm_driving',
    };
  } catch {
    return {
      distanceKm: null,
      status: 'ROUTE_UNAVAILABLE',
      error: 'Road routing service unavailable',
      provider: 'osrm_driving',
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Calculates actual driving distance by road from (originLat, originLng)
 * to (destLat, destLng). Never falls back to straight-line distance.
 */
export async function calculateDrivingRoadDistance(
  originLat: number,
  originLng: number,
  destLat: number,
  destLng: number
): Promise<RoadRouteResult> {
  if (!isValidCoord(originLat, originLng) || !isValidCoord(destLat, destLng)) {
    return {
      distanceKm: null,
      status: 'INVALID_COORDINATES',
      error: 'Valid coordinates unavailable for road distance',
    };
  }

  // Origin and destination are effectively the exact same spot
  if (Math.abs(originLat - destLat) < 1e-6 && Math.abs(originLng - destLng) < 1e-6) {
    return {
      distanceKm: 0,
      durationMinutes: 0,
      status: 'OK',
    };
  }

  const gmapsKey = getGoogleMapsApiKey();
  if (gmapsKey) {
    try {
      const result = await fetchGoogleDrivingRoute(gmapsKey, originLat, originLng, destLat, destLng);
      if (result.status === 'OK') {
        return result;
      }
      // If Google Maps returned ZERO_RESULTS / NOT_FOUND, do not fabricate a route
      return result;
    } catch {
      // Only fall back to OSRM driving road routing if Google Maps JS SDK failed to load
    }
  }

  return fetchOsrmDrivingRoute(originLat, originLng, destLat, destLng);
}

/**
 * Independently calculates road distance for each target entry using its own coordinates.
 * Never shares or reuses one pharmacy's distance for another pharmacy.
 */
export async function calculateRoadDistancesIndependently(
  originLat: number,
  originLng: number,
  targets: Array<{ key: string; lat: number; lng: number }>
): Promise<Map<string, RoadRouteResult>> {
  const results = new Map<string, RoadRouteResult>();
  if (targets.length === 0) return results;

  const CONCURRENCY = 4;
  for (let i = 0; i < targets.length; i += CONCURRENCY) {
    const batch = targets.slice(i, i + CONCURRENCY);
    const settled = await Promise.all(
      batch.map(async (target) => {
        const res = await calculateDrivingRoadDistance(originLat, originLng, target.lat, target.lng);
        return { key: target.key, res };
      })
    );
    for (const item of settled) {
      results.set(item.key, item.res);
    }
  }

  return results;
}
