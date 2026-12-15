import {
  Mesh, MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, Scene, SRGBColorSpace, Texture, WebGLRenderer,
} from "three";

export function createCosmos(host: HTMLDivElement, canvas: HTMLCanvasElement, image: HTMLImageElement) {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: "low-power" });
  const scene = new Scene();
  const camera = new PerspectiveCamera(40, 1, 0.1, 100);
  camera.position.z = 32;
  const aspect = image.naturalWidth / image.naturalHeight;
  const texture = new Texture(image);
  texture.colorSpace = SRGBColorSpace;
  texture.needsUpdate = true;
  const photo = new Mesh(new PlaneGeometry(aspect, 1), new MeshBasicMaterial({ map: texture }));
  scene.add(photo);

  const compact = window.matchMedia("(max-width: 700px)");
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
    photo.rotation.z = Math.sin(elapsed * 0.14) * 0.055;
    photo.rotation.y += (pointerX * 0.037 - photo.rotation.y) * 0.04;
    photo.rotation.x += (pointerY * 0.029 - photo.rotation.x) * 0.04;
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
    const cover = Math.max(viewHeight * (mobile ? 1.46 : 1.12), viewWidth / aspect * (mobile ? 1.12 : 1.43));
    photo.scale.setScalar(cover);
    photo.position.set(mobile ? -cover * aspect * 0.045 : -viewWidth * 0.16, mobile ? viewHeight * 0.31 : 0, 0);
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
      photo.geometry.dispose();
      photo.material.dispose();
      texture.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
