const configuredSpeed = Number(process.env.DEFAULT_BUS_SPEED_KMPH);

export const DEFAULT_BUS_SPEED_KMPH =
  Number.isFinite(configuredSpeed) && configuredSpeed > 0 ? configuredSpeed : 25;

export function haversineDistanceKm(latitude1, longitude1, latitude2, longitude2) {
  const radians = (degrees) => (degrees * Math.PI) / 180;
  const latitudeDelta = radians(latitude2 - latitude1);
  const longitudeDelta = radians(longitude2 - longitude1);
  const a =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(radians(latitude1)) *
      Math.cos(radians(latitude2)) *
      Math.sin(longitudeDelta / 2) ** 2;
  const boundedA = Math.min(1, Math.max(0, a));

  return 6371 * 2 * Math.atan2(Math.sqrt(boundedA), Math.sqrt(1 - boundedA));
}

export function calculateEta(
  distanceKm,
  liveSpeedKmph,
  roadDurationSeconds,
  defaultSpeedKmph = DEFAULT_BUS_SPEED_KMPH,
) {
  if (!Number.isFinite(distanceKm) || distanceKm < 0) {
    return { etaMinutes: null, etaSource: null };
  }

  if (Number.isFinite(liveSpeedKmph) && liveSpeedKmph >= 5) {
    const speedKmph = Math.min(liveSpeedKmph, 60);
    return {
      etaMinutes: Math.ceil((distanceKm / speedKmph) * 60),
      etaSource: "live_speed",
    };
  }

  if (Number.isFinite(roadDurationSeconds) && roadDurationSeconds >= 0) {
    return {
      etaMinutes: Math.ceil(roadDurationSeconds / 60),
      etaSource: "road_duration",
    };
  }

  const speedKmph =
    Number.isFinite(defaultSpeedKmph) && defaultSpeedKmph > 0
      ? Math.min(defaultSpeedKmph, 60)
      : 25;
  return {
    etaMinutes: Math.ceil((distanceKm / speedKmph) * 60),
    etaSource: "default_speed",
  };
}
