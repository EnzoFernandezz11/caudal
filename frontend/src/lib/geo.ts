import type { Checkpoint, RiverDetail, RiverSummary } from "@/lib/api";

export interface GeoCoords {
  lat: number;
  lon: number;
}

const GPS_STORAGE_KEY = "caudal-cordoba:gps";
const EARTH_RADIUS_KM = 6371;
export const NEARBY_THRESHOLD_KM = 45;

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

function interpolateCoord(
  a: [number, number],
  b: [number, number],
  t: number
): [number, number] {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/**
 * Extracts a local LineString slice (~2 * halfRadiusKm) along `coords` around `target`.
 * Returns `[]` if coordinates are invalid or `target` is > 2 km from the river line.
 */
export function extractLocalRiverSegment(
  coords: [number, number][],
  target: GeoCoords,
  halfRadiusKm = 0.6
): [number, number][] {
  if (
    !coords ||
    coords.length < 2 ||
    !Number.isFinite(target.lat) ||
    !Number.isFinite(target.lon)
  ) {
    return [];
  }

  const validCoords = coords.filter(
    ([lon, lat]) => Number.isFinite(lon) && Number.isFinite(lat)
  );
  if (validCoords.length < 2) return [];

  const lonScale = Math.cos(toRad(target.lat));
  let bestSegIdx = 0;
  let bestT = 0;
  let bestDist = Infinity;

  for (let i = 0; i < validCoords.length - 1; i++) {
    const [lonA, latA] = validCoords[i];
    const [lonB, latB] = validCoords[i + 1];
    const dx = (lonB - lonA) * lonScale;
    const dy = latB - latA;
    const lenSq = dx * dx + dy * dy;
    let t = 0;
    if (lenSq > 0) {
      const px = (target.lon - lonA) * lonScale;
      const py = target.lat - latA;
      t = Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq));
    }
    const proj = interpolateCoord(validCoords[i], validCoords[i + 1], t);
    const d = haversineKm(target, { lat: proj[1], lon: proj[0] });
    if (d < bestDist) {
      bestDist = d;
      bestSegIdx = i;
      bestT = t;
    }
  }

  if (!Number.isFinite(bestDist) || bestDist > 2) {
    return [];
  }

  const projPoint = interpolateCoord(
    validCoords[bestSegIdx],
    validCoords[bestSegIdx + 1],
    bestT
  );

  // Walk backward from projPoint up to halfRadiusKm
  const backPoints: [number, number][] = [];
  let remBack = halfRadiusKm;
  let cursor: [number, number] = projPoint;
  for (let i = bestSegIdx; i >= 0; i--) {
    const prev = validCoords[i];
    const segLen = haversineKm(
      { lat: cursor[1], lon: cursor[0] },
      { lat: prev[1], lon: prev[0] }
    );
    if (segLen >= remBack && segLen > 0) {
      const frac = remBack / segLen;
      backPoints.push(interpolateCoord(cursor, prev, frac));
      remBack = 0;
      break;
    }
    backPoints.push(prev);
    remBack -= segLen;
    cursor = prev;
  }
  backPoints.reverse();

  // Walk forward from projPoint up to halfRadiusKm
  const fwdPoints: [number, number][] = [];
  let remFwd = halfRadiusKm;
  cursor = projPoint;
  for (let i = bestSegIdx + 1; i < validCoords.length; i++) {
    const next = validCoords[i];
    const segLen = haversineKm(
      { lat: cursor[1], lon: cursor[0] },
      { lat: next[1], lon: next[0] }
    );
    if (segLen >= remFwd && segLen > 0) {
      const frac = remFwd / segLen;
      fwdPoints.push(interpolateCoord(cursor, next, frac));
      remFwd = 0;
      break;
    }
    fwdPoints.push(next);
    remFwd -= segLen;
    cursor = next;
  }

  const result = [...backPoints, projPoint, ...fwdPoints];
  return result.length >= 2 ? result : [];
}

