import {
  AdditiveBlending, BufferGeometry, InterleavedBuffer, InterleavedBufferAttribute, Group, NormalBlending,
  Points, ShaderMaterial,
} from "three";

// Point sizes are in local world units. Project them at each star's own depth.
function particles(data: number[], dust = false) {
  const geometry = new BufferGeometry();
  const buffer = new InterleavedBuffer(new Float32Array(data), 7);
  geometry.setAttribute("position", new InterleavedBufferAttribute(buffer, 3, 0));
  geometry.setAttribute("size", new InterleavedBufferAttribute(buffer, 1, 3));
  geometry.setAttribute("tint", new InterleavedBufferAttribute(buffer, 3, 4));
  const material = new ShaderMaterial({
    transparent: true, depthWrite: false, depthTest: false,
    blending: dust ? NormalBlending : AdditiveBlending,
    uniforms: { pixels: { value: 1 } },
    vertexShader: `
      attribute float size;
      attribute vec3 tint;
      uniform float pixels;
      varying vec3 light;
      void main() {
        vec4 view = modelViewMatrix * vec4(position, 1.);
        gl_Position = projectionMatrix * view;
        float diameter = size * pixels / -view.z;
        gl_PointSize = max(1.5, diameter);
        light = tint * min(1., diameter / 1.5);
      }`,
    fragmentShader: `
      varying vec3 light;
      void main() {
        vec2 p = gl_PointCoord * 2. - 1.;
        float r = dot(p,p);
        if (r > 1.) discard;
        float glow = exp(-5. * r);
        ${dust ? "gl_FragColor = vec4(.035,.026,.032,light.r * glow);" :
          "gl_FragColor = vec4(light * (glow + .17 * exp(-1.8 * r) * (1. - r)), 1.);"}
      }`,
  });
  return new Points(geometry, material);
}

export function andromeda(small: boolean) {
  let seed = 31;
  const random = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 4294967296);
  const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(6.283185 * random());
  const disk = new Group();
  const field: number[] = [], stars: number[] = [], clouds: number[] = [], dust: number[] = [];
  const density = small ? 0.52 : 1;
  for (let i = 0; i < 30000 * density; i++) {
    const z = random() * 33 - 14;
    const d = 32 - z;
    const x = (random() - .5) * d * 2.1, y = (random() - .5) * d * .82;
    const power = random() ** 5;
    const size = d * (.0011 + power * .0023);
    const b = .18 + power * .95;
    const warm = random() < .18;
    field.push(x,y,z,size,b * (warm ? 1 : .77),b * .86,b * (warm ? .6 : 1));
    if (power > .982) field.push(x,y,z,size * 6,.036,.058,.1);
  }

  // A thick stellar bulge surrounds the compact nucleus.
  for (let i = 0; i < 14000 * density; i++) {
    const spread = .28 + 2.45 * random() ** 1.15;
    const b = .007 / density;
    clouds.push(normal()*spread, normal()*spread, normal()*spread*.42, .27 + random()*.36,
      b, b*.79, b*.62);
  }
  // Shared clusters give the two winding arms irregular knots and leading dust lanes.
  for (let i = 0; i < 3500; i++) {
    const r = 1 + random() * 10;
    const a = (i % 2) * Math.PI + 6.9 * Math.log(r) + normal() * .16;
    const strength = Math.min(1, (11 - r) / 3) * (.4 + random());
    const width = .11 + random() * .63;
    for (let j = 0; j < 32 * density; j++) {
      const diffuse = random() < .64;
      const angle = diffuse ? random() * Math.PI * 2 : a + normal() * .09;
      const radius = r + normal() * (diffuse ? .9 : width);
      const x = radius * Math.cos(angle), y = radius * Math.sin(angle);
      const z = normal() * (diffuse ? .35 : .13);
      const b = strength * (.009 + random() ** 7 * .28);
      stars.push(x,y,z,.025 + random()*.068,b*.76,b*.87,b);
      if (j % 4 === 0) {
        const h = .012 * strength * Math.min(1, r/4) / density;
        const blue = Math.max(0, Math.min(1, (r - 2.8) / 4));
        clouds.push(x,y,z,.39 + random()*.6,h*(1.26-blue*.55),h*.91,h*(.68+blue*.55));
      }
      if (j % 3 === 1 && r > 1.8) {
        const t = a - .42 + normal()*.11 + .11*Math.sin(4*a);
        const s = r + normal()*.12;
        dust.push(s*Math.cos(t),s*Math.sin(t),normal()*.06,.18+random()*.46,
          .033*strength/density * (s > 2.3 ? 1 : .25) * (.55 + .45*Math.sin(13*a+r)),0,0);
      }
    }
  }
  // Two smaller stellar companions orbit outside the spiral disk.
  const companions: number[] = [];
  for (const [x, y, z, scale] of [[-2.2, 2.8, -2, .09], [1.2, -4.35, 1, .19]]) {
    for (let i = 0; i < 420 * density; i++) {
      const spread = scale * (.2 + random());
      const light = .012 / density;
      companions.push(x + normal()*spread, y + normal()*spread*1.55, z + normal()*spread,
        scale * 1.58, light, light*.91, light*.86);
    }
  }
  const satellites = particles(companions);
  const haze = particles(clouds), lanes = particles(dust,true), lights = particles(stars);
  const sky = particles(field);
  disk.add(haze, lanes, lights);
  const layers = [haze, lanes, lights, satellites, sky];
  layers.forEach((layer, i) => { layer.renderOrder = i; });
  return { disk, satellites, sky, layers };
}
