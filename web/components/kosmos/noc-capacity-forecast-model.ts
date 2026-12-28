export type RegressionPoint = { x: number; y: number };

export type LinearRegressionResult = {
  slopePerDay: number;
  intercept: number;
  projected7d: number;
  projected30d: number;
  daysTo90: number | null;
  daysTo100: number | null;
  risk: "Critical" | "Warning" | "Stable" | "Insufficient";
};

export function clampPct(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(100, v));
}

export function fitLinearRegression(points: RegressionPoint[]): LinearRegressionResult {
  const valid = points.filter(p => Number.isFinite(p.x) && Number.isFinite(p.y));
  if (valid.length === 0) {
    return {
      slopePerDay: 0,
      intercept: 0,
      projected7d: 0,
      projected30d: 0,
      daysTo90: null,
      daysTo100: null,
      risk: "Insufficient",
    };
  }

  const last = valid[valid.length - 1];
  const current = clampPct(last.y);

  if (valid.length < 2) {
    return {
      slopePerDay: 0,
      intercept: current,
      projected7d: current,
      projected30d: current,
      daysTo90: current >= 90 ? 0 : null,
      daysTo100: current >= 100 ? 0 : null,
      risk: current >= 90 ? "Critical" : current >= 75 ? "Warning" : "Insufficient",
    };
  }

  const meanX = valid.reduce((acc, p) => acc + p.x, 0) / valid.length;
  const meanY = valid.reduce((acc, p) => acc + clampPct(p.y), 0) / valid.length;
  let num = 0;
  let den = 0;
  for (const p of valid) {
    const dx = p.x - meanX;
    num += dx * (clampPct(p.y) - meanY);
    den += dx * dx;
  }

  const slope = den > 1e-6 ? num / den : 0;
  const intercept = meanY - slope * meanX;
  const fittedNow = clampPct(intercept + slope * last.x);
  const baseVal = (current + fittedNow) / 2;

  const projected7d = Math.round(clampPct(baseVal + slope * 7) * 10) / 10;
  const projected30d = Math.round(clampPct(baseVal + slope * 30) * 10) / 10;

  let daysTo90: number | null = current >= 90 ? 0 : slope > 0.05 ? Math.ceil((90 - current) / slope) : null;
  if (daysTo90 !== null && daysTo90 > 365) daysTo90 = null;

  let daysTo100: number | null = current >= 100 ? 0 : slope > 0.05 ? Math.ceil((100 - current) / slope) : null;
  if (daysTo100 !== null && daysTo100 > 365) daysTo100 = null;

  const risk: LinearRegressionResult["risk"] =
    current >= 90 || (daysTo90 !== null && daysTo90 <= 7)
      ? "Critical"
      : current >= 75 || (daysTo90 !== null && daysTo90 <= 30)
        ? "Warning"
        : "Stable";

  return {
    slopePerDay: Math.round(slope * 1000) / 1000,
    intercept: Math.round(intercept * 100) / 100,
    projected7d,
    projected30d,
    daysTo90,
    daysTo100,
    risk,
  };
}

export function formatDaysToFull(days: number | null | undefined): string {
  if (days === null || days === undefined) return "Stable (>1y)";
  if (days <= 0) return "At threshold";
  return `${days}d`;
}
