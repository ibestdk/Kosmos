import {
  AdditiveBlending, BufferGeometry, CanvasTexture, Color, Float32BufferAttribute, Group, PerspectiveCamera,
  Points, PointsMaterial, Scene, Sprite, SpriteMaterial, WebGLRenderer,
} from "three";

function particles(count: number, galaxy: boolean) {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const center = new Color("#ffd7a3");
  const edges = ["#647bff", "#b18afa", "#57c7f7"].map(tone => new Color(tone));
  const color = new Color();

  for (let i = 0; i < count; i++) {
    const k = i * 3;
    const radius = Math.pow(Math.random(), 1.7) * 10.5;
    const arm = i % 4;
    const angle = (arm / 4) * Math.PI * 2 + radius * 0.51 + (Math.random() - 0.5) * (0.6 + radius * 0.045);
    if (galaxy) {
      positions[k] = Math.cos(angle) * radius + (Math.random() - 0.5) * 0.48;
      positions[k + 1] = Math.sin(angle) * radius + (Math.random() - 0.5) * 0.48;
      positions[k + 2] = (Math.random() - 0.5) * (0.48 + 0.9 * Math.exp(-radius * 0.65));
      color.copy(center).lerp(edges[arm % edges.length], Math.min(1, radius / 5.6));
      color.multiplyScalar(0.62 + Math.random() * 0.38);
    } else {
      positions[k] = (Math.random() - 0.5) * 106;
      positions[k + 1] = (Math.random() - 0.5) * 68;
      positions[k + 2] = -4 - Math.random() * 48;
      color.copy(edges[i % edges.length]).lerp(center, Math.random());
      color.multiplyScalar(0.35 + Math.random() * 0.65);
    }
    color.toArray(colors, k);
  }

  return new BufferGeometry()
    .setAttribute("position", new Float32BufferAttribute(positions, 3))
    .setAttribute("color", new Float32BufferAttribute(colors, 3));
}

function glowTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas textures are unavailable");
  const gradient = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  gradient.addColorStop(0, "#fff");
  gradient.addColorStop(0.16, "#fffd");
  gradient.addColorStop(0.46, "#fff4");
  gradient.addColorStop(1, "#fff0");
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 64, 64);
  return new CanvasTexture(canvas);
}

export function createCosmos(host: HTMLDivElement, canvas: HTMLCanvasElement) {
  const texture = glowTexture();
  let renderer: WebGLRenderer;
  try {
    renderer = new WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: "low-power" });
  } catch (error) {
    texture.dispose();
    throw error;
  }
  const scene = new Scene();
  const camera = new PerspectiveCamera(42, 1, 0.1, 100);
  camera.position.z = 31;
  const compact = window.matchMedia("(max-width: 700px)");
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const disk = new Group();
  disk.rotation.set(-0.77, -0.24, -0.28);
  const stars = new Points(particles(compact.matches ? 420 : 850, false), new PointsMaterial({
    size: 0.13, map: texture, transparent: true, depthWrite: false, vertexColors: true, opacity: 0.85,
  }));
  const galaxy = new Points(particles(compact.matches ? 4300 : 10000, true), new PointsMaterial({
    size: 0.125, map: texture, transparent: true, depthWrite: false, vertexColors: true, blending: AdditiveBlending,
  }));
  const halo = new Sprite(new SpriteMaterial({
    color: "#ffb581", map: texture, transparent: true, opacity: 0.59, depthWrite: false, blending: AdditiveBlending,
  }));
  halo.scale.set(6.9, 5.5, 1);
  disk.add(galaxy, halo);
  scene.add(stars, disk);

  let paused = false;
  let lost = false;
  let frame = 0;
  let previous = 0;
  let pointerX = 0;
  let pointerY = 0;
  const draw = () => renderer.render(scene, camera);
  function tick(now: number) {
    const seconds = previous ? Math.min((now - previous) / 1000, 0.05) : 0;
    previous = now;
    galaxy.rotation.z += seconds * 0.037;
    disk.rotation.y += (pointerX * 0.11 - 0.24 - disk.rotation.y) * 0.035;
    disk.rotation.x += (pointerY * 0.085 - 0.77 - disk.rotation.x) * 0.035;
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
    const halfHeight = Math.tan(camera.fov * Math.PI / 360) * camera.position.z;
    disk.position.set(compact.matches ? 0 : -halfHeight * camera.aspect * 0.37, compact.matches ? halfHeight * 0.78 : 0.05, 0);
    disk.scale.setScalar(compact.matches ? Math.min(0.66, camera.aspect * 1.05) : Math.min(1, camera.aspect * 0.72));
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
      stars.geometry.dispose();
      stars.material.dispose();
      galaxy.geometry.dispose();
      galaxy.material.dispose();
      halo.material.dispose();
      texture.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
