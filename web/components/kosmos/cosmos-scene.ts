import { Group, PerspectiveCamera, Scene, WebGLRenderer } from "three";
import { andromeda } from "./andromeda";

export function createCosmos(host: HTMLDivElement, canvas: HTMLCanvasElement) {
  const renderer = new WebGLRenderer({ canvas, alpha: false, antialias: false, powerPreference: "low-power" });
  renderer.setClearColor(0x080d1c);
  const scene = new Scene();
  const camera = new PerspectiveCamera(40, 1, 0.1, 100);
  camera.position.z = 32;
  const compact = window.matchMedia("(max-width: 700px)");
  const { disk, satellites, sky, layers } = andromeda(compact.matches);
  const tilt = new Group();
  tilt.rotation.order = "ZXY";
  tilt.rotation.z = -.43;
  tilt.rotation.x = -1.31;
  tilt.add(disk);
  scene.add(tilt, satellites, sky);
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let paused = false;
  let lost = false;
  let frame = 0;
  let previous = 0;
  let elapsed = 0;
  let pointerX = 0;
  let pointerY = 0;
  const draw = () => renderer.render(scene, camera);

  function tick(now: number) {
    if (previous) elapsed += Math.min((now - previous) / 1000, 0.05);
    previous = now;
    satellites.rotation.z = elapsed * .006;
    disk.rotation.z = elapsed * .027;
    camera.position.x += (pointerX * 1.8 - camera.position.x) * .055;
    camera.position.y += (-pointerY * 1.4 - camera.position.y) * .055;
    camera.lookAt(0, 0, 0);
    draw();
    frame = requestAnimationFrame(tick);
  }

  function updateMotion() {
    cancelAnimationFrame(frame);
    previous = 0;
    const running = !paused && !lost && !reduced.matches && !document.hidden;
    host.dataset.motion = running ? "running" : "still";
    if (running) frame = requestAnimationFrame(tick);
  }

  function resize() {
    const { clientWidth: width, clientHeight: height } = host;
    if (lost || !width || !height) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, compact.matches ? 1.15 : 1.5));
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    const viewHeight = 2 * Math.tan(camera.fov * Math.PI / 360) * camera.position.z;
    const viewWidth = viewHeight * camera.aspect;
    const mobile = compact.matches;
    tilt.scale.setScalar(Math.min(viewWidth * (mobile ? .048 : .033), 1.95));
    satellites.scale.copy(tilt.scale);
    camera.setViewOffset(width, height, width * (mobile ? .05 : .19), mobile ? height * .39 : 0, width, height);
    sky.position.set(-viewWidth * (mobile ? .05 : .19), mobile ? viewHeight * .39 : 0, 0);
    for (const layer of layers) {
      layer.material.uniforms.pixels.value = canvas.height * camera.position.z / viewHeight *
        (layer === sky ? 1 : tilt.scale.x);
    }
    draw();
  }

  function pointer(event: PointerEvent) {
    if (event.pointerType !== "mouse") return;
    pointerX = (event.clientX / window.innerWidth) * 2 - 1;
    pointerY = (event.clientY / window.innerHeight) * 2 - 1;
  }

  function onLost(event: Event) {
    event.preventDefault();
    lost = true;
    host.dataset.engine = "static";
    updateMotion();
  }

  function onRestore() {
    lost = false;
    resize();
    host.dataset.engine = "webgl";
    updateMotion();
  }

  const observer = new ResizeObserver(resize);
  observer.observe(host);
  reduced.addEventListener("change", updateMotion);
  document.addEventListener("visibilitychange", updateMotion);
  window.addEventListener("pointermove", pointer, { passive: true });
  canvas.addEventListener("webglcontextlost", onLost);
  canvas.addEventListener("webglcontextrestored", onRestore);
  resize();
  host.dataset.engine = "webgl";
  updateMotion();

  return {
    setPaused(value: boolean) { paused = value; updateMotion(); },
    dispose() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      reduced.removeEventListener("change", updateMotion);
      document.removeEventListener("visibilitychange", updateMotion);
      window.removeEventListener("pointermove", pointer);
      canvas.removeEventListener("webglcontextlost", onLost);
      canvas.removeEventListener("webglcontextrestored", onRestore);
      for (const layer of layers) {
        layer.geometry.dispose();
        layer.material.dispose();
      }
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