export interface LocalCorridor {
  center: [number, number];
  corridorBounds: [[number, number], [number, number]];
  zoom: number;
  minZoom: number;
  maxBounds: [[number, number], [number, number]];
  focusCheckpointId: string | null;
}

function computeBbox(points: [number, number][]): {
  minLon: number;
  maxLon: number;
  minLat: number;
  maxLat: number;
} {
  let minLon = Infinity;
  let maxLon = -Infinity;
  let minLat = Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of points) {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return { minLon, maxLon, minLat, maxLat };
}

export function computeLocalCorridor(
  river: RiverDetail,
  coords: GeoCoords | null,
  spotId?: string | null
): LocalCorridor {
  const checkpoints = river.checkpoints ?? [];
  let focusCp: Checkpoint | null = null;
  const hasExplicitSpot = Boolean(spotId);

  if (spotId) {
    focusCp = checkpoints.find((cp) => cp.id === spotId) ?? null;
  }

  if (!focusCp && coords && checkpoints.length > 0) {
    const nearest = findNearestCheckpoint(checkpoints, coords);
    if (nearest && nearest.distanceKm <= NEARBY_THRESHOLD_KM) {
      focusCp = nearest.checkpoint;
    }
  }

  let clusterCenter: [number, number];
  if (checkpoints.length > 0) {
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
    clusterCenter = [centroid.lon, centroid.lat];
    if (!focusCp) {
      const nearestToCluster = findNearestCheckpoint(checkpoints, centroid);
      focusCp = nearestToCluster?.checkpoint ?? checkpoints[0];
    }
  } else if (river.balneario_ref) {
    clusterCenter = [river.balneario_ref.lon, river.balneario_ref.lat];
  } else {
    const mid =
      river.geometry?.coordinates?.[
        Math.floor((river.geometry?.coordinates?.length ?? 0) / 2)
      ] ?? [-64.55, -31.55];
    clusterCenter = mid;
  }

  const center: [number, number] = focusCp
    ? [focusCp.lon, focusCp.lat]
    : clusterCenter;

  // Tight bounds for "Ver tramo" covering all checkpoints + small breathing margin
  const cpPoints: [number, number][] =
    checkpoints.length > 0
      ? checkpoints.map((cp): [number, number] => [cp.lon, cp.lat])
      : river.geometry?.coordinates?.length
      ? river.geometry.coordinates
      : [center];
  const cpBox = computeBbox(cpPoints);
  const cpPad = 0.015;
  const corridorBounds: [[number, number], [number, number]] = [
    [cpBox.minLon - cpPad, cpBox.minLat - cpPad],
    [cpBox.maxLon + cpPad, cpBox.maxLat + cpPad],
  ];

  // Wide pan limits strictly around the river trace + checkpoints (never stretched to distant GPS)
  const riverPoints: [number, number][] = [
    ...(river.geometry?.coordinates ?? []),
    ...checkpoints.map((cp): [number, number] => [cp.lon, cp.lat]),
  ];
  if (riverPoints.length === 0) {
    riverPoints.push(center);
  }
  const box = computeBbox(riverPoints);
  const pad = 0.14;
  let minLon = box.minLon - pad;
  let maxLon = box.maxLon + pad;
  let minLat = box.minLat - pad;
  let maxLat = box.maxLat + pad;

  const minSpan = 0.25;
  if (maxLon - minLon < minSpan) {
    const midLon = (minLon + maxLon) / 2;
    minLon = midLon - minSpan / 2;
    maxLon = midLon + minSpan / 2;
  }
  if (maxLat - minLat < minSpan) {
    const midLat = (minLat + maxLat) / 2;
    minLat = midLat - minSpan / 2;
    maxLat = midLat + minSpan / 2;
  }

  return {
    center,
    corridorBounds,
    zoom: hasExplicitSpot && focusCp ? 15.0 : 13.8,
    minZoom: 10.5,
    maxBounds: [
      [minLon, minLat],
      [maxLon, maxLat],
    ],
    focusCheckpointId: focusCp?.id ?? null,
  };
}
