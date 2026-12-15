import { useEffect, useRef } from "react";
import Image from "next/image";
import andromeda from "@/app/andromeda.webp";
import type { createCosmos } from "./cosmos-scene";

export function LoginCosmos({ paused }: { paused: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const backdrop = useRef<HTMLImageElement>(null);
  const scene = useRef<ReturnType<typeof createCosmos> | null>(null);
  const pauseState = useRef(paused);

  useEffect(() => {
    let active = true;
    const container = host.current;
    const surface = canvas.current;
    const image = backdrop.current;
    if (!container || !surface || !image) return;
    void Promise.all([import("./cosmos-scene"), image.decode()]).then(([{ createCosmos }]) => {
      if (!active) return;
      scene.current = createCosmos(container, surface, image);
      scene.current.setPaused(pauseState.current);
    }).catch(() => { if (active) container.dataset.engine = "static"; });
    return () => {
      active = false;
      scene.current?.dispose();
      scene.current = null;
    };
  }, []);

  useEffect(() => {
    pauseState.current = paused;
    scene.current?.setPaused(paused);
  }, [paused]);

  return <div className="login-scene" aria-hidden="true" data-engine="static" ref={host}>
    <Image src={andromeda} className="login-backdrop" alt="" unoptimized loading="eager" ref={backdrop} />
    <canvas className="login-canvas" ref={canvas} />
  </div>;
}
