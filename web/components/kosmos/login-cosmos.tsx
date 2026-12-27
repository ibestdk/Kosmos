import { useEffect, useRef } from "react";
import type { createCosmos } from "./cosmos-scene";

export function LoginCosmos({ paused }: { paused: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<typeof createCosmos> | null>(null);
  const pauseState = useRef(paused);

  useEffect(() => {
    let active = true;
    const container = host.current;
    const surface = canvas.current;
    if (!container || !surface) return;
    if (typeof WebGL2RenderingContext === "undefined") {
      container.dataset.engine = "static";
      return;
    }
    void import("./cosmos-scene").then(({ createCosmos }) => {
      if (!active) return;
      scene.current = createCosmos(container, surface);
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
    <canvas className="login-canvas" ref={canvas} />
  </div>;
}
