export const THAILAND_COORDS: [number, number] = [100.5018, 13.7563];

// Mainland anchor overrides prevent multi-polygon/overseas territories (e.g. US, FR, RU, ID)
// from placing arc origins in the ocean or distant islands.
export const COUNTRY_ANCHOR_OVERRIDES: Record<string, [number, number]> = {
  TH: THAILAND_COORDS,
  US: [-98.5795, 39.8283],
  CA: [-106.3468, 56.1304],
  RU: [60.6, 56.8],
  FR: [2.2137, 46.2276],
  GB: [-1.1743, 52.3555],
  DE: [10.4515, 51.1657],
  NL: [5.2913, 52.1326],
  CN: [104.1954, 35.8617],
  JP: [138.2529, 36.2048],
  KR: [127.7669, 35.9078],
  SG: [103.8198, 1.3521],
  MY: [101.9758, 4.2105],
  ID: [106.8456, -6.2088],
  VN: [105.8342, 21.0278],
  PH: [120.9842, 14.5995],
  IN: [78.9629, 20.5937],
  AU: [133.7751, -25.2744],
  BR: [-51.9253, -14.235],
  ZA: [22.9375, -30.5595],
  AE: [54.3773, 24.4539],
  HK: [114.1694, 22.3193],
  TW: [121.5654, 25.033],
};

export function quadraticControlPoint(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  mapHeight: number,
): [number, number] {
  const mx = (x0 + x1) * 0.5;
  const my = (y0 + y1) * 0.5;
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const lift = Math.min(dist * 0.28, mapHeight * 0.28);
  return [mx, my - lift];
}

export function pointOnQuadratic(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  t: number,
): [number, number] {
  const u = 1 - t;
  return [
    u * u * x0 + 2 * u * t * cx + t * t * x1,
    u * u * y0 + 2 * u * t * cy + t * t * y1,
  ];
}

export function arcToneColor(ratio: number, highlighted: boolean): string {
  if (highlighted) return "#38bdf8";
  if (ratio >= 0.55) return "#fb7185";
  if (ratio >= 0.22) return "#fbbf24";
  return "#2dd4bf";
}
