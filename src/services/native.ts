import { Capacitor } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { StatusBar, Style } from '@capacitor/status-bar';
import { SplashScreen } from '@capacitor/splash-screen';
import { Network } from '@capacitor/network';
import { Geolocation, Position } from '@capacitor/geolocation';

export const isNative = Capacitor.isNativePlatform();

export type GeolocationErrorCode =
  | 'PERMISSION_DENIED'
  | 'GPS_DISABLED'
  | 'TIMEOUT'
  | 'POSITION_UNAVAILABLE'
  | 'LOW_ACCURACY'
  | 'UNSUPPORTED';

export interface DeviceCoordinates {
  lat: number;
  lng: number;
  accuracy?: number;
  timestamp?: number;
}

export class DeviceLocationError extends Error {
  code: GeolocationErrorCode;

  constructor(code: GeolocationErrorCode, message: string) {
    super(message);
    this.name = 'DeviceLocationError';
    this.code = code;
  }
}

/**
 * Initialize native mobile integrations (Status Bar, Splash Screen, Back Button, Network)
 */
export async function initNativeMobileApp(onNetworkChange?: (connected: boolean) => void) {
  if (!isNative) return;

  try {
    // 1. Status Bar Setup - prevent status bar from overlapping top navbar on Samsung and Android devices
    await StatusBar.setOverlaysWebView({ overlay: false }).catch(() => {});
    await StatusBar.setStyle({ style: Style.Dark }).catch(() => {});
    await StatusBar.setBackgroundColor({ color: '#0f766e' }).catch(() => {});
  } catch (e) {
    console.debug('StatusBar init notice:', e);
  }

  try {
    // 2. Hide Splash Screen after React initializes
    setTimeout(async () => {
      await SplashScreen.hide().catch(() => {});
    }, 1200);
  } catch (e) {
    console.debug('SplashScreen hide notice:', e);
  }

  try {
    // 3. Android Hardware Back Button Handling
    CapApp.addListener('backButton', ({ canGoBack }) => {
      const pathname = window.location.pathname;
      if (pathname === '/' || pathname === '/login' || pathname === '/admin' || pathname === '/pharmacy') {
        CapApp.exitApp();
      } else if (canGoBack) {
        window.history.back();
      } else {
        window.location.href = '/';
      }
    });
  } catch (e) {
    console.debug('BackButton listener notice:', e);
  }

  try {
    // 4. Network Status Monitoring
    if (onNetworkChange) {
      Network.addListener('networkStatusChange', status => {
        onNetworkChange(status.connected);
      });
      const status = await Network.getStatus();
      onNetworkChange(status.connected);
    }
  } catch (e) {
    console.debug('Network listener notice:', e);
  }
}

const isValidCoordinatePair = (lat: number, lng: number): boolean => {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(lat === 0 && lng === 0)
  );
};

// Threshold above which browser/network location is purely coarse ISP/city-level IP fallback
const MAX_ACCEPTABLE_ACCURACY_METERS = 20000;
const TARGET_HIGH_ACCURACY_METERS = 100;
const REFINE_WINDOW_MS = 6000;

function mapNativeError(err: any): DeviceLocationError {
  const msg = String(err?.message || err || '').toLowerCase();
  const code = String(err?.code || '').toLowerCase();

  if (
    msg.includes('not enabled') ||
    msg.includes('location disabled') ||
    msg.includes('location services') ||
    code.includes('0007') ||
    code.includes('0017')
  ) {
    return new DeviceLocationError(
      'GPS_DISABLED',
      'Device GPS / Location Services are turned off. Please enable GPS in your phone settings and try again.'
    );
  }

  if (msg.includes('denied') || msg.includes('permission') || code.includes('0003') || code.includes('0009')) {
    return new DeviceLocationError(
      'PERMISSION_DENIED',
      'Precise location permission was denied. Please grant Precise Location access in app settings.'
    );
  }

  if (msg.includes('timeout') || msg.includes('timed out') || code.includes('0010')) {
    return new DeviceLocationError(
      'TIMEOUT',
      'GPS signal timed out. Please ensure GPS is enabled and try again in an open area.'
    );
  }

  return new DeviceLocationError(
    'POSITION_UNAVAILABLE',
    'Unable to determine your current GPS position. Please ensure GPS is enabled and try again.'
  );
}

