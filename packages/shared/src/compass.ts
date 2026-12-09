// 8-point compass. Used for a blind's "good winds": the directions the wind can
// blow FROM and still hunt the spot well (for a duck blind, roughly wind at your
// back or quartering, because ducks land into the wind, facing you).

export const COMPASS_POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;
export type CompassPoint = (typeof COMPASS_POINTS)[number];

/** Center bearing of each compass point in degrees (N = 0, clockwise). */
export function compassToDegrees(p: CompassPoint): number {
  return COMPASS_POINTS.indexOf(p) * 45;
}

/** Nearest 8-point compass direction for a bearing in degrees. */
export function degreesToCompass(deg: number): CompassPoint {
  const i = Math.round((((deg % 360) + 360) % 360) / 45) % 8;
  return COMPASS_POINTS[i];
}
