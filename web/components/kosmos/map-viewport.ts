export type MapViewport = {
  scale: number;
  tx: number;
  ty: number;
};

export const MIN_MAP_ZOOM = 1;
export const MAX_MAP_ZOOM = 6;
export const DEFAULT_MAP_VIEWPORT: MapViewport = { scale: 1, tx: 0, ty: 0 };

export function clampMapScale(scale: number): number {
  if (!Number.isFinite(scale)) return MIN_MAP_ZOOM;
  return Math.round(Math.max(MIN_MAP_ZOOM, Math.min(MAX_MAP_ZOOM, scale)) * 100) / 100;
}

export function clampMapViewport(viewport: MapViewport, width: number, height: number): MapViewport {
  const scale = clampMapScale(viewport.scale);
  if (scale <= 1.001 || width <= 0 || height <= 0) return DEFAULT_MAP_VIEWPORT;
  const overscroll = 20;
  const minTx = width - width * scale - overscroll;
  const maxTx = overscroll;
  const minTy = height - height * scale - overscroll;
  const maxTy = overscroll;
  return {
    scale,
    tx: Math.max(minTx, Math.min(maxTx, viewport.tx)),
    ty: Math.max(minTy, Math.min(maxTy, viewport.ty)),
  };
}

export function zoomMapAtPoint(
  viewport: MapViewport,
  nextScale: number,
  focalX: number,
  focalY: number,
  width: number,
  height: number,
): MapViewport {
  const scale = clampMapScale(nextScale);
  if (scale <= 1.001) return DEFAULT_MAP_VIEWPORT;
  const mapX = (focalX - viewport.tx) / viewport.scale;
  const mapY = (focalY - viewport.ty) / viewport.scale;
  return clampMapViewport(
    {
      scale,
      tx: focalX - mapX * scale,
      ty: focalY - mapY * scale,
    },
    width,
    height,
  );
}

export function panMapBy(
  viewport: MapViewport,
  dx: number,
  dy: number,
  width: number,
  height: number,
): MapViewport {
  if (viewport.scale <= 1.001) return DEFAULT_MAP_VIEWPORT;
  return clampMapViewport(
    {
      scale: viewport.scale,
      tx: viewport.tx + dx,
      ty: viewport.ty + dy,
    },
    width,
    height,
  );
}

export function screenToMapPoint(x: number, y: number, viewport: MapViewport): [number, number] {
  return [(x - viewport.tx) / viewport.scale, (y - viewport.ty) / viewport.scale];
}