function mapBrowserError(err: GeolocationPositionError): DeviceLocationError {
  switch (err.code) {
    case 1: // PERMISSION_DENIED
      return new DeviceLocationError(
        'PERMISSION_DENIED',
        'Location permission was denied. Please allow location access in your browser settings and try again.'
      );
    case 2: // POSITION_UNAVAILABLE
      return new DeviceLocationError(
        'POSITION_UNAVAILABLE',
        'Your device location is currently unavailable. Please enable GPS / Location Services and try again.'
      );
    case 3: // TIMEOUT
      return new DeviceLocationError(
        'TIMEOUT',
        'Location detection timed out. Please check that GPS / Location Services are turned on and try again.'
      );
    default:
      return new DeviceLocationError(
        'POSITION_UNAVAILABLE',
        err.message || 'Unable to detect your current location.'
      );
  }
}

async function getNativeAndroidPosition(): Promise<DeviceCoordinates> {
  let permStatus;
  try {
    permStatus = await Geolocation.checkPermissions();
  } catch (err) {
    throw mapNativeError(err);
  }

  if (permStatus.location !== 'granted') {
    try {
      permStatus = await Geolocation.requestPermissions({ permissions: ['location'] });
    } catch (err) {
      throw mapNativeError(err);
    }
  }

  if (permStatus.location !== 'granted') {
    if (permStatus.coarseLocation === 'granted') {
      throw new DeviceLocationError(
        'PERMISSION_DENIED',
        'Approximate location only is enabled. Please allow Precise location in app settings for accurate pharmacy distances.'
      );
    }
    throw new DeviceLocationError(
      'PERMISSION_DENIED',
      'Location permission was denied. Please enable Location permission for MediStock in Android settings.'
    );
  }

  // Try watchPosition first to obtain a fresh, non-cached GPS fix with tightest accuracy
  let bestPos: Position | null = null;
  let watchId: string | null = null;

  try {
    bestPos = await new Promise<Position>((resolve, reject) => {
      let settled = false;
      const finish = (pos: Position | null, err?: any) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        clearTimeout(refineTimer);
        if (pos) resolve(pos);
        else reject(err || new Error('Position unavailable'));
      };

      // Hard timeout (20s) for cold GPS lock indoors
      const hardTimer = setTimeout(() => {
        if (bestPos && isValidCoordinatePair(bestPos.coords.latitude, bestPos.coords.longitude)) {
          finish(bestPos);
        } else {
          finish(null, new DeviceLocationError('TIMEOUT', 'GPS lock timed out. Please enable high-accuracy GPS and try again.'));
        }
      }, 20000);

      // Refinement window once any fix arrives: wait up to REFINE_WINDOW_MS for <=100m GPS lock
      let refineTimer: ReturnType<typeof setTimeout> | undefined;

      Geolocation.watchPosition(
        {
          enableHighAccuracy: true,
          timeout: 20000,
          maximumAge: 0,
          minimumUpdateInterval: 500,
          interval: 1000,
          enableLocationFallback: true,
        },
        (position, err) => {
          if (settled) return;
          if (err) {
            if (!bestPos) {
              finish(null, err);
            }
            return;
          }
          if (!position || !isValidCoordinatePair(position.coords.latitude, position.coords.longitude)) {
            return;
          }

          if (!bestPos || (position.coords.accuracy ?? Infinity) <= (bestPos.coords.accuracy ?? Infinity)) {
            bestPos = position;
          }

          if ((position.coords.accuracy ?? Infinity) <= TARGET_HIGH_ACCURACY_METERS) {
            finish(position);
            return;
          }

          if (!refineTimer) {
            refineTimer = setTimeout(() => {
              finish(bestPos);
            }, REFINE_WINDOW_MS);
          }
        }
      )
        .then((id) => {
          watchId = id;
          if (settled) {
            Geolocation.clearWatch({ id }).catch(() => {});
          }
        })
        .catch((err) => finish(null, err));
    });
  } catch (err) {
    // Attempt one direct fresh getCurrentPosition if watchPosition errored before a fix
    try {
      bestPos = await Geolocation.getCurrentPosition({
        enableHighAccuracy: true,
        timeout: 20000,
        maximumAge: 0,
        enableLocationFallback: true,
      });
    } catch (directErr) {
      throw mapNativeError(directErr || err);
    }
  } finally {
    if (watchId) {
      await Geolocation.clearWatch({ id: watchId }).catch(() => {});
    }
  }

  if (!bestPos || !isValidCoordinatePair(bestPos.coords.latitude, bestPos.coords.longitude)) {
    throw new DeviceLocationError('POSITION_UNAVAILABLE', 'Could not obtain valid GPS coordinates.');
  }

  if ((bestPos.coords.accuracy ?? 0) > MAX_ACCEPTABLE_ACCURACY_METERS) {
    throw new DeviceLocationError(
      'LOW_ACCURACY',
      'Only an approximate network/city location is available. Please enable High-Accuracy GPS and try again.'
    );
  }

  return {
    lat: bestPos.coords.latitude,
    lng: bestPos.coords.longitude,
    accuracy: bestPos.coords.accuracy,
    timestamp: bestPos.timestamp,
  };
}

