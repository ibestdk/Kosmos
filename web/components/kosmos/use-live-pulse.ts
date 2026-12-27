import { useEffect, useRef, useState } from "react";

export function computeSurgeIntensity(nowMs: number, surgeUntilMs: number, durationMs = 2400): number {
  if (surgeUntilMs <= nowMs || durationMs <= 0) return 0;
  return Math.max(0, Math.min(1, (surgeUntilMs - nowMs) / durationMs));
}

export function useLivePulse(revision: number, durationMs = 2400) {
  const prevRef = useRef(revision);
  const [surging, setSurging] = useState(false);
  const [pulseCount, setPulseCount] = useState(0);

  useEffect(() => {
    if (revision <= prevRef.current) {
      prevRef.current = revision;
      return;
    }
    prevRef.current = revision;
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      setSurging(true);
      setPulseCount(c => c + 1);
    });
    const timer = window.setTimeout(() => {
      if (!cancelled) setSurging(false);
    }, durationMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [revision, durationMs]);

  return { surging, pulseCount };
}
