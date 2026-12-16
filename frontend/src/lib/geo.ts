import type { Checkpoint, RiverDetail, RiverSummary } from "@/lib/api";

export interface GeoCoords {
  lat: number;
  lon: number;
}

const GPS_STORAGE_KEY = "caudal-cordoba:gps";
const EARTH_RADIUS_KM = 6371;
export const NEARBY_THRESHOLD_KM = 45;
const CORRIDOR_RADIUS_KM = 16;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(a: GeoCoords, b: GeoCoords): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

// shortcut: GPS cached per browser tab in sessionStorage
export function saveUserCoords(coords: GeoCoords): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(GPS_STORAGE_KEY, JSON.stringify(coords));
  } catch {
    // ignore storage errors in restricted browsing modes
  }
}

export function loadUserCoords(): GeoCoords | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(GPS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GeoCoords>;
    if (
      typeof parsed.lat === "number" &&
      typeof parsed.lon === "number" &&
      Number.isFinite(parsed.lat) &&
      Number.isFinite(parsed.lon)
    ) {
      return { lat: parsed.lat, lon: parsed.lon };
    }
  } catch {
    // ignore storage parse errors
  }
  return null;
}

export function distanceToRiverKm(
  river: Pick<RiverSummary, "geometry"> & { checkpoints?: Checkpoint[] },
  coords: GeoCoords
): number {
  const points = river.geometry?.coordinates ?? [];
  let best = Infinity;
  for (const [lon, lat] of points) {
    const d = haversineKm(coords, { lat, lon });
    if (d < best) best = d;
  }
  for (const cp of river.checkpoints ?? []) {
    const d = haversineKm(coords, { lat: cp.lat, lon: cp.lon });
    if (d < best) best = d;
  }
  return best;
}

export function findNearestRiver(
  rivers: RiverSummary[],
  coords: GeoCoords
): { river: RiverSummary; distanceKm: number } | null {
  let bestRiver: RiverSummary | null = null;
  let bestDist = Infinity;

  for (const river of rivers) {
    const dist = distanceToRiverKm(river, coords);
    if (dist < bestDist) {
      bestDist = dist;
      bestRiver = river;
    }
  }

  return bestRiver && Number.isFinite(bestDist)
    ? { river: bestRiver, distanceKm: bestDist }
    : null;
}

export function findNearestCheckpoint(
  checkpoints: Checkpoint[],
  coords: GeoCoords
): { checkpoint: Checkpoint; distanceKm: number } | null {
  let bestCp: Checkpoint | null = null;
  let bestDist = Infinity;

  for (const cp of checkpoints) {
    const dist = haversineKm(coords, { lat: cp.lat, lon: cp.lon });
    if (dist < bestDist) {
      bestDist = dist;
      bestCp = cp;
    }
  }

  return bestCp && Number.isFinite(bestDist)
    ? { checkpoint: bestCp, distanceKm: bestDist }
    : null;
}

export interface LocalCorridor {
  center: [number, number];
  zoom: number;
  minZoom: number;
  maxBounds: [[number, number], [number, number]];
  focusCheckpointId: string | null;
}

export function computeLocalCorridor(
  river: RiverDetail,
  coords: GeoCoords | null,
  spotId?: string | null
): LocalCorridor {
  const checkpoints = river.checkpoints ?? [];
  let focusCp: Checkpoint | null = null;

  if (spotId) {
    focusCp = checkpoints.find((cp) => cp.id === spotId) ?? null;
  }

  if (!focusCp && coords && checkpoints.length > 0) {
    const nearest = findNearestCheckpoint(checkpoints, coords);
    if (nearest && nearest.distanceKm <= NEARBY_THRESHOLD_KM) {
      focusCp = nearest.checkpoint;
    }
  }

  let center: [number, number];
  if (focusCp) {
    center = [focusCp.lon, focusCp.lat];
  } else if (checkpoints.length > 0) {
    let sumLon = 0;
    let sumLat = 0;
    for (const cp of checkpoints) {
      sumLon += cp.lon;
      sumLat += cp.lat;
    }
    const centroid = {
      lon: sumLon / checkpoints.length,
      lat: sumLat / checkpoints.length,
    };
    const nearestToCluster = findNearestCheckpoint(checkpoints, centroid);
    focusCp = nearestToCluster?.checkpoint ?? checkpoints[0];
    center = [centroid.lon, centroid.lat];
  } else if (river.balneario_ref) {
    center = [river.balneario_ref.lon, river.balneario_ref.lat];
  } else {
    const mid =
      river.geometry?.coordinates?.[
        Math.floor((river.geometry?.coordinates?.length ?? 0) / 2)
      ] ?? [-64.55, -31.55];
    center = mid;
  }

  // Keep bounds tight to the ~12-16 km local corridor around center/checkpoints + nearby GPS
  const centerGeo: GeoCoords = { lat: center[1], lon: center[0] };
  const localPoints: [number, number][] = [center];

  for (const cp of checkpoints) {
    if (haversineKm(centerGeo, { lat: cp.lat, lon: cp.lon }) <= CORRIDOR_RADIUS_KM) {
      localPoints.push([cp.lon, cp.lat]);
    }
  }

  for (const [lon, lat] of river.geometry?.coordinates ?? []) {
    if (haversineKm(centerGeo, { lat, lon }) <= CORRIDOR_RADIUS_KM) {
      localPoints.push([lon, lat]);
    }
  }

  if (coords && haversineKm(centerGeo, coords) <= NEARBY_THRESHOLD_KM) {
    localPoints.push([coords.lon, coords.lat]);
  }

  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of localPoints) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }

  // Pad ~8 km around local corridor, and guarantee minimum span for minZoom=11.5 on desktop (1280x800 ~ 0.62° lon x 0.33° lat)
  const padLat = 0.07;
  const padLon = 0.08;
  minLon -= padLon;
  maxLon += padLon;
  minLat -= padLat;
  maxLat += padLat;

  const minSpanLon = 0.66;
  const minSpanLat = 0.4;
  if (maxLon - minLon < minSpanLon) {
    const midLon = (minLon + maxLon) / 2;
    minLon = midLon - minSpanLon / 2;
    maxLon = midLon + minSpanLon / 2;
  }
  if (maxLat - minLat < minSpanLat) {
    const midLat = (minLat + maxLat) / 2;
    minLat = midLat - minSpanLat / 2;
    maxLat = midLat + minSpanLat / 2;
  }

  return {
    center,
    zoom: 12.6,
    minZoom: 11.5,
    maxBounds: [
      [minLon, minLat],
      [maxLon, maxLat],
    ],
    focusCheckpointId: focusCp?.id ?? null,
  };
}