async function getBrowserPosition(): Promise<DeviceCoordinates> {
  if (typeof navigator === 'undefined' || !navigator.geolocation) {
    throw new DeviceLocationError(
      'UNSUPPORTED',
      'Geolocation is not supported by this browser.'
    );
  }

  // Pre-check permissions API when supported so denied permissions fail fast with a clear message
  if (navigator.permissions && typeof navigator.permissions.query === 'function') {
    try {
      const perm = await navigator.permissions.query({ name: 'geolocation' as PermissionName });
      if (perm.state === 'denied') {
        throw new DeviceLocationError(
          'PERMISSION_DENIED',
          'Location permission is blocked in your browser. Please allow location access for this site and try again.'
        );
      }
    } catch (err) {
      if (err instanceof DeviceLocationError) throw err;
    }
  }

  const bestPos = await new Promise<GeolocationPosition>((resolve, reject) => {
    let settled = false;
    let best: GeolocationPosition | null = null;
    let watchId: number | null = null;
    let refineTimer: ReturnType<typeof setTimeout> | undefined;

    const cleanup = () => {
      clearTimeout(hardTimer);
      if (refineTimer) clearTimeout(refineTimer);
      if (watchId !== null) {
        navigator.geolocation.clearWatch(watchId);
        watchId = null;
      }
    };

    const finishSuccess = (pos: GeolocationPosition) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(pos);
    };

    const finishError = (err: DeviceLocationError) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const hardTimer = setTimeout(() => {
      if (best && isValidCoordinatePair(best.coords.latitude, best.coords.longitude)) {
        finishSuccess(best);
      } else {
        finishError(
          new DeviceLocationError(
            'TIMEOUT',
            'Location request timed out. Please ensure GPS / Location Services are enabled and try again.'
          )
        );
      }
    }, 20000);

    watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (settled) return;
        if (!isValidCoordinatePair(pos.coords.latitude, pos.coords.longitude)) return;

        // Ignore readings older than 30 seconds in case browser returns stale cache
        if (pos.timestamp && Date.now() - pos.timestamp > 30000) return;

        if (!best || pos.coords.accuracy <= best.coords.accuracy) {
          best = pos;
        }

        // Accept immediately once high-accuracy GPS/Wi-Fi lock is achieved (<= 100m)
        if (pos.coords.accuracy <= TARGET_HIGH_ACCURACY_METERS) {
          finishSuccess(pos);
          return;
        }

        // Otherwise wait briefly for GPS to refine beyond an initial coarse/IP fix
        if (!refineTimer) {
          refineTimer = setTimeout(() => {
            if (best) finishSuccess(best);
          }, REFINE_WINDOW_MS);
        }
      },
      (err) => {
        if (best) {
          finishSuccess(best);
        } else {
          finishError(mapBrowserError(err));
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 20000,
        maximumAge: 0,
      }
    );
  });

  if (!isValidCoordinatePair(bestPos.coords.latitude, bestPos.coords.longitude)) {
    throw new DeviceLocationError('POSITION_UNAVAILABLE', 'Received invalid coordinates from device.');
  }

  if (bestPos.coords.accuracy > MAX_ACCEPTABLE_ACCURACY_METERS) {
    throw new DeviceLocationError(
      'LOW_ACCURACY',
      `Detected location accuracy (${Math.round(bestPos.coords.accuracy / 1000)} km radius) is too approximate (likely IP-based). Please enable GPS / Precise Location on your device or enter your area/PIN code manually.`
    );
  }

  return {
    lat: bestPos.coords.latitude,
    lng: bestPos.coords.longitude,
    accuracy: bestPos.coords.accuracy,
    timestamp: bestPos.timestamp,
  };
}

/**
 * Unified High-Accuracy Geolocation:
 * - Native Android (Capacitor): uses ACCESS_FINE_LOCATION + GPS/Fused Location with maximumAge: 0
 * - Web Browser: uses navigator.geolocation with enableHighAccuracy: true, maximumAge: 0,
 *   and rejects stale or city-level IP-based fallbacks.
 * Never returns hardcoded or default coordinates.
 */
export async function getDeviceCoordinates(): Promise<DeviceCoordinates> {
  if (isNative) {
    return getNativeAndroidPosition();
  }
  return getBrowserPosition();
}
