import type { CampusConfig, Restaurant } from "../../types";

const EARTH_RADIUS_M = 6_371_000;

function toRadians(value: number) {
  return (value * Math.PI) / 180;
}

export function haversineMeters(
  latitude1: number,
  longitude1: number,
  latitude2: number,
  longitude2: number,
) {
  const dLat = toRadians(latitude2 - latitude1);
  const dLng = toRadians(longitude2 - longitude1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(latitude1)) *
      Math.cos(toRadians(latitude2)) *
      Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
}

/** Straight-line distance from the configured campus centre, never from the user. */
export function vendorDistance(
  restaurant: Restaurant,
  campus: CampusConfig,
): number | null {
  const center = campus.center;
  const coordinates = restaurant.coordinates;
  if (
    !center ||
    !coordinates ||
    center.system !== "GCJ02" ||
    coordinates.system !== "GCJ02" ||
    !Number.isFinite(center.latitude) ||
    !Number.isFinite(center.longitude) ||
    !Number.isFinite(coordinates.latitude) ||
    !Number.isFinite(coordinates.longitude)
  )
    return null;
  return haversineMeters(
    center.latitude,
    center.longitude,
    coordinates.latitude,
    coordinates.longitude,
  );
}

export function formatDistance(meters: number) {
  if (!Number.isFinite(meters) || meters < 0) return "";
  if (meters < 100) return "不到 100 米";
  if (meters < 1000) return `${Math.round(meters / 10) * 10} 米`;
  return `${(meters / 1000).toFixed(1)} 公里`;
}

export function distanceLabel(
  restaurant: Restaurant,
  campus: CampusConfig,
) {
  const meters = vendorDistance(restaurant, campus);
  if (meters == null) {
    if (restaurant.distanceMeters == null) return null;
    return `距离 ${formatDistance(restaurant.distanceMeters)}`;
  }
  return `距校区中心 ${formatDistance(meters)}`;
}
