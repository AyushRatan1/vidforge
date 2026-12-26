// VidForge world3d runtime: builds a low-poly diorama from a JSON "world" and renders it frame by frame.
// Driven from Python (engine/world3d.py) through Playwright: VF.setup(world, opts) once, then VF.frame(t) per frame.
// All times in the world are absolute seconds (Python resolves scene references before calling setup).
// Everything is deterministic: no Math.random, no wall clock.

import * as T3 from "./vendor/three.module.js";
import { mergeGeometries } from "./vendor/BufferGeometryUtils.js";
import { HDRLoader } from "./vendor/HDRLoader.js";
import { EffectComposer } from "./vendor/EffectComposer.js";
import { ShaderPass } from "./vendor/ShaderPass.js";
import { UnrealBloomPass } from "./vendor/UnrealBloomPass.js";
import { GTAOPass } from "./vendor/GTAOPass.js";
import { BokehPass } from "./vendor/BokehPass.js";

// ------------------------------------------------------------------ look: physically based mode
// world.look = {pbr: true, ...} turns every Lambert/Phong material the kits make into a MeshStandardMaterial, so the
// scene picks up image-based light from an HDRI (env keys: hdri, bg, bg_blur, env_intensity). Kits keep their code:
// THREE.MeshLambertMaterial / MeshPhongMaterial below are factories that return the PBR material in that mode.
let PBR = false, LOOK = {};
function stdParams(p = {}, kind) {
  const q = { ...p };
  const shin = num(q.shininess, 30), spec = q.specular;
  for (const k of ["shininess", "specular", "combine", "reflectivity", "refractionRatio", "specularMap"]) delete q[k];
  if (q.flatShading && !LOOK.flat) q.flatShading = false;
  if (kind === "lambert") {
    if (q.roughness === undefined) q.roughness = num(LOOK.rough, 0.78);
    if (q.metalness === undefined) q.metalness = 0;
  } else {
    if (q.roughness === undefined) q.roughness = clamp(1.05 - Math.log10(shin + 1) * 0.33, 0.25, 0.9);
    const c = new T3.Color(spec === undefined ? 0x111111 : spec);
    if (q.metalness === undefined) q.metalness = clamp(((c.r + c.g + c.b) / 3 - 0.15) * 1.4, 0, 0.75);
  }
  if (q.envMapIntensity === undefined) q.envMapIntensity = num(LOOK.env, 1);
  return q;
}
// Surface detail: in PBR mode every plain (untextured, opaque) surface gets a faint world-space grain, so big flat
// faces read as stone, snow or paint instead of plastic. Octaves smaller than a pixel fade out, so it never shimmers.
// look.detail sets the strength (0.14, false for none), look.detail_scale the size (0.6 = features about 1.7 units).
const DETAIL = { amt: { value: 0.14 }, scale: { value: 0.6 } };
const DETAIL_GLSL = `
uniform float dAmt; uniform float dScale; varying vec3 vWPos;
float dHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float dNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(dHash(i), dHash(i + vec3(1, 0, 0)), f.x), mix(dHash(i + vec3(0, 1, 0)), dHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(dHash(i + vec3(0, 0, 1)), dHash(i + vec3(1, 0, 1)), f.x), mix(dHash(i + vec3(0, 1, 1)), dHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
float detailFactor(vec3 p) {
  vec3 q = p * dScale; float n = 0.0, a = 0.5, tot = 0.0;
  for (int o = 0; o < 4; o++) {
    float w = a * (1.0 - smoothstep(0.35, 1.0, length(fwidth(q))));
    n += w * (dNoise(q) - 0.5); tot += a; q *= 2.03; a *= 0.5;
  }
  return 1.0 + dAmt * 2.0 * n / tot;
}`;
function addDetail(m) {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.dAmt = DETAIL.amt; sh.uniforms.dScale = DETAIL.scale;
    sh.vertexShader = sh.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vWPos;")
      .replace("#include <project_vertex>", `#include <project_vertex>
        #ifdef USE_INSTANCING
          vWPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        #else
          vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        #endif`);
    sh.fragmentShader = sh.fragmentShader.replace("#include <common>", "#include <common>\n" + DETAIL_GLSL)
      .replace("#include <map_fragment>", "#include <map_fragment>\n  diffuseColor.rgb *= detailFactor(vWPos);");
  };
  m.customProgramCacheKey = () => "vf-detail";
  return m;
}
function stdMat(p = {}, kind) {
  const q = stdParams(p, kind), plain = !q.map && !q.transparent && !p.noDetail;
  delete q.noDetail;
  const m = new T3.MeshStandardMaterial(q);
  return plain && DETAIL.amt.value > 0 ? addDetail(m) : m;
}
function plainParams(p = {}) { const q = { ...p }; delete q.noDetail; return q; }
function LambertShim(p) { return PBR ? stdMat(p, "lambert") : new T3.MeshLambertMaterial(plainParams(p)); }
function PhongShim(p) { return PBR ? stdMat(p, "phong") : new T3.MeshPhongMaterial(plainParams(p)); }
const THREE = { ...T3, MeshLambertMaterial: LambertShim, MeshPhongMaterial: PhongShim };

// ------------------------------------------------------------------ assets (served from ./assets, loaded before setup)
// HDRI skies (Poly Haven, CC0) and NASA Earth maps (public domain), via the three.js examples.
const HDRI_NAMES = ["coast", "clear", "golden", "sunset", "studio", "studio2", "night", "bridge"];
const HDR = {}, IMG = {}, TEXC = {};
let PMREM = null;
async function loadHDR(name) {
  if (HDR[name]) return HDR[name];
  const tex = await new HDRLoader().loadAsync(`assets/hdri/${name}.hdr`);
  tex.mapping = T3.EquirectangularReflectionMapping;
  if (!PMREM) PMREM = new T3.PMREMGenerator(R);
  const pmrem = PMREM.fromEquirectangular(tex).texture;
  // horizon colour (average of the rows just above the horizon), used as the fog colour so far objects melt into the sky
  const { data, width, height } = tex.image, isHalf = tex.type === T3.HalfFloatType;
  const val = (i) => (isHalf ? T3.DataUtils.fromHalfFloat(data[i]) : data[i]);
  const ch = data.length / (width * height);
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = Math.floor(height * 0.44); y < Math.floor(height * 0.49); y++) for (let x = 0; x < width; x += 4) {
    const i = (y * width + x) * ch; r += val(i); g += val(i + 1); b += val(i + 2); n++;
  }
  const horizon = new T3.Color().setRGB(Math.min(r / n, 1.5), Math.min(g / n, 1.5), Math.min(b / n, 1.5), T3.LinearSRGBColorSpace);
  HDR[name] = { tex, pmrem, horizon, sky: skyOnly(tex, name) };
  return HDR[name];
}
// The photo with everything low on the horizon (dunes, trees, buildings) replaced by a smooth haze: the sky above a
// per-photo cut line stays, below it the colour runs smoothly from the sky at the cut to a bright horizon haze, and
// the ground is that haze. Used as the backdrop for open-sea and aerial shots.
const SKY_CUT = { coast: 0.3, clear: 0.4, golden: 0.3, sunset: 0.13, night: 0.42, bridge: 0.25, studio: 0.3, studio2: 0.3 };
function skyOnly(tex, name) {
  const { data, width: w, height: h } = tex.image, isHalf = tex.type === T3.HalfFloatType, ch = data.length / (w * h);
  const get = (i) => (isHalf ? T3.DataUtils.fromHalfFloat(data[i]) : data[i]);
  const out = new data.constructor(data.length);
  out.set(data);
  const put = (i, v) => { out[i] = isHalf ? T3.DataUtils.toHalfFloat(v) : v; };
  const yc = Math.floor(h * (SKY_CUT[name] || 0.36)), yb = Math.max(0, yc - Math.floor(h * 0.07)), yh = Math.floor(h * 0.5);
  // colour at the cut: blurred along the row (local) and averaged over the whole row (global)
  const loc = new Float32Array(w * 3), glob = [0, 0, 0];
  for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    let a = 0, m = 0;
    for (let y = Math.max(0, yb - 6); y < yb; y++) for (let dx = -64; dx <= 64; dx += 8) { a += get((y * w + ((x + dx + w) % w)) * ch + c); m++; }
    loc[x * 3 + c] = a / m; glob[c] += a / m / w;
  }
  const hz = glob.map((v) => v * 1.12);
  for (let y = yb; y < h; y++) {
    const fade = clamp((y - yb) / Math.max(1, yc - yb)), f2 = fade * fade * (3 - 2 * fade);
    const u = clamp((y - yc) / Math.max(1, yh - yc)), below = clamp((y - yh) / (h - yh));
    for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
      const i = (y * w + x) * ch + c;
      const grad = y < yc ? loc[x * 3 + c] : lerp(lerp(loc[x * 3 + c], glob[c], clamp(u * 2)), hz[c], u * u) * (1 - 0.15 * below);
      put(i, y < yc ? lerp(get(i), grad, f2) : grad);
    }
  }
  const t = new T3.DataTexture(out, w, h, tex.format, tex.type);
  t.mapping = T3.EquirectangularReflectionMapping; t.colorSpace = tex.colorSpace; t.flipY = tex.flipY;
  t.minFilter = tex.minFilter; t.magFilter = tex.magFilter; t.generateMipmaps = tex.generateMipmaps; t.needsUpdate = true;
  return t;
}
function loadImage(url) {
  if (IMG[url]) return Promise.resolve(IMG[url]);
  return new Promise((res, rej) => { const im = new Image(); im.onload = () => { IMG[url] = im; res(im); }; im.onerror = () => rej(new Error("asset " + url)); im.src = url; });
}
function imgTex(url, srgb = true) {
  const key = url + (srgb ? ":s" : ":l");
  if (TEXC[key]) return TEXC[key];
  const t = new T3.Texture(IMG[url]); t.needsUpdate = true; t.anisotropy = 4;
  if (srgb) t.colorSpace = T3.SRGBColorSpace;
  TEXC[key] = t; return t;
}
async function preload(world) {
  const want = new Set();
  for (const k of world.env || []) if (k.hdri) want.add(k.hdri);
  if (world.look && world.look.hdri) want.add(world.look.hdri);
  for (const n of want) if (HDRI_NAMES.includes(n)) await loadHDR(n);
  const objs = world.objects || [];
  const urls = [];
  if (objs.some((o) => o.type === "earth" && o.real)) urls.push("assets/earth/day.jpg", "assets/earth/night.jpg", "assets/earth/brc.jpg", "assets/earth/spec.jpg");
  if (objs.some((o) => o.type === "satmap")) urls.push("assets/earth/day.jpg", "assets/earth/brc.jpg");
  if (world.look && world.look.pbr && objs.some((o) => o.type === "ocean")) urls.push("assets/water/normals.jpg");
  for (const u of urls) await loadImage(u);
  if (objs.some((o) => o.type === "tag")) { try { await document.fonts.load("600 72px Poppins"); } catch (e) { /* falls back to sans-serif */ } }
}

// ------------------------------------------------------------------ helpers
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, u) => a + (b - a) * u;
const easeInOut = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const easeOut = (x) => 1 - Math.pow(1 - x, 3);
const easeOutBack = (x) => { const c1 = 1.4, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
const smooth = (x) => x * x * (3 - 2 * x);
const num = (v, d) => (typeof v === "number" && isFinite(v) ? v : d);
const vec = (a, d = [0, 0, 0]) => (Array.isArray(a) ? [num(a[0], d[0]), num(a[1], d[1]), num(a[2], d[2])] : d.slice());

function rng(seed) {
  let a = (seed >>> 0) || 1;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// progress of a {from, to} window at time t (0 before, 1 after)
function prog(w, t, defDur = 1) {
  if (!w) return 1;
  const f = num(w.from, 0), to = num(w.to, f + defDur);
  if (t <= f) return 0;
  if (t >= to) return 1;
  return (t - f) / Math.max(1e-6, to - f);
}

// ------------------------------------------------------------------ materials
const MAT = new Map();
function mat(color, opts = {}) {
  const key = color + JSON.stringify(opts);
  if (!MAT.has(key)) {
    const m = new THREE.MeshLambertMaterial({ color, flatShading: true, ...opts });
    MAT.set(key, m);
  }
  return MAT.get(key);
}

let STONE_TEX = null;
function stoneTexture() {
  if (STONE_TEX) return STONE_TEX;
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  g.fillStyle = "#ffffff"; g.fillRect(0, 0, 256, 256);
  const r = rng(11);
  const rows = 4;
  for (let y = 0; y < rows; y++) {
    const h = 256 / rows, off = (y % 2) * 32;
    for (let x = -64; x < 256; x += 64) {
      const v = 228 + Math.floor(r() * 22);
      g.fillStyle = `rgb(${v},${v - 2},${v - 6})`;
      g.fillRect(x + off + 2, y * h + 2, 60, h - 4);
    }
  }
  g.fillStyle = "rgba(90,80,70,0.55)";
  for (let y = 0; y <= rows; y++) g.fillRect(0, y * (256 / rows) - 1, 256, 2);
  STONE_TEX = new THREE.CanvasTexture(c);
  STONE_TEX.colorSpace = THREE.SRGBColorSpace;
  STONE_TEX.wrapS = STONE_TEX.wrapT = THREE.RepeatWrapping;
  STONE_TEX.anisotropy = 1;
  return STONE_TEX;
}
function stoneMat(color, rx = 1, ry = 1) {
  const key = `stone:${color}:${rx.toFixed(2)}:${ry.toFixed(2)}`;
  if (!MAT.has(key)) {
    const tex = stoneTexture().clone();
    tex.needsUpdate = true;
    tex.repeat.set(Math.max(0.25, rx), Math.max(0.25, ry));
    MAT.set(key, new THREE.MeshLambertMaterial({ color, map: tex }));
  }
  return MAT.get(key);
}
function surface(o, color, w, h) {
  if (o.texture !== "stone") return mat(color);
  if (Array.isArray(o.block)) return stoneMat(color, w / (4 * num(o.block[0], 1.2)), h / (4 * num(o.block[1], 0.6)));   // block [w, h]
  return stoneMat(color, w / 2.2, h / 1.1);
}

function shadow(obj, cast = true, recv = true) {
  obj.traverse((m) => { if (m.isMesh) { m.castShadow = cast; m.receiveShadow = recv; } });
  return obj;
}

function box(w, h, d, m, x = 0, y = 0, z = 0) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  mesh.position.set(x, y, z);
  return mesh;
}

// ------------------------------------------------------------------ geometry helpers
// Software WebGL pays per draw call, so composite objects merge their static meshes into one mesh per material.
// With `rebase` the merged part's origin moves to the bottom of its bounds, so "rise" and stagger grow it from its base.
const KEEP_ATTRS = new Set(["position", "normal", "uv", "color"]);
function merged(root, rebase = true) {
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const byMat = new Map();
  let minY = Infinity;
  root.traverse((c) => {
    if (!c.isMesh) return;
    const geo = c.geometry.index ? c.geometry.toNonIndexed() : c.geometry.clone();
    geo.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, c.matrixWorld));
    for (const k of Object.keys(geo.attributes)) if (!KEEP_ATTRS.has(k)) geo.deleteAttribute(k);
    if (!geo.attributes.uv) geo.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
    if (!geo.attributes.normal) geo.computeVertexNormals();
    geo.computeBoundingBox();
    minY = Math.min(minY, geo.boundingBox.min.y);
    if (!byMat.has(c.material)) byMat.set(c.material, []);
    byMat.get(c.material).push(geo);
  });
  const out = new THREE.Group();
  if (!isFinite(minY)) return out;
  const dy = rebase ? minY : 0;
  for (const [m, geos] of byMat) {
    const g = mergeGeometries(geos, false);
    if (!g) continue;
    if (dy) g.translate(0, -dy, 0);
    out.add(new THREE.Mesh(g, m));
  }
  out.position.y = dy;
  return out;
}

const tint = (hex, f = 1) => { const c = new THREE.Color(hex); if (f !== 1) c.multiplyScalar(f); return c; };

// A flat-shaded, vertex-coloured triangle soup: a whole rock, ramp or road becomes one mesh and one draw call.
// `out` is the direction the face should look; the winding is fixed to match so nothing is culled by mistake.
class Soup {
  constructor() { this.pos = []; this.col = []; }
  tri(a, b, c, color, out) {
    if (out) {
      const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (nx * out[0] + ny * out[1] + nz * out[2] < 0) { const t = b; b = c; c = t; }
    }
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
    for (let i = 0; i < 3; i++) this.col.push(color.r, color.g, color.b);
  }
  quad(a, b, c, d, color, out) { this.tri(a, b, c, color, out); this.tri(a, c, d, color, out); }
  geometry(geo, matrix, color) {          // append a ready-made geometry (already wound correctly)
    const g = (geo.index ? geo.toNonIndexed() : geo.clone()).applyMatrix4(matrix);
    const p = g.attributes.position.array;
    for (let i = 0; i < p.length; i += 9) {
      this.pos.push(p[i], p[i + 1], p[i + 2], p[i + 3], p[i + 4], p[i + 5], p[i + 6], p[i + 7], p[i + 8]);
      const c = typeof color === "function" ? color(i / 9) : color;
      for (let k = 0; k < 3; k++) this.col.push(c.r, c.g, c.b);
    }
  }
  mesh() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(new Float32Array((this.pos.length / 3) * 2), 2));
    g.computeVertexNormals();
    return new THREE.Mesh(g, mat("#ffffff", { vertexColors: true }));
  }
}

// an arched opening (round or pointed) standing on y=0, centred on x=0, facing +z
function archShape(w, h, pointed = false) {
  const s = new THREE.Shape(), r = w / 2;
  if (pointed) {
    const spring = Math.max(0.02, h - r * 1.25);
    s.moveTo(-r, 0); s.lineTo(-r, spring);
    s.quadraticCurveTo(-r, spring + r * 0.95, 0, spring + r * 1.25);
    s.quadraticCurveTo(r, spring + r * 0.95, r, spring);
    s.lineTo(r, 0); s.lineTo(-r, 0);
  } else {
    const spring = Math.max(0.02, h - r);
    s.moveTo(-r, 0); s.lineTo(-r, spring);
    s.absarc(0, spring, r, Math.PI, 0, true);
    s.lineTo(r, 0); s.lineTo(-r, 0);
  }
  return s;
}
function archMesh(w, h, color, pointed = true) {
  return new THREE.Mesh(new THREE.ShapeGeometry(archShape(w, h, pointed), 5), mat(color));
}

// a small domed kiosk (chhatri): four posts, a slab and a dome
function chhatri(g, x, y, z, r, light, dark) {
  const ph = r * 1.5;
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) g.add(box(r * 0.2, ph, r * 0.2, mat(light), x + sx * r * 0.72, y + ph / 2, z + sz * r * 0.72));
  g.add(box(r * 2.0, r * 0.2, r * 2.0, mat(dark), x, y + ph + r * 0.1, z));
  const dm = new THREE.Mesh(new THREE.SphereGeometry(r * 0.88, 10, 5, 0, Math.PI * 2, 0, Math.PI / 2), mat(light));
  dm.position.set(x, y + ph + r * 0.2, z); g.add(dm);
  const fin = new THREE.Mesh(new THREE.ConeGeometry(r * 0.12, r * 0.6, 6), mat("#c9a24a"));
  fin.position.set(x, y + ph + r * 0.2 + r * 0.88 + r * 0.25, z); g.add(fin);
}

// ------------------------------------------------------------------ styles
const STYLES = {
  desert: { sky: "#dccfb6", fog: [40, 120], ground: "#d9bf8f", sun: [14, 22, 10], sunColor: "#fff1d8", sunI: 2.1,
            hemiSky: "#fff4e2", hemiGround: "#7a5536", hemiI: 1.25,
            strata: [["#d9bf8f", 0.35], ["#b98a5c", 1.6], ["#8c5f3e", 2.6], ["#6f4a31", 3.2], ["#5a3c28", 14]],
            rock: ["#a56f4b", "#8f5f40", "#b5815a", "#7f5439", "#9a6847"], rockTop: "#c09a6c" },
  golden: { sky: "#e8c9a0", fog: [35, 110], ground: "#d7b07a", sun: [-16, 12, 8], sunColor: "#ffd9a8", sunI: 2.3,
            hemiSky: "#ffe6c7", hemiGround: "#6b4630", hemiI: 1.1,
            strata: [["#d7b07a", 0.35], ["#b07d50", 1.6], ["#875a3a", 2.6], ["#6b452e", 3.2], ["#563824", 14]],
            rock: ["#a86d47", "#925d3c", "#ba7f55", "#83543a", "#9c6644"], rockTop: "#c49a66" },
  green: { sky: "#cfe0e6", fog: [45, 130], ground: "#8db35c", sun: [12, 22, 10], sunColor: "#fffaf0", sunI: 2.0,
           hemiSky: "#f2fbff", hemiGround: "#5a4a32", hemiI: 1.3,
           strata: [["#8db35c", 0.3], ["#8a6a45", 1.6], ["#6f5236", 2.6], ["#5b4330", 3.2], ["#4a3627", 14]],
           rock: ["#8e877a", "#7a7469", "#9e978b", "#6c675e", "#857e72"], rockTop: "#86a95a" },
  overcast: { sky: "#c9ccd1", fog: [35, 110], ground: "#b9b2a2", sun: [10, 24, 6], sunColor: "#f4f4f4", sunI: 1.4,
              hemiSky: "#f0f2f5", hemiGround: "#6d6559", hemiI: 1.5,
              strata: [["#b9b2a2", 0.35], ["#9a8c76", 1.6], ["#7b6d5a", 2.6], ["#62574a", 3.2], ["#4f463c", 14]],
              rock: ["#8f877b", "#7d766b", "#a0988c", "#6f695f", "#878074"], rockTop: "#a59e8e" },
  night: { sky: "#141a2b", fog: [30, 90], ground: "#4a4a55", sun: [-8, 18, 6], sunColor: "#aebbe0", sunI: 1.0,
           hemiSky: "#5b6a92", hemiGround: "#1d1d24", hemiI: 0.9,
           strata: [["#4a4a55", 0.35], ["#3d3a40", 1.6], ["#332f35", 2.6], ["#2a272c", 3.2], ["#221f24", 14]],
           rock: ["#4a4650", "#403c46", "#56525c", "#38353d", "#46424c"], rockTop: "#55535e" },
};
let STYLE = STYLES.desert;

// ------------------------------------------------------------------ build animation wrapper
// Every object sits in a holder group. `build` animates its appearance, `hide` its removal.
function applyBuild(holder, o, t) {
  const b = o.build;
  let visible = true;
  if (o.hide && num(o.hide.at, Infinity) <= t) {
    // hide ops: "shrink" (default, scale to nothing), "lower" (flatten into the ground), "sink" (slide down)
    const p = clamp((t - o.hide.at) / Math.max(0.05, num(o.hide.dur, 0.4)));
    if (p >= 1) { holder.visible = false; return; }
    holder.position.copy(holder.userData.base);
    const hop = o.hide.op || "shrink";
    if (hop === "lower") holder.scale.set(1, Math.max(0.001, 1 - easeInOut(p)), 1);
    else if (hop === "sink") { holder.scale.set(1, 1, 1); holder.position.y -= easeInOut(p) * num(o.hide.depth, 4); }
    else holder.scale.setScalar(Math.max(0.001, 1 - easeInOut(p)));
    if (holder.userData.stagger) holder.userData.stagger(1);
    holder.visible = true;
    return;
  }
  holder.scale.set(1, 1, 1);
  holder.position.copy(holder.userData.base);
  if (!b) { holder.visible = true; return; }
  const p = prog(b, t);
  const op = b.op || "rise";
  if (p <= 0 && op !== "none") visible = false;
  holder.visible = visible;
  if (!visible) return;
  if (op === "rise" || (op === "stagger" && !holder.userData.stagger)) holder.scale.y = Math.max(0.001, easeOut(p));
  else if (op === "grow") holder.scale.setScalar(Math.max(0.001, easeOutBack(p)));
  else if (op === "drop") holder.position.y += (1 - easeOut(p)) * num(b.height, 8);
  else if (op === "slide") {
    const d = vec(b.offset, [0, 0, 6]);
    const u = 1 - easeInOut(p);
    holder.position.x += d[0] * u; holder.position.y += d[1] * u; holder.position.z += d[2] * u;
  }
  // "stagger" ops are handled by the object itself through holder.userData.stagger(p)
  if (holder.userData.stagger) holder.userData.stagger(op === "stagger" || b.stagger ? p : 1);
}

// Composite objects reveal their parts one by one when build.stagger is set (or op is "stagger").
function staggerParts(parts, mode = "rise") {
  return (p) => {
    const n = parts.length;
    parts.forEach((m, k) => {
      const a = k / n, w = Math.max(1 / n, 0.15);
      const q = clamp((p - a * (1 - w)) / w);
      m.visible = q > 0;
      if (!m.visible) return;
      const base = m.userData.baseY ?? (m.userData.baseY = m.position.y);
      if (mode === "drop") { m.position.y = base + (1 - easeOut(q)) * 3; m.scale.set(1, 1, 1); }
      else { m.position.y = base; m.scale.set(1, Math.max(0.001, easeOut(q)), 1); }
    });
  };
}

// ------------------------------------------------------------------ terrain with animated excavations
function makeTerrain(T, style) {
  const width = num(T.width, 40), length = num(T.length, 40), cut = num(T.cut, 0);
  const X0 = -width / 2, X1 = width / 2, Z0 = cut - length, Z1 = cut;
  const strata = (T.strata || style.strata).map((s) => (Array.isArray(s) ? { color: s[0], thickness: s[1] } : s));
  const D = strata.reduce((a, s) => a + num(s.thickness, 1), 0);
  const bounds = []; let acc = 0;
  for (const s of strata) { bounds.push([-acc, -(acc + num(s.thickness, 1)), s.color]); acc += num(s.thickness, 1); }
  const colorAt = (y) => { for (const [a, b, c] of bounds) if (y <= a && y >= b) return c; return bounds[bounds.length - 1][2]; };
  const digs = (T.digs || []).map((d) => ({
    x0: Math.max(X0, Math.min(num(d.x0, -2), num(d.x1, 2))), x1: Math.min(X1, Math.max(num(d.x0, -2), num(d.x1, 2))),
    z0: Math.max(Z0, Math.min(num(d.z0, -2), num(d.z1, 2))), z1: Math.min(Z1, Math.max(num(d.z0, -2), num(d.z1, 2))),
    depth: Math.min(D - 0.05, num(d.depth, 3)), from: d.from, to: d.to, start: num(d.start_depth, 0),
  }));
  const group = new THREE.Group();
  let last = null;     // not "": a terrain without digs has an empty signature and must still be built once

  // the world outside the block: three flat aprons so the horizon reads as endless ground
  const apron = mat(style.ground);
  const far = 260;
  const aprons = new THREE.Group();
  aprons.add(box(far * 2, 0.2, far, apron, 0, -0.1, Z0 - far / 2));
  aprons.add(box(far, 0.2, length, apron, X0 - far / 2, -0.1, (Z0 + Z1) / 2));
  aprons.add(box(far, 0.2, length, apron, X1 + far / 2, -0.1, (Z0 + Z1) / 2));
  shadow(aprons, false, true);

  function depths(t) {
    return digs.map((d) => {
      if (!d.from && d.from !== 0) return d.depth;
      return lerp(d.start, d.depth, easeInOut(prog({ from: d.from, to: d.to }, t)));
    });
  }

  function rebuild(ds) {
    for (const c of group.children.slice()) { group.remove(c); c.geometry && c.geometry.dispose(); }
    const ys = new Set([0, -D]);
    for (const [a, b] of bounds) { ys.add(a); ys.add(b); }
    ds.forEach((d) => { if (d > 0.001 && d < D) ys.add(-d); });
    const Y = [...ys].sort((a, b) => b - a);
    for (let k = 0; k < Y.length - 1; k++) {
      const ya = Y[k], yb = Y[k + 1];
      if (ya - yb < 1e-4) continue;
      const color = colorAt((ya + yb) / 2);
      const rects = digs.filter((d, i) => ds[i] >= -yb - 1e-4 && ds[i] > 0.001);
      const xs = [...new Set([X0, X1, ...rects.flatMap((r) => [r.x0, r.x1])])].sort((a, b) => a - b);
      const zs = [...new Set([Z0, Z1, ...rects.flatMap((r) => [r.z0, r.z1])])].sort((a, b) => a - b);
      for (let zi = 0; zi < zs.length - 1; zi++) {
        const za = zs[zi], zb = zs[zi + 1];
        if (zb - za < 1e-4) continue;
        let runStart = null;
        for (let xi = 0; xi <= xs.length - 1; xi++) {
          const xa = xs[xi], xb = xs[xi + 1];
          const inside = xi < xs.length - 1 && rects.some((r) => xa >= r.x0 - 1e-6 && xb <= r.x1 + 1e-6 && za >= r.z0 - 1e-6 && zb <= r.z1 + 1e-6);
          const solid = xi < xs.length - 1 && !inside && xb - xa > 1e-4;
          if (solid && runStart === null) runStart = xa;
          if ((!solid || xi === xs.length - 1) && runStart !== null) {
            const end = solid ? xb : xa;
            const m = box(end - runStart, ya - yb, zb - za, mat(color), (runStart + end) / 2, (ya + yb) / 2, (za + zb) / 2);
            m.castShadow = true; m.receiveShadow = true;
            group.add(m);
            runStart = null;
          }
        }
      }
    }
  }

  return {
    group, aprons, digs, bounds: { X0, X1, Z0, Z1, D },
    dugAt(x, z, t) {
      const ds = depths(t);
      return digs.some((d, i) => ds[i] > 0.05 && x >= d.x0 && x <= d.x1 && z >= d.z0 && z <= d.z1);
    },
    update(t) {
      const ds = depths(t);
      const sig = ds.map((v) => v.toFixed(3)).join(",");
      if (sig !== last) { rebuild(ds); last = sig; }
    },
  };
}

// ------------------------------------------------------------------ object kit
const KIT = {};

KIT.box = (o) => {
  const w = num(o.w, 2), h = num(o.h, 2), d = num(o.d, 2);
  return box(w, h, d, surface(o, o.color || "#d8cfc0", w, h), 0, h / 2, 0);
};

KIT.slab = KIT.box;

KIT.cylinder = (o) => {
  const r = num(o.r, 1), h = num(o.h, 2);
  const m = new THREE.Mesh(new THREE.CylinderGeometry(num(o.r_top, r), r, h, num(o.segments, 12)), mat(o.color || "#d8cfc0"));
  m.position.y = h / 2;
  return m;
};

KIT.cone = (o) => {
  const r = num(o.r, 1), h = num(o.h, 2);
  const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, num(o.segments, 4)), mat(o.color || "#c9a77a"));
  m.position.y = h / 2;
  if (num(o.segments, 4) === 4) m.rotation.y = Math.PI / 4;
  return m;
};

KIT.pyramid = (o) => KIT.cone({ ...o, segments: 4 });

KIT.dome = (o) => {
  const r = num(o.r, 1.5);
  const m = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat(o.color || "#efe6d6"));
  return m;
};

KIT.sphere = (o) => {
  const r = num(o.r, 1);
  const m = new THREE.Mesh(new THREE.IcosahedronGeometry(r, 1), mat(o.color || "#d8cfc0"));
  m.position.y = r;
  return m;
};

KIT.mound = (o) => {
  const r = num(o.r, 2), h = num(o.h, 1.2);
  const m = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), mat(o.color || "#a8774c"));
  m.scale.set(r, h, r * num(o.stretch, 1));
  m.position.y = h * 0.35;
  return m;
};

KIT.wall = (o) => {
  // a wall built from courses of stone, from [x,z] to [x,z]
  // from/to are [x, z] (or [x, y, z], y ignored: the wall stands on the holder's pos)
  const xz = (p, d) => (Array.isArray(p) ? (p.length === 2 ? [num(p[0], d[0]), num(p[1], d[1])] : [num(p[0], d[0]), num(p[2], d[1])]) : d);
  const [ax, az] = xz(o.from, [0, 0]), [bx, bz] = xz(o.to, [4, 0]);
  const len = Math.hypot(bx - ax, bz - az) || 1, h = num(o.h, 3), th = num(o.thickness, 0.6);
  const courses = Math.max(1, Math.round(num(o.courses, Math.ceil(h / 0.7))));
  const g = new THREE.Group();
  const parts = [];
  const ch = h / courses;
  const m = o.texture === "plain" ? mat(o.color || "#e2d6c2") : stoneMat(o.color || "#e2d6c2", len / 2.2, ch / 1.1 * 0.9);
  for (let k = 0; k < courses; k++) {
    const c = box(len, ch * 0.98, th, m, 0, ch * k + ch / 2, 0);
    g.add(c); parts.push(c);
  }
  if (o.crenels) {   // merlons along the top, laid last
    const cg = new THREE.Group(), n = Math.max(2, Math.floor(len / 0.85)), mm = mat(o.color || "#e2d6c2");
    for (let k = 0; k < n; k++) cg.add(box(0.44, 0.42, th * 0.9, mm, -len / 2 + ((k + 0.5) * len) / n, h + 0.21, 0));
    const crown = merged(cg);
    g.add(crown); parts.push(crown);
  }
  g.position.set((ax + bx) / 2, 0, (az + bz) / 2);
  g.rotation.y = -Math.atan2(bz - az, bx - ax);
  const outer = new THREE.Group(); outer.add(g);
  outer.userData.stagger = staggerParts(parts, "rise");
  return outer;
};

KIT.stairs = (o) => {
  // solid flight of steps from `from` (top) to `to` (bottom), `width` wide
  const a = vec(o.from, [0, 0, 0]), b = vec(o.to, [0, -3, 6]);
  const n = Math.max(2, Math.round(num(o.steps, 12)));
  const width = num(o.width, 3);
  const hx = b[0] - a[0], hz = b[2] - a[2];
  const run = Math.hypot(hx, hz) / n, rise = (a[1] - b[1]) / n;
  const g = new THREE.Group();
  const parts = [];
  const m = stoneMat(o.color || "#e6dccb", width / 2.2, 0.4);
  for (let k = 0; k < n; k++) {
    const top = a[1] - k * rise;
    const hgt = Math.max(rise, top - b[1] + (o.solid === false ? 0 : 0));
    const s = box(width, hgt, run * 1.02, m, 0, top - hgt / 2, run * (k + 0.5));
    g.add(s); parts.push(s);
  }
  g.position.set(a[0], 0, a[2]);
  g.rotation.y = Math.atan2(hx, hz);
  const outer = new THREE.Group(); outer.add(g);
  outer.userData.stagger = staggerParts(parts, "drop");
  outer.userData.abs = true;
  return outer;
};

KIT.pillar = (o) => {
  const h = num(o.h, 3), w = num(o.w, 0.4), c = o.color || "#e9dfcd";
  const g = new THREE.Group();
  g.add(box(w * 1.5, 0.2, w * 1.5, mat(c), 0, 0.1, 0));
  g.add(box(w, h - 0.4, w, mat(c), 0, h / 2, 0));
  g.add(box(w * 1.6, 0.2, w * 1.6, mat(c), 0, h - 0.1, 0));
  return g;
};

KIT.pavilion = (o) => {
  // a pillared hall (mandapa): grid of pillars and a roof slab; stagger raises pillars then drops the roof
  const w = num(o.w, 6), d = num(o.d, 3), h = num(o.h, 3);
  const cols = Math.max(2, num(o.cols, 4)), rows = Math.max(1, num(o.rows, 2));
  const c = o.color || "#e9dfcd";
  const g = new THREE.Group();
  const parts = [];
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    const p = KIT.pillar({ h, w: num(o.pillar_w, 0.35), color: c });
    p.position.set(-w / 2 + (w * i) / (cols - 1), 0, rows === 1 ? 0 : -d / 2 + (d * j) / (rows - 1));
    g.add(p); parts.push(p);
  }
  if (o.roof !== false) {
    const roof = box(w + 0.8, 0.35, d + 0.8, stoneMat(c, (w + 0.8) / 2.2, 0.3), 0, h + 0.17, 0);
    g.add(roof); parts.push(roof);
  }
  g.userData.stagger = staggerParts(parts, "rise");
  return g;
};

KIT.spire = (o) => {
  // stacked, tapering tiers like a temple shikhara, topped with an amalaka and a kalash
  const w = num(o.w, 3), h = num(o.h, 6), tiers = Math.max(2, num(o.tiers, 6)), c = o.color || "#d9c3a0";
  const g = new THREE.Group(); const parts = [];
  for (let k = 0; k < tiers; k++) {
    const f = 1 - (k / tiers) * 0.7, th = h / tiers;
    const s = box(w * f, th * 0.92, w * f, stoneMat(c, w * f / 2.2, 0.4), 0, th * k + th / 2, 0);
    g.add(s); parts.push(s);
  }
  const am = new THREE.Mesh(new THREE.CylinderGeometry(w * 0.22, w * 0.22, 0.25, 12), mat(c));
  am.position.y = h + 0.12; g.add(am); parts.push(am);
  const ka = new THREE.Mesh(new THREE.ConeGeometry(0.14, 0.6, 8), mat(o.top || "#d9a441"));
  ka.position.y = h + 0.55; g.add(ka); parts.push(ka);
  g.userData.stagger = staggerParts(parts, "rise");
  return g;
};

KIT.arch = (o) => {
  const w = num(o.w, 3), h = num(o.h, 3), t = num(o.thickness, 0.5), c = o.color || "#e2d6c2";
  const g = new THREE.Group();
  g.add(box(t, h, t, mat(c), -w / 2, h / 2, 0));
  g.add(box(t, h, t, mat(c), w / 2, h / 2, 0));
  const arc = new THREE.Mesh(new THREE.TorusGeometry(w / 2, t / 2, 6, 16, Math.PI), mat(c));
  arc.position.y = h;
  g.add(arc);
  return g;
};

KIT.water = (o) => {
  const x0 = num(o.x0, -2), x1 = num(o.x1, 2), z0 = num(o.z0, -2), z1 = num(o.z1, 2);
  const yb = num(o.y_bottom, -6), yf = num(o.level_from, yb), yt = num(o.level, num(o.level_to, yb + 1));
  const m = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshLambertMaterial({ color: o.color || "#4f8fc9", transparent: true, opacity: num(o.opacity, 0.88) }));
  m.receiveShadow = true;
  const g = new THREE.Group(); g.add(m);
  // a few sparkles on the surface
  const sp = new THREE.Group(); const r = rng(5);
  for (let k = 0; k < 18; k++) {
    const s = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 0.12), new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0.8 }));
    s.rotation.x = -Math.PI / 2;
    s.position.set(lerp(x0, x1, r()), 0.005, lerp(z0, z1, r()));
    s.userData.ph = r() * 6.28;
    sp.add(s);
  }
  g.add(sp);
  g.userData.abs = true;
  g.userData.tick = (t) => {
    const p = easeInOut(prog({ from: o.from, to: o.to }, t));
    const top = lerp(yf, yt, o.from === undefined ? 1 : p);
    const hh = Math.max(0.01, top - yb);
    m.scale.set(x1 - x0, hh, z1 - z0);
    m.position.set((x0 + x1) / 2, yb + hh / 2, (z0 + z1) / 2);
    sp.position.y = top;
    sp.children.forEach((s) => { s.material.opacity = 0.25 + 0.6 * Math.max(0, Math.sin(t * 3 + s.userData.ph)); });
    g.visible = top > yb + 0.02;
  };
  return g;
};

KIT.tree = (o, r = rng(num(o.seed, 3))) => {
  const s = num(o.scale, 1);
  const g = new THREE.Group();
  const trunkH = 2.2 * s * (0.85 + r() * 0.3);
  const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.13 * s, 0.24 * s, trunkH, 6), mat(o.trunk || "#6b4428"));
  trunk.position.y = trunkH / 2; g.add(trunk);
  const leaf = o.color || "#4f8a3a";
  const blobs = 3 + Math.floor(r() * 3);
  for (let k = 0; k < blobs; k++) {
    const b = new THREE.Mesh(new THREE.IcosahedronGeometry((0.75 + r() * 0.35) * s, 1), mat(k % 2 ? leaf : shade(leaf, 0.92)));
    b.position.set((r() - 0.5) * 1.4 * s, trunkH + (0.1 + r() * 0.5) * s, (r() - 0.5) * 1.0 * s);
    b.scale.y = 0.75;
    g.add(b);
  }
  g.rotation.y = r() * 6.28;
  return g;
};

function shade(hex, f) {
  const c = new THREE.Color(hex); c.multiplyScalar(f); return "#" + c.getHexString();
}

KIT.house = (o) => {
  const w = num(o.w, 2.4), d = num(o.d, 2.4), h = num(o.h, 1.8);
  const g = new THREE.Group();
  g.add(box(w, h, d, mat(o.color || "#efe6d6"), 0, h / 2, 0));
  const roof = new THREE.Mesh(new THREE.ConeGeometry(Math.max(w, d) * 0.78, h * 0.6, 4), mat(o.roof || "#c4583a"));
  roof.position.y = h + h * 0.3; roof.rotation.y = Math.PI / 4; g.add(roof);
  g.add(box(0.5, 0.9, 0.05, mat("#5a3b2a"), 0, 0.45, d / 2 + 0.01));
  g.add(box(0.45, 0.45, 0.05, mat("#3b2a20"), w * 0.28, h * 0.6, d / 2 + 0.01));
  return g;
};

KIT.ladder = (o) => {
  const h = num(o.h, 4), w = num(o.w, 0.6), c = o.color || "#7a5232";
  const g = new THREE.Group();
  g.add(box(0.08, h, 0.08, mat(c), -w / 2, h / 2, 0));
  g.add(box(0.08, h, 0.08, mat(c), w / 2, h / 2, 0));
  for (let y = 0.3; y < h; y += 0.4) g.add(box(w, 0.06, 0.06, mat(c), 0, y, 0));
  g.rotation.x = -num(o.lean, 0.12);
  return g;
};

KIT.well = (o) => {
  // a wooden well frame with a pulley, a rope that lowers, and a bucket
  const w = num(o.w, 3.2), h = num(o.h, 3), c = o.color || "#7a5232";
  const g = new THREE.Group();
  g.add(box(0.22, h, 0.22, mat(c), -w / 2, h / 2, 0));
  g.add(box(0.22, h, 0.22, mat(c), w / 2, h / 2, 0));
  g.add(box(w + 0.6, 0.2, 0.24, mat(c), 0, h, 0));
  const wheel = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.06, 6, 12), mat("#5d3d26"));
  wheel.position.set(0, h - 0.25, 0); g.add(wheel);
  const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1, 5), mat("#d8c9a8"));
  const bucket = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.24, 0.45, 10), mat("#8a5a36"));
  g.add(rope); g.add(bucket);
  const r0 = num(o.rope_from, 1), r1 = num(o.rope_to, r0);
  g.userData.tick = (t) => {
    const p = easeInOut(prog({ from: o.rope_start, to: o.rope_end }, t));
    const L = lerp(r0, r1, o.rope_start === undefined ? 0 : p) + Math.sin(t * 1.3) * 0.03;
    rope.scale.y = L; rope.position.set(0, h - 0.3 - L / 2, 0);
    bucket.position.set(0, h - 0.3 - L - 0.2, 0);
  };
  return g;
};

KIT.person = (o) => {
  const s = num(o.scale, 1);
  const cloth = o.cloth || "#f3efe6", skin = o.skin || "#8a5a3a", head = o.turban === false ? null : (o.turban_color || "#f3efe6");
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.17 * s, 0.27 * s, 0.85 * s, 8), mat(cloth));
  body.position.y = 0.42 * s; g.add(body);
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.16 * s, 0.17 * s, 0.35 * s, 8), mat(o.top || skin));
  torso.position.y = 0.98 * s; g.add(torso);
  const hd = new THREE.Mesh(new THREE.SphereGeometry(0.15 * s, 10, 8), mat(skin));
  hd.position.y = 1.3 * s; g.add(hd);
  if (head) {
    const tb = new THREE.Mesh(new THREE.SphereGeometry(0.165 * s, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), mat(head));
    tb.position.y = 1.33 * s; g.add(tb);
  }
  const armGeo = new THREE.CylinderGeometry(0.045 * s, 0.045 * s, 0.5 * s, 5);
  armGeo.translate(0, -0.25 * s, 0);
  const la = new THREE.Mesh(armGeo, mat(skin)), ra = new THREE.Mesh(armGeo, mat(skin));
  la.position.set(-0.2 * s, 1.12 * s, 0); ra.position.set(0.2 * s, 1.12 * s, 0);
  g.add(la); g.add(ra);
  let tool = null;
  if (o.action === "dig" || o.tool === "pick") {
    tool = new THREE.Group();
    tool.add(box(0.04 * s, 0.7 * s, 0.04 * s, mat("#6b4428"), 0, -0.35 * s, 0));
    tool.add(box(0.35 * s, 0.06 * s, 0.06 * s, mat("#7b7b7b"), 0, -0.68 * s, 0));
    ra.add(tool); tool.position.y = -0.45 * s;
  }
  if (o.action === "carry") {
    const basket = new THREE.Mesh(new THREE.CylinderGeometry(0.22 * s, 0.16 * s, 0.18 * s, 10), mat("#9b6a3a"));
    basket.position.y = 1.55 * s; g.add(basket);
    la.rotation.z = Math.PI * 0.85; ra.rotation.z = -Math.PI * 0.85;
  }
  const path = (o.path || []).map((p) => vec(p));
  const ph = num(o.phase, 0);
  g.userData.tick = (t) => {
    const tt = t + ph;
    if (o.action === "dig") {
      const sw = Math.sin(tt * 6.5);
      ra.rotation.x = -1.2 + sw * 1.0; la.rotation.x = -1.0 + sw * 0.9;
      g.children[0].rotation.x = 0; g.position.y = (g.userData.y0 || 0) + Math.max(0, -sw) * 0.04 * s;
    } else if (o.action === "walk" || o.action === "carry") {
      const sw = Math.sin(tt * 7);
      if (o.action === "walk") { la.rotation.x = sw * 0.6; ra.rotation.x = -sw * 0.6; }
      g.position.y = (g.userData.y0 || 0) + Math.abs(sw) * 0.05 * s;
    } else if (o.action === "climb") {
      const sw = Math.sin(tt * 5);
      la.rotation.x = -2.6 + sw * 0.3; ra.rotation.x = -2.6 - sw * 0.3;
    } else if (o.action === "wave") {
      ra.rotation.z = -2.4 + Math.sin(tt * 6) * 0.35;
    } else if (o.action === "pull") {
      const sw = Math.sin(tt * 3);
      la.rotation.x = -2.2 + sw * 0.5; ra.rotation.x = -2.2 + sw * 0.5;
    }
    if (path.length >= 2) {
      const p = o.from !== undefined ? easeInOut(prog({ from: o.from, to: o.to }, t)) : 0;
      const segs = path.length - 1, f = p * segs, i = Math.min(segs - 1, Math.floor(f)), u = f - i;
      const a = path[i], b = path[i + 1];
      const holder = g.parent;
      if (holder) {
        holder.userData.base.set(lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u));
        holder.position.copy(holder.userData.base);
      }
      if (p > 0 && p < 1) g.rotation.y = Math.atan2(b[0] - a[0], b[2] - a[2]);
    }
  };
  return g;
};

// scatter helpers expand into many small objects
function scatter(o, maker, terrain) {
  const r = rng(num(o.seed, 7));
  const area = o.area || [-18, -30, 18, -2];
  const g = new THREE.Group();
  const items = [];
  for (let k = 0; k < num(o.count, 10); k++) {
    let x, z, tries = 0;
    do {
      x = lerp(area[0], area[2], r()); z = lerp(area[1], area[3], r()); tries++;
    } while (tries < 20 && terrain && (o.avoid || []).some((a) => x >= a[0] && x <= a[2] && z >= a[1] && z <= a[3]));
    const m = maker(r, x, z);
    m.position.set(x, num(o.y, 0), z);
    g.add(m); items.push(m);
  }
  g.userData.abs = true;
  // Software WebGL pays per draw call, so everything that can never be dug away is merged into one mesh per
  // material. Items standing where a dig will happen stay separate so they can disappear with the ground.
  const nearDig = (m) => terrain && terrain.digs.some((d) => m.position.x >= d.x0 - 0.6 && m.position.x <= d.x1 + 0.6 &&
                                                            m.position.z >= d.z0 - 0.6 && m.position.z <= d.z1 + 0.6);
  const keep = items.filter(nearDig), still = items.filter((m) => !nearDig(m));
  g.updateMatrixWorld(true);
  const byMat = new Map();
  for (const m of still) {
    m.traverse((c) => {
      if (!c.isMesh) return;
      let geo = c.geometry.index ? c.geometry.toNonIndexed() : c.geometry.clone();
      geo.applyMatrix4(c.matrixWorld);
      for (const k of Object.keys(geo.attributes)) if (!["position", "normal", "uv"].includes(k)) geo.deleteAttribute(k);
      if (!byMat.has(c.material)) byMat.set(c.material, []);
      byMat.get(c.material).push(geo);
    });
    g.remove(m);
  }
  for (const [m, geos] of byMat) {
    const merged = mergeGeometries(geos, false);
    if (merged) g.add(new THREE.Mesh(merged, m));
  }
  if (terrain && keep.length) g.userData.tick = (t) => { keep.forEach((m) => { m.visible = !terrain.dugAt(m.position.x, m.position.z, t); }); };
  return g;
}

KIT.trees = (o, terrain) => scatter(o, (r) => KIT.tree({ ...o, seed: Math.floor(r() * 1e6), scale: num(o.scale, 1) * (0.8 + r() * 0.45) }, r), terrain);
KIT.grass = (o, terrain) => scatter({ count: 120, ...o }, (r) => {
  const g = new THREE.Group();
  const c = o.color || "#9aa65a";
  for (let k = 0; k < 4; k++) {
    const b = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.35 + r() * 0.25, 3), mat(k % 2 ? c : shade(c, 0.85)));
    b.position.set((r() - 0.5) * 0.25, 0.18, (r() - 0.5) * 0.25); b.rotation.z = (r() - 0.5) * 0.5;
    g.add(b);
  }
  return g;
}, terrain);
KIT.rocks = (o, terrain) => scatter({ count: 40, ...o }, (r) => {
  const m = new THREE.Mesh(new THREE.DodecahedronGeometry(0.12 + r() * 0.15, 0), mat(o.color || "#8f7a64"));
  m.scale.y = 0.6; m.rotation.set(r(), r(), r());
  return m;
}, terrain);
KIT.people = (o) => {
  // a crowd standing on y over an area; placed relative to the area centre so build ops grow it in place
  const r = rng(num(o.seed, 9));
  const g = new THREE.Group();
  const area = o.area || [-3, -3, 3, 3];
  const cx = (num(area[0], -3) + num(area[2], 3)) / 2, cz = (num(area[1], -3) + num(area[3], 3)) / 2;
  g.userData.pos = [cx, num(o.y, 0), cz];
  const cloths = o.cloths || ["#f3efe6", "#e7c36b", "#d9774b", "#f3efe6", "#c9d6e3"];
  for (let k = 0; k < num(o.count, 6); k++) {
    const p = KIT.person({ ...o, cloth: cloths[k % cloths.length], phase: r() * 3, path: undefined });
    const h = new THREE.Group(); h.add(p);
    h.position.set(lerp(area[0], area[2], r()) - cx, 0, lerp(area[1], area[3], r()) - cz);
    h.rotation.y = r() * 6.28;
    g.add(h);
  }
  g.userData.ticks = g.children.map((h) => h.children[0].userData.tick);
  g.userData.tick = (t) => g.userData.ticks.forEach((f) => f && f(t));
  return g;
};

// ------------------------------------------------------------------ landforms and monuments
// Fallback outline when Python did not supply one (it normally does, so walls and paths can follow it).
function genOutline(o) {
  const r = rng(num(o.seed, 5)), n = Math.max(5, Math.round(num(o.sides, 11)));
  const rx = num(o.w, 2 * num(o.r, 9)) / 2, rz = num(o.d, 2 * num(o.r, 9)) / 2, jag = num(o.jag, 0.16);
  const p1 = r() * 6.28, p2 = r() * 6.28, pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + (r() - 0.5) * 0.5 * (Math.PI * 2 / n);
    const f = 1 + jag * (0.35 * Math.sin(2 * a + p1) + 0.25 * Math.sin(3 * a + p2) + (r() - 0.5) * 0.6);
    pts.push([Math.sin(a) * rx * f, Math.cos(a) * rz * f]);
  }
  return pts;
}

// a road on the cliff: deck, retaining skirt and a low parapet on the drop side; `bleed` pushes the uphill edge into the rock
function roadRibbon(soup, pts, w, bleed, cols) {
  const n = pts.length;
  if (n < 2) return;
  const tan = (i) => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)];
    const dx = b[0] - a[0], dz = b[2] - a[2], L = Math.hypot(dx, dz) || 1;
    return [dx / L, dz / L];
  };
  const mi = Math.floor((n - 1) / 2), tm = tan(mi);
  const sign = (tm[1] * -pts[mi][0] + -tm[0] * -pts[mi][2]) >= 0 ? 1 : -1;   // which perpendicular points at the hill centre
  const E = pts.map((p, i) => {
    const t = tan(i), inx = sign * t[1], inz = -sign * t[0];
    const dy = Math.min(p[1] + 0.02, 0.75);
    const ib = w / 2 + (bleed ? num(bleed, 0) : 0);
    return { p, inx, inz, dy,
      i: [p[0] + inx * ib, p[1], p[2] + inz * ib], o: [p[0] - inx * w / 2, p[1], p[2] - inz * w / 2] };
  });
  const down = (v, d) => [v[0], v[1] - d, v[2]], up = (v, d) => [v[0], v[1] + d, v[2]];
  const inset = (v, e, d) => [v[0] + e.inx * d, v[1], v[2] + e.inz * d];
  for (let k = 0; k < n - 1; k++) {
    const a = E[k], b = E[k + 1];
    const outN = [-a.inx, 0, -a.inz], inN = [a.inx, 0, a.inz];
    soup.quad(a.i, a.o, b.o, b.i, cols.road, [0, 1, 0]);
    soup.quad(a.o, b.o, down(b.o, b.dy), down(a.o, a.dy), cols.skirt, outN);
    soup.quad(a.i, b.i, down(b.i, b.dy), down(a.i, a.dy), cols.skirt, inN);
    if (bleed) {   // parapet on the drop side
      const ph = 0.3, pa = inset(a.o, a, 0.16), pb = inset(b.o, b, 0.16);
      soup.quad(a.o, b.o, up(b.o, ph), up(a.o, ph), cols.parapet, outN);
      soup.quad(up(a.o, ph), up(b.o, ph), up(pb, ph), up(pa, ph), cols.parapet, [0, 1, 0]);
      soup.quad(pa, pb, up(pb, ph), up(pa, ph), cols.parapet, inN);
    }
  }
}

function roadPad(soup, p, rad, cols) {
  const dy = Math.min(p[1] + 0.02, 0.75), ring = [];
  for (let k = 0; k < 8; k++) { const a = (k / 8) * Math.PI * 2 + Math.PI / 8; ring.push([p[0] + Math.sin(a) * rad, p[1], p[2] + Math.cos(a) * rad]); }
  for (let k = 0; k < 8; k++) {
    const a = ring[k], b = ring[(k + 1) % 8];
    soup.tri(p, a, b, cols.road, [0, 1, 0]);
    const mx = (a[0] + b[0]) / 2 - p[0], mz = (a[2] + b[2]) / 2 - p[2];
    soup.quad(a, b, [b[0], b[1] - dy, b[2]], [a[0], a[1] - dy, a[2]], cols.skirt, [mx, 0, mz]);
  }
}

// hill / cliff: a faceted rock plateau. A talus apron at the foot, near-vertical jagged faces in rock strata with
// gullies, buttresses that end in flat ledges at different heights, scree, a flat top at height h for buildings, and
// an optional road winding up (computed in Python). The rim is exactly the outline so walls can sit on it.
const HILL_BULGE = 0.07;    // largest outward bulge of a buttress (fraction of radius); none on the road side
KIT.hill = (o) => {
  const h = num(o.h, 8), batter = num(o.batter, 0.14), talus = num(o.talus, 0.12), r = rng(num(o.seed, 5) * 7 + 1);
  const outline = Array.isArray(o.outline) && o.outline.length >= 3 ? o.outline.map((p) => [num(p[0], 0), num(p[1], 0)]) : genOutline(o);
  const rockHex = Array.isArray(o.colors) && o.colors.length ? o.colors : STYLE.rock;
  const rock = rockHex.map((c) => new THREE.Color(c));
  const top = new THREE.Color(o.top || STYLE.rockTop);
  const ledge = top.clone().lerp(rock[0], 0.35);
  const scree = new THREE.Color(STYLE.ground).lerp(rock[0], 0.55);
  const jag = num(o.jag, 0.06), th = h * 0.15;
  const sAt = (y) => 1 + batter * Math.pow(Math.max(0, 1 - y / h), 1.3);
  // columns: facets about 1.4 m wide along the outline, some cut back as gullies
  const cols = [];
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length];
    const m = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / num(o.facet, 1.4)));
    for (let j = 0; j < m; j++) {
      const gully = r() < 0.16;
      cols.push({ x: lerp(a[0], b[0], j / m), z: lerp(a[1], b[1], j / m), d: (j === 0 ? 0.4 : 1) * jag * (gully ? 1.9 : 0.2 + 0.8 * r()), gully });
    }
  });
  const C = cols.length;
  // ring heights from the top of the talus to the rim
  const K = Math.max(3, Math.round((h - th) / num(o.band, 1.15)));
  const ys = [];
  for (let k = 0; k <= K; k++) ys.push(th + ((h - th) * k) / K + (k > 0 && k < K ? (r() - 0.5) * ((h - th) / K) * 0.45 : 0));
  // buttresses: an arc of columns stands proud from the foot up to a ledge at ring kTop
  const events = [];
  const nE = 3 + Math.round(K * 0.9);
  for (let e = 0; e < nE; e++) {
    events.push({ k: 1 + Math.floor(r() * (K - 1)), j0: Math.floor(r() * C), n: Math.max(2, Math.round(C * (0.12 + 0.3 * r()))), a: 0.022 + 0.028 * r() });
  }
  // the road side stays free of buttresses so the road (computed in Python against the outline) hugs the face
  const road = o.path && typeof o.path === "object" ? o.path : null;
  const roadAng = [];
  if (road) for (const rb of road.ribbons || []) for (const p of rb.pts || []) roadAng.push(Math.atan2(num(p[0], 0), num(p[2], 0)));
  const nearRoad = cols.map((c) => { const a = Math.atan2(c.x, c.z); return roadAng.some((b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))) < 0.22); });
  const bulge = (j, k, withTopOf) => {   // outward bulge of column j at ring k (events ending at k count only if withTopOf)
    if (nearRoad[j]) return 0;
    let s = 0;
    for (const e of events) {
      const dj = (j - e.j0 + C) % C;
      if (dj >= e.n) continue;
      if (k < e.k || (k === e.k && withTopOf)) s += e.a * (dj === 0 || dj === e.n - 1 ? 0.6 : 1);
    }
    return Math.min(HILL_BULGE, s);
  };
  const wander = cols.map(() => 0);
  const dipA = r() * Math.PI * 2, dip = num(o.dip, 0.09) * (h - th) / K, R0 = outline.reduce((s0, p) => s0 + Math.hypot(p[0], p[1]), 0) / outline.length;
  const ringAt = (k, withTop) => cols.map((c, j) => {
    const rim = k === K;
    const f = sAt(ys[k]) * (rim ? 1 : 1 - c.d - wander[j] + bulge(j, k, withTop));
    const y = rim || k === 0 ? ys[k] : ys[k] + dip * K * 0.5 * ((c.x * Math.cos(dipA) + c.z * Math.sin(dipA)) / R0);
    return [c.x * f, Math.min(h - 0.15, Math.max(th * 0.6, y)), c.z * f];
  });
  const rings = [];
  for (let k = 0; k <= K; k++) {
    if (k > 0 && k < K) cols.forEach((c, j) => { wander[j] = clamp(wander[j] + (r() - 0.5) * 0.03, 0, 0.05); });
    const hasLedge = k < K && events.some((e) => e.k === k);
    rings.push({ y: ys[k], k, v: ringAt(k, true) });
    if (hasLedge) rings.push({ y: ys[k], k, v: ringAt(k, false), ledge: true });
  }
  const soup = new Soup();
  // talus: from a wider footprint on the ground up to the foot of the cliff
  const foot = rings[0].v.map((p, j) => { const c = cols[j], f = sAt(0) + talus * (0.8 + 0.4 * r()); return [c.x * f, 0, c.z * f]; });
  for (let j = 0; j < C; j++) {
    const j2 = (j + 1) % C, a = foot[j], b = foot[j2], c = rings[0].v[j2], d = rings[0].v[j];
    soup.quad(a, b, c, d, scree.clone().multiplyScalar(0.9 + r() * 0.16), [(a[0] + b[0]) / 2, 0.6, (a[2] + b[2]) / 2]);
  }
  const coff = Math.floor(r() * rock.length);
  for (let i = 0; i < rings.length - 1; i++) {
    const A = rings[i], B = rings[i + 1], flat = Math.abs(B.y - A.y) < 1e-4;
    const band = rock[(A.k + coff) % rock.length];
    for (let j = 0; j < C; j++) {
      const j2 = (j + 1) % C;
      const a = A.v[j], b = A.v[j2], c = B.v[j2], d = B.v[j];
      if (flat) {
        if (Math.hypot(a[0] - d[0], a[2] - d[2]) + Math.hypot(b[0] - c[0], b[2] - c[2]) < 0.02) continue;
        soup.quad(a, b, c, d, ledge.clone().multiplyScalar(0.92 + r() * 0.12), [0, 1, 0]);
      } else {
        const f = (cols[j].gully ? 0.8 : 0.9) + r() * 0.16;
        soup.quad(a, b, c, d, band.clone().multiplyScalar(f), [(a[0] + b[0]) / 2, 0, (a[2] + b[2]) / 2]);
      }
    }
  }
  const rim = rings[rings.length - 1].v, cen = [0, h, 0];
  for (let j = 0; j < C; j++) soup.tri(cen, rim[j], rim[(j + 1) % C], top.clone().multiplyScalar(0.98 + r() * 0.03), [0, 1, 0]);
  // the road, its landings, then scree that keeps clear of the road
  const rcols = { road: tint(o.road || "#bf9a70"), skirt: tint(o.road_wall || "#a97d55"), parapet: tint(o.road_wall || "#a97d55", 1.1) };
  const roadPts = [];
  const meanR = outline.reduce((s0, p) => s0 + Math.hypot(p[0], p[1]), 0) / outline.length;
  if (road) {
    const w = num(road.width, 1.6);
    for (const rb of road.ribbons || []) {
      const pts = (rb.pts || []).map((p) => vec(p));
      roadRibbon(soup, pts, w, rb.bleed === false ? 0 : num(road.bleed, meanR * jag * 1.2 + 0.3), rcols);
      pts.forEach((p) => roadPts.push(p));
    }
    for (const p of road.pads || []) roadPad(soup, vec(p), w * 0.85, rcols);
  }
  const nScree = Math.round(num(o.scree, C * 1.2));
  const dark = rock.map((c) => c.clone().multiplyScalar(0.85));
  for (let k = 0; k < nScree; k++) {
    const j = Math.floor(r() * C), c = foot[j], L = Math.hypot(c[0], c[2]) || 1;
    const rad = 0.16 + r() * r() * 0.7, out = r() * 1.1 - 0.2;
    const x = c[0] + (c[0] / L) * out, z = c[2] + (c[2] / L) * out;
    if (roadPts.some((p) => p[1] < 2.2 && Math.hypot(p[0] - x, p[2] - z) < num(road && road.width, 1.6) + rad + 0.4)) continue;
    const m4 = new THREE.Matrix4().compose(new THREE.Vector3(x, rad * 0.15, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(r() * 3, r() * 3, r() * 3)), new THREE.Vector3(1, 0.62, 1));
    const col = dark[Math.floor(r() * dark.length)];
    soup.geometry(new THREE.DodecahedronGeometry(rad, 0), m4, () => col.clone().multiplyScalar(0.9 + r() * 0.2));
  }
  return soup.mesh();
};
KIT.cliff = (o) => KIT.hill({ batter: 0.06, jag: 0.09, ...o });

// frustum: a square frustum (w at the base, w_top at the top; w_top 0 makes a pyramid) with per-face baked shading
// [front +z, right +x, back -z, left -x], so neighbouring faces never merge into one flat shape in strong light
KIT.frustum = (o) => {
  const w = num(o.w, 4), d = num(o.d, w), wt = num(o.w_top, w * 0.5), dt = num(o.d_top, d * (wt / (w || 1))), h = num(o.h, 2);
  const sh = Array.isArray(o.shade) ? o.shade.map((v) => num(v, 1)) : [0.74, 1.0, 0.64, 0.68];
  const c = tint(o.color || "#e6d6b8"), soup = new Soup();
  const B = [[-w / 2, 0, d / 2], [w / 2, 0, d / 2], [w / 2, 0, -d / 2], [-w / 2, 0, -d / 2]];
  const T = [[-wt / 2, h, dt / 2], [wt / 2, h, dt / 2], [wt / 2, h, -dt / 2], [-wt / 2, h, -dt / 2]];
  const outs = [[0, 0.3, 1], [1, 0.3, 0], [0, 0.3, -1], [-1, 0.3, 0]];
  for (let f = 0; f < 4; f++) {
    const a = B[f], b = B[(f + 1) % 4], cc = T[(f + 1) % 4], dd = T[f], col = c.clone().multiplyScalar(sh[f]);
    if (wt > 1e-4 || dt > 1e-4) soup.quad(a, b, cc, dd, col, outs[f]); else soup.tri(a, b, [0, h, 0], col, outs[f]);
  }
  if (wt > 1e-4 && o.cap !== false) soup.quad(T[0], T[1], T[2], T[3], c, [0, 1, 0]);
  return soup.mesh();
};

// ramp: a sloped embankment from `from` to `to` (points, relative to pos), `width` wide, solid down to `base`
KIT.ramp = (o) => {
  const a = vec(o.from, [0, 0, 0]), b = vec(o.to, [0, 3, 8]);
  const w = num(o.width, 3), base = num(o.base, Math.min(a[1], b[1])), hw = w / 2;
  const dx = b[0] - a[0], dz = b[2] - a[2], L = Math.hypot(dx, dz) || 1;
  const n = Math.max(2, Math.round(num(o.segments, L / 1.6)));
  const topC = tint(o.color || "#c4a075"), sideC = topC.clone().multiplyScalar(0.8);
  const stag = !!(o.build && (o.build.op === "stagger" || o.build.stagger));
  const g = new THREE.Group(), parts = [];
  let soup = new Soup();
  for (let k = 0; k < n; k++) {
    if (stag) soup = new Soup();
    const z0 = (L * k) / n, z1 = (L * (k + 1)) / n;
    const y0 = lerp(a[1], b[1], k / n) - base, y1 = lerp(a[1], b[1], (k + 1) / n) - base;
    const f = k % 2 ? 0.95 : 1, tc = topC.clone().multiplyScalar(f), sc = sideC.clone().multiplyScalar(f);
    soup.quad([-hw, y0, z0], [hw, y0, z0], [hw, y1, z1], [-hw, y1, z1], tc, [0, 1, 0]);
    soup.quad([hw, 0, z0], [hw, 0, z1], [hw, y1, z1], [hw, y0, z0], sc, [1, 0, 0]);
    soup.quad([-hw, 0, z0], [-hw, 0, z1], [-hw, y1, z1], [-hw, y0, z0], sc, [-1, 0, 0]);
    if (stag || k === 0) soup.quad([-hw, 0, z0], [hw, 0, z0], [hw, y0, z0], [-hw, y0, z0], sc, [0, 0, -1]);
    if (stag || k === n - 1) soup.quad([-hw, 0, z1], [hw, 0, z1], [hw, y1, z1], [-hw, y1, z1], sc, [0, 0, 1]);
    if (stag) { const m = soup.mesh(); m.position.y = base; g.add(m); parts.push(m); }
  }
  if (!stag) { const m = soup.mesh(); m.position.y = base; g.add(m); }
  g.position.set(a[0], 0, a[2]);
  g.rotation.y = Math.atan2(dx, dz);
  const outer = new THREE.Group(); outer.add(g);
  if (stag) outer.userData.stagger = staggerParts(parts, "rise");
  return outer;
};

// blocks: a grid of cut stone blocks (cols along x, rows along z, layers up); stagger drops them in one by one
KIT.blocks = (o) => {
  const sz = Array.isArray(o.size) ? vec(o.size, [1.2, 0.8, 0.9]) : [num(o.bw, 1.2), num(o.bh, 0.8), num(o.bd, 0.9)];
  let cols = Math.max(1, Math.round(num(o.cols, 4))), rows = Math.max(1, Math.round(num(o.rows, 2))), layers = Math.max(1, Math.round(num(o.layers, 1)));
  if (o.count !== undefined && o.cols === undefined) { cols = Math.max(1, Math.round(num(o.count, 4))); rows = 1; layers = 1; }
  const gap = num(o.gap, 0.14), c = o.color || "#d8c49c", r = rng(num(o.seed, 3));
  const shades = [mat(c), mat(shade(c, 0.92)), mat(shade(c, 1.05))];
  const g = new THREE.Group(), parts = [];
  for (let l = 0; l < layers; l++) for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const m = box(sz[0], sz[1], sz[2], shades[Math.floor(r() * 3)],
      (i - (cols - 1) / 2) * (sz[0] + gap), l * (sz[1] + 0.02) + sz[1] / 2, (j - (rows - 1) / 2) * (sz[2] + gap));
    g.add(m); parts.push(m);
  }
  if (!(o.build && (o.build.op === "stagger" || o.build.stagger))) return merged(g, false);
  g.userData.stagger = staggerParts(parts, "drop");
  return g;
};

// sledge: a wooden sledge carrying one block (give it a path to haul it)
KIT.sledge = (o) => {
  const w = num(o.w, 1.1), h = num(o.h, 0.8), d = num(o.d, 1.5), wood = o.wood || "#7a5232";
  const g = new THREE.Group();
  for (const sx of [-1, 1]) g.add(box(0.12, 0.14, d + 0.7, mat(wood), sx * w * 0.36, 0.07, 0.15));
  for (let k = 0; k < 3; k++) g.add(box(w * 0.95, 0.06, 0.14, mat(shade(wood, 1.1)), 0, 0.16, -d / 2 + (k * d) / 2));
  g.add(box(w, h, d, mat(o.color || "#d8c49c"), 0, 0.19 + h / 2, 0));
  return merged(g, false);
};

// boat: a Nile-style barge; `cargo` true or {w,h,d,color} puts a block on deck, `sail` adds a mast and sail
KIT.boat = (o) => {
  const L = num(o.length, 7), w = num(o.w, 2.2), hh = num(o.h, 0.7), wood = o.color || "#8a5a36";
  const s = new THREE.Shape();
  s.moveTo(-L / 2, hh * 1.35); s.lineTo(-L / 2 + L * 0.16, 0); s.lineTo(L / 2 - L * 0.16, 0);
  s.lineTo(L / 2, hh * 1.35); s.lineTo(L / 2 - 0.35, hh); s.lineTo(-L / 2 + 0.35, hh); s.lineTo(-L / 2, hh * 1.35);
  const hull = new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: false });
  hull.translate(0, 0, -w / 2); hull.rotateY(Math.PI / 2);
  const g = new THREE.Group();
  g.add(new THREE.Mesh(hull, mat(wood)));
  g.add(box(w * 0.9, 0.08, L * 0.7, mat(shade(wood, 1.18)), 0, hh - 0.02, 0));
  g.add(box(0.1, 0.1, 1.8, mat(shade(wood, 0.8)), w * 0.25, hh * 0.9, -L / 2 - 0.4));   // steering oar
  if (o.cargo) {
    const cg = typeof o.cargo === "object" ? o.cargo : {};
    const cw = num(cg.w, w * 0.62), ch = num(cg.h, 0.85), cd = num(cg.d, L * 0.34);
    g.add(box(cw, ch, cd, mat(cg.color || "#a3827a"), 0, hh + ch / 2, 0));
  }
  if (o.sail) {
    g.add(box(0.1, 3.2, 0.1, mat(shade(wood, 0.8)), 0, hh + 1.6, L * 0.18));
    g.add(box(w * 1.2, 1.9, 0.05, mat(o.sail_color || "#efe6d2"), 0, hh + 2.1, L * 0.18 + 0.08));
  }
  const inner = merged(g, false), ph = num(o.seed, 1);
  const outer = new THREE.Group(); outer.add(inner);
  outer.userData.tick = (t) => { inner.position.y = Math.sin(t * 1.4 + ph) * 0.05; inner.rotation.z = Math.sin(t * 1.1 + ph) * 0.025; };
  return outer;
};

// flag: a pole with a waving cloth
KIT.flag = (o) => {
  const ph = num(o.h, 3), fw = num(o.w, 1.3), fh = num(o.flag_h, fw * 0.62);
  const g = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, ph, 6), mat(o.pole || "#6b4a33"));
  pole.position.y = ph / 2; g.add(pole);
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.08, 6, 4), mat("#c9a24a"));
  knob.position.y = ph + 0.05; g.add(knob);
  const geo = new THREE.PlaneGeometry(fw, fh, 8, 2); geo.translate(fw / 2, 0, 0);
  const cloth = new THREE.Mesh(geo, mat(o.color || "#d9772b", { side: THREE.DoubleSide }));
  cloth.position.set(0.04, ph - fh / 2 - 0.05, 0); g.add(cloth);
  const P = geo.attributes.position, base0 = P.array.slice(), ph0 = num(o.seed, 0);
  g.userData.tick = (t) => {
    for (let i = 0; i < P.count; i++) {
      const x = base0[i * 3];
      P.array[i * 3 + 2] = Math.sin(x * 2.4 - t * 6 + ph0) * 0.14 * Math.pow(x / fw, 0.8);
    }
    P.needsUpdate = true;
  };
  return g;
};

// gate: a gatehouse with a dark arched passage between two towers, merlons on top; `drop` sinks it into the slope
KIT.gate = (o) => {
  const w = num(o.w, 4), h = num(o.h, 3.4), d = num(o.d, 2), c = o.color || "#c99a64", drop = num(o.drop, 0);
  const body = new THREE.Group();
  body.add(box(w, h + drop, d, stoneMat(c, w / 2.2, (h + drop) / 1.1), 0, (h - drop) / 2, 0));
  const tr = Math.min(d * 0.62, w * 0.24), th = h * 1.2, towers = o.towers !== false;
  for (const sx of towers ? [-1, 1] : []) {
    const t = new THREE.Mesh(new THREE.CylinderGeometry(tr * 0.9, tr, th + drop, 8), mat(shade(c, 0.95)));
    t.position.set(sx * (w / 2), (th - drop) / 2, 0); body.add(t);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(tr * 1.12, tr * 0.95, 0.28, 8), mat(shade(c, 0.86)));
    cap.position.set(sx * (w / 2), th + 0.14, 0); body.add(cap);
  }
  const dw = Math.min(w * 0.4, 1.8), dh = Math.min(h * 0.68, h - 0.5);
  const frame = archMesh(dw + 0.34, dh + 0.2, shade(c, 1.12));
  frame.position.set(0, 0, d / 2 + 0.01); body.add(frame);
  for (const sz of [1, -1]) {
    const dm = archMesh(dw, dh, "#3a2a20");
    dm.position.set(0, 0, sz * (d / 2 + 0.02)); if (sz < 0) dm.rotation.y = Math.PI; body.add(dm);
  }
  const crown = new THREE.Group(), nm = Math.max(3, Math.round(w / 0.7));
  for (let k = 0; k < nm; k++) crown.add(box(0.36, 0.42, d * 0.92, mat(c), -w / 2 + ((k + 0.5) * w) / nm, h + 0.21, 0));
  for (const sx of towers ? [-1, 1] : []) for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    crown.add(box(0.26, 0.36, 0.22, mat(c), sx * (w / 2) + Math.sin(a) * tr * 0.95, th + 0.46, Math.cos(a) * tr * 0.95));
  }
  const parts = [merged(body), merged(crown)];
  const g = new THREE.Group(); parts.forEach((p) => g.add(p));
  g.userData.stagger = staggerParts(parts, "rise");
  return g;
};

// bastion: a round tower in stone courses with a corbelled crown and merlons
KIT.bastion = (o) => {
  const r = num(o.r, 1.2), h = num(o.h, 4), c = o.color || "#c99a64", n = 3, sh = h / n, taper = num(o.taper, 0.16);
  const g = new THREE.Group(), parts = [];
  for (let k = 0; k < n; k++) {
    const ra = r * (1 + taper * (1 - k / n) - taper * 0.15), rb = r * (1 + taper * (1 - (k + 1) / n) - taper * 0.15);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rb, ra, sh * 0.995, 16), stoneMat(c, (2 * Math.PI * r) / 2.4, sh / 1.0));
    m.position.y = k * sh + sh / 2; g.add(m); parts.push(m);
  }
  const top = new THREE.Group(), rt = r * 0.93;
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(rt * 1.1, rt * 0.98, 0.32, 16), mat(shade(c, 0.88)));
  ring.position.y = h + 0.16; top.add(ring);
  const nm = Math.max(6, Math.round((2 * Math.PI * rt) / 0.8));
  for (let k = 0; k < nm; k++) {
    const a = (k / nm) * Math.PI * 2, mb = box(0.4, 0.46, 0.3, mat(c), Math.sin(a) * rt * 1.02, h + 0.32 + 0.23, Math.cos(a) * rt * 1.02);
    mb.rotation.y = a; top.add(mb);
  }
  const crown = merged(top); g.add(crown); parts.push(crown);
  g.userData.stagger = staggerParts(parts, "rise");
  return g;
};

// minaret: tall tapered shaft with 2-3 balconies, a lantern and a small dome; `tilt` leans it by that many degrees.
// The lean points away from the scene centre (0, 0) unless `tilt_dir` gives a world compass angle in degrees.
KIT.minaret = (o) => {
  const h = num(o.h, 10), r = num(o.r, 0.6), rt = num(o.r_top, r * 0.72), c = o.color || "#efe9de";
  const nb = Math.round(clamp(num(o.balconies, 3), 1, 3));
  const fr = nb === 1 ? [0.8] : nb === 2 ? [0.5, 0.86] : [0.36, 0.64, 0.88];
  const shaftH = h * 0.86, rAt = (y) => lerp(r, rt, y / shaftH);
  const parts = [];
  let y0 = 0;
  for (let k = 0; k <= nb; k++) {
    const y1 = k < nb ? fr[k] * shaftH : shaftH, sec = new THREE.Group();
    const s = new THREE.Mesh(new THREE.CylinderGeometry(rAt(y1), rAt(y0), y1 - y0, 12), mat(k % 2 ? shade(c, 0.96) : c));
    s.position.y = (y0 + y1) / 2; sec.add(s);
    if (k < nb) {
      const rb = rAt(y1) * 1.6;
      const cor = new THREE.Mesh(new THREE.CylinderGeometry(rb, rAt(y1), 0.38, 12), mat(shade(c, 0.9)));
      cor.position.y = y1 - 0.19; sec.add(cor);
      const slab = new THREE.Mesh(new THREE.CylinderGeometry(rb, rb, 0.12, 12), mat(shade(c, 0.94)));
      slab.position.y = y1 + 0.06; sec.add(slab);
      const rail = new THREE.Mesh(new THREE.CylinderGeometry(rb, rb, 0.3, 12, 1, true), mat(c, { side: THREE.DoubleSide }));
      rail.position.y = y1 + 0.27; sec.add(rail);
    }
    parts.push(merged(sec)); y0 = y1;
  }
  const top = new THREE.Group(), rl = rt * 1.05, lh = Math.max(0.6, h * 0.07);
  for (let k = 0; k < 6; k++) { const a = (k / 6) * Math.PI * 2; top.add(box(0.07, lh, 0.07, mat(c), Math.sin(a) * rl * 0.85, shaftH + lh / 2, Math.cos(a) * rl * 0.85)); }
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(rl * 1.25, rl * 1.25, 0.08, 10), mat(shade(c, 0.9)));
  cap.position.y = shaftH + lh + 0.04; top.add(cap);
  const dm = new THREE.Mesh(new THREE.SphereGeometry(rl * 1.05, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), mat(o.dome || c));
  dm.position.y = shaftH + lh + 0.08; top.add(dm);
  const fin = new THREE.Mesh(new THREE.ConeGeometry(0.05, 0.5, 6), mat("#c9a24a"));
  fin.position.y = shaftH + lh + 0.08 + rl * 1.05 + 0.2; top.add(fin);
  parts.push(merged(top));
  const lean = new THREE.Group(); parts.forEach((p) => lean.add(p));
  lean.rotation.x = (num(o.tilt, 0) * Math.PI) / 180;
  const yaw = new THREE.Group(); yaw.add(lean);
  // world direction of the lean (0 = +z, 90 = +x), turned into the holder's frame, which `rot` already spins
  const p = Array.isArray(o.pos) ? o.pos : [0, 0, 0];
  const outward = Math.hypot(num(p[0], 0), num(p[2], 0)) > 1e-6 ? (Math.atan2(num(p[0], 0), num(p[2], 0)) * 180) / Math.PI : 0;
  const dir = typeof o.tilt_dir === "number" ? o.tilt_dir : outward;
  yaw.rotation.y = ((dir - num(o.rot, 0)) * Math.PI) / 180;
  yaw.userData.stagger = staggerParts(parts, "rise");
  return yaw;
};

// tomb: plinth, chamfered cube with arched niches and a framed great arch on each face, onion dome on a drum,
// chhatris on the roof corners and optional minarets at the plinth corners (a generic Mughal mausoleum)
KIT.tomb = (o) => {
  const w = num(o.w, 8), h = num(o.h, w * 0.72), c = o.color || "#efe9de";
  const accent = shade(c, 0.86), deep = o.niche || shade(c, 0.55);
  const pH = o.plinth === false ? 0 : num(o.plinth_h, w * 0.16), P = num(o.plinth_w, w * 1.8);
  const parts = [];
  if (pH > 0) {
    const pl = new THREE.Group();
    pl.add(box(P, pH, P, stoneMat(shade(c, 0.95), P / 2.4, pH / 1.1), 0, pH / 2, 0));
    const na = Math.max(3, Math.round(P / 1.4));
    for (let f = 0; f < 4; f++) {
      const side = new THREE.Group();
      for (let k = 0; k < na; k++) { const a = archMesh(0.5, pH * 0.7, accent); a.position.set(-P / 2 + ((k + 0.5) * P) / na, pH * 0.12, P / 2 + 0.01); side.add(a); }
      side.rotation.y = (f * Math.PI) / 2; pl.add(side);
    }
    parts.push(merged(pl));
  }
  const body = new THREE.Group(), cf = w * 0.17;
  const sh = new THREE.Shape();
  const oct = [[-w / 2 + cf, -w / 2], [w / 2 - cf, -w / 2], [w / 2, -w / 2 + cf], [w / 2, w / 2 - cf], [w / 2 - cf, w / 2], [-w / 2 + cf, w / 2], [-w / 2, w / 2 - cf], [-w / 2, -w / 2 + cf]];
  sh.moveTo(oct[0][0], oct[0][1]); oct.slice(1).forEach((p) => sh.lineTo(p[0], p[1])); sh.lineTo(oct[0][0], oct[0][1]);
  const eg = new THREE.ExtrudeGeometry(sh, { depth: h, bevelEnabled: false }); eg.rotateX(-Math.PI / 2);
  const bm = new THREE.Mesh(eg, mat(c)); bm.position.y = pH; body.add(bm);
  body.add(box(w - 0.2, 0.25, w - 0.2, mat(accent), 0, pH + h + 0.12, 0));
  for (let k = 0; k < 4; k++) {
    const f = new THREE.Group(), pw = w * 0.44, phh = h * 1.12;
    f.add(box(pw, phh, 0.3, mat(shade(c, 1.03)), 0, pH + phh / 2, w / 2 + 0.15));
    const a1 = archMesh(pw * 0.7, phh * 0.8, accent); a1.position.set(0, pH, w / 2 + 0.31); f.add(a1);
    const a2 = archMesh(pw * 0.48, phh * 0.62, deep); a2.position.set(0, pH, w / 2 + 0.32); f.add(a2);
    for (const sx of [-1, 1]) for (const row of [0, 1]) {
      const n = archMesh(w * 0.12, h * 0.36, accent); n.position.set(sx * w * 0.34, pH + h * (0.05 + row * 0.48), w / 2 + 0.01); f.add(n);
      const nn = archMesh(w * 0.075, h * 0.27, deep); nn.position.set(sx * w * 0.34, pH + h * (0.05 + row * 0.48), w / 2 + 0.02); f.add(nn);
    }
    f.rotation.y = (k * Math.PI) / 2; body.add(f);
  }
  const cd = (w - cf) / Math.SQRT2;
  for (let k = 0; k < 4; k++) {
    const f = new THREE.Group();
    for (const row of [0, 1]) {
      const n = archMesh(cf * 0.85, h * 0.36, accent); n.position.set(0, pH + h * (0.05 + row * 0.48), cd + 0.01); f.add(n);
      const nn = archMesh(cf * 0.5, h * 0.27, deep); nn.position.set(0, pH + h * (0.05 + row * 0.48), cd + 0.02); f.add(nn);
    }
    f.rotation.y = Math.PI / 4 + (k * Math.PI) / 2; body.add(f);
  }
  parts.push(merged(body));
  const dome = new THREE.Group(), rd = w * 0.3, dh = w * 0.14, y0 = pH + h + 0.25;
  const drum = new THREE.Mesh(new THREE.CylinderGeometry(rd, rd, dh, 16), mat(shade(c, 0.97)));
  drum.position.y = y0 + dh / 2; dome.add(drum);
  const prof = [[0.98, 0], [1.1, 0.22], [1.17, 0.5], [1.12, 0.8], [0.92, 1.1], [0.6, 1.36], [0.28, 1.56], [0.08, 1.7], [0, 1.74]]
    .map(([x, y]) => new THREE.Vector2(x * rd, y * rd));
  const on = new THREE.Mesh(new THREE.LatheGeometry(prof, 16), mat(o.dome || c));
  on.position.y = y0 + dh; dome.add(on);
  const fin = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.08, rd * 0.7, 6), mat(o.finial || "#cfa64a"));
  fin.position.y = y0 + dh + rd * 1.74 + rd * 0.3; dome.add(fin);
  parts.push(merged(dome));
  const ch = new THREE.Group(), cr = w * 0.08;
  for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) chhatri(ch, sx * w * 0.33, pH + h + 0.25, sz * w * 0.33, cr, c, accent);
  parts.push(merged(ch));
  if (o.minarets) {
    const mg = new THREE.Group(), mh = num(o.minaret_h, w * 1.15);
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const m = KIT.minaret({ h: mh, r: w * 0.055, color: c, balconies: 3 });
      m.position.set(sx * (P / 2 - w * 0.08), pH, sz * (P / 2 - w * 0.08)); mg.add(m);
    }
    parts.push(merged(mg));
  }
  const g = new THREE.Group(); parts.forEach((p) => g.add(p));
  g.userData.stagger = staggerParts(parts, "rise");
  return g;
};

// palace: floors of sandstone with rows of jharokha balconies, cornices, a flat roof with a parapet and chhatris
const SANDSTONE = ["#d9a066", "#cf9358", "#e0b07a", "#c98a52"];
function jharokha(g, x, y, z, jw, fh, light, dark, win) {
  const bh = fh * 0.5, dep = 0.42;
  g.add(box(jw * 0.95, 0.12, dep * 0.9, mat(dark), x, y - 0.06, z + dep * 0.45));
  g.add(box(jw * 0.45, 0.24, dep * 0.5, mat(dark), x, y - 0.24, z + dep * 0.25));
  g.add(box(jw, bh, dep, mat(light), x, y + bh / 2, z + dep / 2));
  g.add(box(jw * 0.62, bh * 0.6, 0.04, mat(win), x, y + bh * 0.5, z + dep + 0.02));
  const roof = new THREE.Mesh(new THREE.CylinderGeometry(dep * 0.66, dep * 0.66, jw * 1.1, 8, 1, false, 0, Math.PI), mat(dark));
  roof.rotation.z = Math.PI / 2; roof.position.set(x, y + bh, z + dep / 2); g.add(roof);
}
KIT.palace = (o) => {
  const w = num(o.w, 6), d = num(o.d, 4), h = num(o.h, 5);
  const floors = Math.max(1, Math.round(num(o.floors, Math.max(2, h / 1.7)))), fh = h / floors;
  const c = o.color || SANDSTONE[Math.abs(Math.round(num(o.seed, 0))) % SANDSTONE.length];
  const light = shade(c, 1.1), dark = shade(c, 0.8), win = o.window || "#4a2f22";
  const J = Math.max(1, Math.round(num(o.jharokhas, Math.max(2, Math.floor(w / 1.5)))));
  const Js = Math.max(1, Math.round(J * (d / w)));
  const faces = o.sides === "front" ? [0] : [0, 1, 3];     // front and both sides (the back rarely shows)
  const parts = [];
  for (let f = 0; f < floors; f++) {
    const fl = new THREE.Group(), y0 = f * fh;
    fl.add(box(w, fh, d, mat(f % 2 ? shade(c, 0.97) : c), 0, y0 + fh / 2, 0));
    fl.add(box(w + 0.24, 0.13, d + 0.24, mat(dark), 0, y0 + fh - 0.065, 0));
    for (const face of faces) {
      const fw = face === 0 ? w : d, fz = face === 0 ? d / 2 : w / 2, n = face === 0 ? J : Js;
      const side = new THREE.Group();
      for (let j = 0; j < n; j++) {
        const x = -fw / 2 + ((j + 0.5) * fw) / n;
        if (f === 0) {
          const centre = face === 0 && j === Math.floor(n / 2);
          const a = archMesh(centre ? Math.min(1.3, (fw / n) * 0.7) : 0.42, centre ? fh * 0.8 : fh * 0.45, win);
          a.position.set(x, centre ? 0 : fh * 0.3, fz + 0.01); side.add(a);
        } else jharokha(side, x, y0 + fh * 0.24, fz, Math.min(0.95, (fw / n) * 0.7), fh, light, dark, win);
      }
      side.rotation.y = (face * Math.PI) / 2; fl.add(side);
    }
    parts.push(merged(fl));
  }
  const roof = new THREE.Group(), pt = 0.14, ph = 0.36;
  roof.add(box(w, ph, pt, mat(c), 0, h + ph / 2, d / 2 - pt / 2)); roof.add(box(w, ph, pt, mat(c), 0, h + ph / 2, -d / 2 + pt / 2));
  roof.add(box(pt, ph, d, mat(c), w / 2 - pt / 2, h + ph / 2, 0)); roof.add(box(pt, ph, d, mat(c), -w / 2 + pt / 2, h + ph / 2, 0));
  const nd = Math.max(0, Math.round(num(o.domes, 2))), cr = Math.min(0.62, w * 0.09, d * 0.16);
  for (let k = 0; k < nd; k++) {
    const x = nd === 1 ? 0 : -w / 2 + cr * 1.6 + (k * (w - cr * 3.2)) / (nd - 1);
    chhatri(roof, x, h, d * 0.12 * (k % 2 ? -1 : 1), cr, light, dark);
  }
  if (o.dome) {     // one larger central dome on a drum
    const rd = Math.min(w, d) * 0.22;
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(rd, rd, rd * 0.5, 14), mat(c)); drum.position.y = h + rd * 0.25; roof.add(drum);
    const dm = new THREE.Mesh(new THREE.SphereGeometry(rd * 1.05, 14, 7, 0, Math.PI * 2, 0, Math.PI / 2), mat(light)); dm.position.y = h + rd * 0.5; roof.add(dm);
  }
  parts.push(merged(roof));
  const g = new THREE.Group(); parts.forEach((p) => g.add(p));
  g.userData.stagger = staggerParts(parts, "rise");
  return g;
};

// town: flat-roofed houses scattered over an area (merged), e.g. the blue city under a fort or a workers' village
KIT.town = (o, terrain) => scatter({ count: 24, ...o }, (r) => {
  const cs = o.colors || ["#e9e1d0", "#d9c9a8", "#cdb48c"], s = num(o.scale, 1);
  const g = new THREE.Group(), c = cs[Math.floor(r() * cs.length)];
  const w = (0.9 + r() * 1.1) * s, d = (0.9 + r() * 1.0) * s, h = (0.8 + r() * 1.0) * s;
  g.add(box(w, h, d, mat(c), 0, h / 2, 0));
  g.add(box(w + 0.08, 0.1, d + 0.08, mat(shade(c, 0.86)), 0, h + 0.05, 0));
  if (r() < 0.4) g.add(box(w * 0.5, h * 0.45, d * 0.5, mat(c), (r() - 0.5) * w * 0.3, h + h * 0.22, (r() - 0.5) * d * 0.3));
  g.add(box(0.28 * s, 0.5 * s, 0.04, mat("#4a3326"), (r() - 0.5) * w * 0.4, 0.25 * s, d / 2 + 0.02));
  g.rotation.y = Math.floor(r() * 4) * (Math.PI / 2) + (r() - 0.5) * 0.3;
  return g;
}, terrain);

// ------------------------------------------------------------------ flight kit (air crash recreations)
// airliner, ocean, clouds, cumulus, streaks, splash, debris, ship, seabed, wreck, recorder, auv; objects can follow a
// `track` of timed poses; camera keys can `follow` an object; world.env keys animate sky, fog and light; world.lightning
// schedules flashes. All deterministic.
const FLIGHT_KIT = new Set(["airliner", "ocean", "clouds", "cumulus", "streaks", "splash", "debris", "ship", "seabed", "wreck", "recorder", "auv"]);
const FOLLOW = new Map();          // object id -> holder
const POST = [];                   // ticks that need this frame's camera (wrapping fields, sky dome)
let ENV = null, LIGHTS = {}, CLOUD_MAT = null, OCEAN = null;
const DEG = Math.PI / 180;

function catmull(p0, p1, p2, p3, u) {
  const u2 = u * u, u3 = u2 * u;
  return 0.5 * (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);
}

// split timed keys into runs at cuts (keys less than 0.02 s apart)
function runsOf(keys) {
  const runs = [];
  for (const k of keys) {
    const r = runs[runs.length - 1];
    if (r && k.at - r[r.length - 1].at < 0.02) runs.push([k]);
    else if (r) r.push(k);
    else runs.push([k]);
  }
  return runs;
}

// o.track: [{at, pos:[x,y,z], rot:[pitch, yaw, roll] degrees, ease}] (pitch up positive, yaw 90 = heading +x);
// o.wobble: [{from, to, roll, pitch, freq}] adds a rocking motion (a stalled jet)
function tracker(o, holder) {
  const keys = o.track.map((k) => ({ at: num(k.at, 0), pos: vec(k.pos), rot: vec(k.rot, [0, 0, 0]), ease: k.ease }))
    .sort((a, b) => a.at - b.at);
  const runs = runsOf(keys);
  holder.rotation.order = "YXZ";
  return (t) => {
    let ri = 0;
    while (ri < runs.length - 1 && t >= runs[ri + 1][0].at) ri++;
    const rk = runs[ri];
    let i = 0;
    while (i < rk.length - 1 && t > rk[i + 1].at) i++;
    let pos, rot;
    if (rk.length === 1 || t <= rk[0].at) { pos = rk[0].pos; rot = rk[0].rot; }
    else if (i >= rk.length - 1) { pos = rk[rk.length - 1].pos; rot = rk[rk.length - 1].rot; }
    else {
      const a = rk[i], b = rk[i + 1], p0 = rk[Math.max(0, i - 1)], p3 = rk[Math.min(rk.length - 1, i + 2)];
      let u = clamp((t - a.at) / Math.max(1e-6, b.at - a.at));
      if (b.ease === "inout") u = easeInOut(u);
      pos = [0, 1, 2].map((j) => catmull(p0.pos[j], a.pos[j], b.pos[j], p3.pos[j], u));
      rot = [0, 1, 2].map((j) => lerp(a.rot[j], b.rot[j], b.ease === "linear" ? u : u * u * (3 - 2 * u)));
    }
    let wr = 0, wp = 0;
    for (const w of o.wobble || []) {
      const f = num(w.from, 0), e = num(w.to, f + 1);
      if (t < f || t > e) continue;
      const env = clamp(Math.min((t - f) / 0.8, (e - t) / 0.8));
      const fr = num(w.freq, 0.35) * 6.283;
      wr += env * num(w.roll, 0) * Math.sin(t * fr);
      wp += env * num(w.pitch, 0) * Math.sin(t * fr * 0.7 + 1.3);
    }
    holder.userData.base.set(pos[0], pos[1], pos[2]);
    holder.rotation.set(-(rot[0] + wp) * DEG, rot[1] * DEG, (rot[2] + wr) * DEG);
  };
}

// ---------------- sky, fog and light over time
function fillEnv(keys, style) {
  let prev = { sky_top: style.sky, sky: style.sky, fog: style.fog || [60, 300], hemi: style.hemiI, ambient: num(style.ambient, 0.45),
               sun: style.sunI, sun_color: style.sunColor, sun_dir: style.sun, cloud: "#c9d0da", ocean: "#1d3b52", exposure: 1 };
  return keys.map((k) => (prev = { ...prev, ...k, at: num(k.at, 0) }));
}

function makeEnv(world, style) {
  const keys = fillEnv((world.env || []).slice().sort((a, b) => num(a.at, 0) - num(b.at, 0)), style);
  if (!keys.length) return null;
  const geo = new THREE.SphereGeometry(0.95 * num(world.far, 400), 32, 16);
  geo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3));
  const dome = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }));
  dome.renderOrder = -10;
  SCENE.add(dome);
  const flashes = [];
  for (const L of world.lightning || []) {
    const r = rng(num(L.seed, 7));
    let tt = num(L.from, 0);
    const end = num(L.to, tt + 5), rate = num(L.rate, 0.6);
    while (true) {
      tt += (0.35 + r() * 1.3) / rate;
      if (tt >= end) break;
      flashes.push({ at: tt, s: num(L.strength, 1) * (0.55 + r() * 0.45), dbl: r() < 0.5, x: (r() - 0.5) * 2 });
    }
  }
  return { runs: runsOf(keys), dome, flashes, flash: 0, top: new THREE.Color(), hor: new THREE.Color(), c: new THREE.Color(),
           cloud: new THREE.Color(), ocean: new THREE.Color(), cur: null };
}

function flashAt(t) {
  let f = 0;
  for (const fl of ENV ? ENV.flashes : []) {
    const d = t - fl.at;
    if (d < 0 || d > 0.6) continue;
    let v = Math.exp(-d * 13);
    if (fl.dbl && d > 0.13) v = Math.max(v, 0.85 * Math.exp(-(d - 0.13) * 11));
    f = Math.max(f, v * fl.s);
  }
  return f;
}

const C1 = new THREE.Color(), C2 = new THREE.Color();
function envAt(t) {
  let ri = 0;
  while (ri < ENV.runs.length - 1 && t >= ENV.runs[ri + 1][0].at) ri++;
  const rk = ENV.runs[ri];
  let i = 0;
  while (i < rk.length - 1 && t > rk[i + 1].at) i++;
  const a = rk[i], b = rk[Math.min(i + 1, rk.length - 1)];
  const u = b === a ? 0 : easeInOut(clamp((t - a.at) / Math.max(1e-6, b.at - a.at)));
  const col = (k, out) => out.copy(C1.set(a[k])).lerp(C2.set(b[k]), u);
  const n = (k) => lerp(num(a[k], 0), num(b[k], 0), u);
  const v3 = (k) => [0, 1, 2].map((j) => lerp(vec(a[k])[j], vec(b[k])[j], u));
  return { col, n, v3, fog: [lerp(a.fog[0], b.fog[0], u), lerp(a.fog[1], b.fog[1], u)], key: u < 0.5 ? a : b };
}

// HDRI per env key: hdri (name), bg ("hdri" shows the photo sky, "sky" keeps the gradient dome), bg_blur (0..1),
// bg_intensity, env_intensity (image light strength), hdri_rot (degrees), fog_auto (fog takes the horizon colour)
function applyHDRI(e) {
  const k = e.key, h = k.hdri && HDR[k.hdri];
  if (!h) { SCENE.environment = null; ENV.dome.visible = true; return; }
  SCENE.environment = h.pmrem;
  SCENE.environmentIntensity = num(k.env_intensity, 1);
  const rot = num(k.hdri_rot, 0) * Math.PI / 180;
  SCENE.environmentRotation.set(0, rot, 0);
  const bg = k.bg || "sky";
  if (bg === "sky" || bg === "photo" || bg === "hdri") {
    SCENE.background = bg === "sky" ? h.sky : h.tex;
    SCENE.backgroundBlurriness = num(k.bg_blur, 0.05);
    SCENE.backgroundIntensity = num(k.bg_intensity, 1);
    SCENE.backgroundRotation.set(0, rot, 0);
    ENV.dome.visible = false;
    if (SCENE.fog && k.fog_auto !== false) SCENE.fog.color.copy(h.horizon).multiplyScalar(num(k.bg_intensity, 1));
  } else {
    ENV.dome.visible = true;
  }
}

function applyEnv(t) {
  if (!ENV) return;
  const e = envAt(t);
  const f = flashAt(t);
  ENV.flash = f;
  const flashCol = C1.set("#aebfff");
  e.col("sky_top", ENV.top); e.col("sky", ENV.hor);
  ENV.top.lerp(flashCol, clamp(f * 0.5));
  ENV.hor.lerp(C2.set("#c3cfff"), clamp(f * 0.6));
  if (SCENE.fog) { SCENE.fog.color.copy(ENV.hor); SCENE.fog.near = e.fog[0]; SCENE.fog.far = e.fog[1]; }
  SCENE.background = ENV.hor;
  const pos = ENV.dome.geometry.attributes.position, colr = ENV.dome.geometry.attributes.color;
  for (let k = 0; k < pos.count; k++) {
    const y = pos.getY(k) / 380;
    const w = clamp(Math.pow(Math.max(0, y), 0.55));
    ENV.c.copy(ENV.hor).lerp(ENV.top, w);
    if (y < 0) ENV.c.copy(ENV.hor).multiplyScalar(1 - clamp(-y * 1.5) * 0.35);
    colr.setXYZ(k, ENV.c.r, ENV.c.g, ENV.c.b);
  }
  colr.needsUpdate = true;
  LIGHTS.hemi.intensity = e.n("hemi") + f * 2.2;
  LIGHTS.amb.intensity = e.n("ambient") + f * 1.2;
  LIGHTS.sun.intensity = e.n("sun");
  e.col("sun_color", LIGHTS.sun.color);
  const sd = e.v3("sun_dir");
  LIGHTS.sunDir = sd;
  e.col("cloud", ENV.cloud); ENV.cloud.lerp(C2.set("#dfe6ff"), clamp(f * 0.7));
  if (CLOUD_MAT) CLOUD_MAT.color.copy(ENV.cloud);
  e.col("ocean", ENV.ocean);
  if (OCEAN) OCEAN.material.color.copy(ENV.ocean);
  R.toneMappingExposure = e.n("exposure") || 1;
  applyHDRI(e);
}

function postFrame(t) {
  const cp = CAM.cam.position;
  if (ENV) {
    ENV.dome.position.copy(cp);
    if (LIGHTS.sunDir) {
      const d = LIGHTS.sunDir, L = Math.hypot(...d) || 1;
      LIGHTS.sun.position.set(cp.x + (d[0] / L) * 60, cp.y + (d[1] / L) * 60, cp.z + (d[2] / L) * 60);
      LIGHTS.sun.target.position.copy(cp);
    }
  }
  for (const f of POST) f(t, cp);
}

// ---------------- shared helpers
let GLOW_TEX = null;
function glowTex() {
  if (GLOW_TEX) return GLOW_TEX;
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d"), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, "rgba(255,255,255,1)"); gr.addColorStop(0.25, "rgba(255,255,255,0.75)"); gr.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
  GLOW_TEX = new THREE.CanvasTexture(c);
  return GLOW_TEX;
}
function glow(color, size) {
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTex(), color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  s.scale.setScalar(size);
  s.castShadow = false;
  return s;
}
function planShape(pts) {
  const s = new THREE.Shape();
  pts.forEach(([x, y], i) => (i ? s.lineTo(x, y) : s.moveTo(x, y)));
  s.closePath();
  return s;
}
// a horizontal surface from a planform (x = span, y = aft), `t` thick
function surfaceGeo(pts, t) {
  const g = new THREE.ExtrudeGeometry(planShape(pts), { depth: t, bevelEnabled: false });
  g.translate(0, 0, -t / 2);
  g.rotateX(-Math.PI / 2);      // shape y -> -z (aft), extrusion -> y
  return g;
}

function fuselageTexture(o) {
  const c = document.createElement("canvas"); c.width = 512; c.height = 1024;
  const g = c.getContext("2d");
  g.fillStyle = o.color || "#f4f5f7"; g.fillRect(0, 0, 512, 1024);
  g.fillStyle = o.belly || "#b9bfc7"; g.fillRect(0, 0, 58, 1024); g.fillRect(454, 0, 58, 1024);
  const stripe = o.stripe || "#2a4f8f";
  g.fillStyle = stripe; g.fillRect(132, 70, 10, 860); g.fillRect(370, 70, 10, 860);
  g.fillStyle = "#1c2430";
  for (let y = 110; y < 880; y += 15) { g.fillRect(155, y, 7, 9); g.fillRect(350, y, 7, 9); }
  g.fillStyle = "#121a24";
  g.beginPath(); g.moveTo(196, 50); g.lineTo(240, 62); g.lineTo(272, 62); g.lineTo(316, 50); g.lineTo(306, 34); g.lineTo(206, 34); g.closePath(); g.fill();
  const tx = new THREE.CanvasTexture(c);
  tx.colorSpace = THREE.SRGBColorSpace;
  tx.anisotropy = 4;
  return tx;
}

// ---------------- airliner: a generic twin-engine widebody, nose towards +z, about 6.2 long (1 unit ~ 10 m)
KIT.airliner = (o) => {
  const g = new THREE.Group();
  const L = 6.2, r0 = 0.3;
  const prof = [];
  const N = 40;
  for (let k = 0; k <= N; k++) {
    const s = k / N;
    let rr = 1;
    if (s < 0.28) rr = 0.06 + 0.94 * Math.pow(s / 0.28, 0.85);
    if (s > 0.86) rr = Math.sqrt(Math.max(0, 1 - Math.pow((s - 0.86) / 0.14, 2)));
    prof.push(new THREE.Vector2(Math.max(0.001, rr * r0), -L / 2 + s * L));
  }
  const fg = new THREE.LatheGeometry(prof, 28);
  fg.rotateX(Math.PI / 2);                 // lathe axis y -> +z (nose at +z), seam at the belly
  const p = fg.attributes.position;
  for (let k = 0; k < p.count; k++) {
    const s = (p.getZ(k) + L / 2) / L;
    if (s < 0.28) p.setY(k, p.getY(k) + Math.pow((0.28 - s) / 0.28, 1.6) * 0.22);
    if (s > 0.9) p.setY(k, p.getY(k) - ((s - 0.9) / 0.1) * 0.035);
  }
  fg.computeVertexNormals();
  // lathe uv: u around (0 = belly after the rotation), v from tail (0) to nose (1)
  const skin = new THREE.MeshPhongMaterial({ map: fuselageTexture(o), shininess: 55, specular: "#666a70" });
  g.add(new THREE.Mesh(fg, skin));
  const white = new THREE.MeshPhongMaterial({ color: o.color || "#eef0f3", shininess: 40, specular: "#555", flatShading: false });
  const grey = new THREE.MeshPhongMaterial({ color: "#c3c8cf", shininess: 30, specular: "#444" });
  const dark = new THREE.MeshLambertMaterial({ color: "#1b1f26" });
  // wings (left wing towards +x), low and swept with a trailing edge kink
  const wingPts = [[0, 0], [3.0, 1.75], [3.0, 2.06], [1.0, 1.23], [0, 1.15]];
  for (const side of [1, -1]) {
    const wg = surfaceGeo(wingPts.map(([x, y]) => [x * side, y]), 0.06);
    const w = new THREE.Mesh(wg, white);
    w.position.set(0.1 * side, -0.16, 0.62);
    w.rotation.z = 5 * DEG * side;
    g.add(w);
    const wl = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.2, 0.22), white);
    wl.position.set(3.1 * side, 0.2, 0.62 - 1.92);
    wl.rotation.z = -12 * DEG * side;
    g.add(wl);
    // engine and pylon
    const eng = new THREE.Group();
    const nac = new THREE.Mesh(new THREE.CylinderGeometry(0.135, 0.11, 0.62, 18, 1, false), white);
    nac.rotation.x = Math.PI / 2;
    eng.add(nac);
    const lip = new THREE.Mesh(new THREE.TorusGeometry(0.128, 0.018, 8, 20), grey);
    lip.position.z = 0.31; eng.add(lip);
    const fan = new THREE.Mesh(new THREE.CircleGeometry(0.122, 18), dark);
    fan.position.z = 0.3; eng.add(fan);
    const ex = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.18, 12), grey);
    ex.rotation.x = -Math.PI / 2; ex.position.z = -0.38; eng.add(ex);
    const py = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.2, 0.5), white);
    py.position.set(0, 0.15, -0.05); eng.add(py);
    eng.position.set(1.08 * side, -0.33, 0.2);
    g.add(eng);
    // navigation light and strobe
    const nav = glow(side > 0 ? "#ff3b30" : "#34ff6a", 0.42);
    nav.position.set(3.12 * side, 0.12, -1.2);
    g.add(nav);
    const strobe = glow("#ffffff", 1.4);
    strobe.position.copy(nav.position);
    strobe.userData.strobe = side;
    g.add(strobe);
  }
  // tail: horizontal stabiliser and fin
  const hsPts = [[0, 0], [1.08, 0.68], [1.08, 0.9], [0, 0.62]];
  for (const side of [1, -1]) {
    const hs = new THREE.Mesh(surfaceGeo(hsPts.map(([x, y]) => [x * side, y]), 0.04), white);
    hs.position.set(0, 0.12, -2.28);
    hs.rotation.z = 6 * DEG * side;
    g.add(hs);
  }
  const finG = new THREE.ExtrudeGeometry(planShape([[0, 0], [0.86, 1.05], [1.16, 1.05], [1.1, 0]]), { depth: 0.05, bevelEnabled: false });
  finG.translate(0, 0, -0.025);
  finG.rotateY(Math.PI / 2);               // shape x -> -z (aft), shape y -> up
  const fin = new THREE.Mesh(finG, white);
  fin.position.set(0, 0.2, -1.95);
  g.add(fin);
  const finBand = new THREE.Mesh(new THREE.BoxGeometry(0.056, 0.08, 0.5), new THREE.MeshLambertMaterial({ color: o.stripe || "#2a4f8f" }));
  finBand.position.set(0, 0.62, -2.62);
  finBand.rotation.x = -38 * DEG;
  g.add(finBand);
  const beacon = glow("#ff2a1a", 0.7);
  beacon.position.set(0, 0.33, 0.6);
  g.add(beacon);
  const tailLight = glow("#ffffff", 0.45);
  tailLight.position.set(0, 0.27, -3.12);
  g.add(tailLight);
  // pitot probes on both sides of the nose; o.ice {from, to} frosts them over
  const ice = new THREE.MeshPhongMaterial({ color: "#f4fbff", emissive: "#2a3a48", shininess: 90, specular: "#ffffff", flatShading: true });
  const probeMat = new THREE.MeshPhongMaterial({ color: "#8d9298", shininess: 80, specular: "#ffffff" });
  const caps = [];
  for (const side of [1, -1]) {
    const pr = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.018, 0.16, 8), probeMat);
    pr.rotation.x = Math.PI / 2;
    pr.position.set(0.29 * side, -0.06, 2.62);
    g.add(pr);
    const mast = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.012, 0.04), probeMat);
    mast.position.set(0.265 * side, -0.06, 2.58);
    g.add(mast);
    const cap = new THREE.Mesh(new THREE.IcosahedronGeometry(0.05, 0), ice);
    cap.position.set(0.29 * side, -0.06, 2.67);
    cap.scale.set(0.8, 0.8, 1.6);
    g.add(cap);
    caps.push(cap);
  }
  g.traverse((m) => { if (m.isMesh) { m.castShadow = false; m.receiveShadow = false; } });
  if (o.gear) {
    const gm = mat("#9a9ea4"), tm = mat("#1b1d20");
    for (const [x, z, n] of [[0, L * 0.36, 1], [-0.42, -0.25, 2], [0.42, -0.25, 2]]) {
      const st = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.36, 6), gm); st.position.set(x, -0.42, z); g.add(st);
      for (let w = 0; w < n; w++) { const wh = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.07, 12), tm); wh.rotation.z = Math.PI / 2; wh.position.set(x + (n === 2 ? (w ? 0.05 : -0.05) : 0), -0.6, z); g.add(wh); }
    }
  }
  const sc = num(o.scale, 1);
  g.scale.setScalar(sc);
  g.userData.tick = (t) => {
    g.children.forEach((ch) => {
      if (ch.userData.strobe) ch.visible = o.lights !== false && ((t + (ch.userData.strobe > 0 ? 0 : 0.08)) % 1.3) < 0.06;
    });
    beacon.material.opacity = o.lights === false ? 0 : 0.35 + 0.65 * Math.max(0, Math.sin(t * 6.2));
    const ip = o.ice ? prog(o.ice, t) : 0;
    caps.forEach((c) => { c.visible = ip > 0.01; c.scale.set(0.25 + 0.6 * ip, 0.25 + 0.6 * ip, 0.45 + 1.1 * ip); });
    probeMat.color.set(ip > 0.5 ? "#c9dbe8" : "#8d9298");
  };
  return g;
};

// ---------------- ocean: an animated low-poly sea that follows the camera
function waveH(x, z, t) {
  const A = OCEAN ? OCEAN.userData.amp : 0.6;
  return A * (0.55 * Math.sin(x * 0.045 + t * 0.9) + 0.35 * Math.sin(z * 0.06 - t * 1.1 + x * 0.02)
    + 0.25 * Math.sin((x + z) * 0.11 + t * 1.7) + 0.12 * Math.sin(x * 0.23 - z * 0.17 + t * 2.3));
}
KIT.ocean = (o) => {
  const size = num(o.size, 760), segs = Math.round(num(o.segs, 150)), cell = size / segs, y0 = num(o.y, 0);
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);
  const base = geo.attributes.position.array.slice();
  const m = new THREE.Mesh(geo, new THREE.MeshPhongMaterial({ color: o.color || "#1d3b52", flatShading: true, shininess: 70, specular: "#4d6680" }));
  m.userData.amp = num(o.amp, 0.6);
  OCEAN = m;
  // PBR look: smooth glossy water that mirrors the HDRI sky, with scrolling ripple normals for detail
  const glossy = PBR && m.material.isMeshStandardMaterial;
  if (glossy) {
    m.material.roughness = num(o.rough, 0.2); m.material.metalness = 0; m.material.flatShading = false;
    m.material.envMapIntensity = num(o.reflect, 0.6);
    if (IMG["assets/water/normals.jpg"]) {
      const nt = imgTex("assets/water/normals.jpg", false).clone(); nt.needsUpdate = true;
      nt.wrapS = nt.wrapT = T3.RepeatWrapping; nt.repeat.set(size / num(o.ripple, 14), size / num(o.ripple, 14));
      m.material.normalMap = nt; m.material.normalScale.set(num(o.ripple_k, 0.45), num(o.ripple_k, 0.45));
    }
  }
  const g = new THREE.Group(); g.add(m);
  g.userData.abs = true;
  POST.push((t, cp) => {
    const cx = Math.round(cp.x / cell) * cell, cz = Math.round(cp.z / cell) * cell;
    m.position.set(cx, y0, cz);
    const pa = geo.attributes.position;
    for (let k = 0; k < pa.count; k++) pa.array[k * 3 + 1] = waveH(base[k * 3] + cx, base[k * 3 + 2] + cz, t);
    pa.needsUpdate = true;
    if (glossy) {
      geo.computeVertexNormals();
      const nm = m.material.normalMap;
      if (nm) nm.offset.set((cx / size) * nm.repeat.x + t * 0.012, (-cz / size) * nm.repeat.y + t * 0.008);
    }
    m.visible = cp.y > y0 - 0.5;
  });
  return g;
};

// ---------------- clouds: wrapping fields of puffs around the camera, and fixed towers
function cloudMat() {
  if (!CLOUD_MAT) CLOUD_MAT = new THREE.MeshLambertMaterial({ color: "#c9d0da", flatShading: true });
  return CLOUD_MAT;
}
KIT.clouds = (o) => {
  const r = rng(num(o.seed, 11)), B = num(o.box, 280);
  const puffs = [];
  for (const [li, Ly] of (o.layers || [{ y: [20, 60], count: 60 }]).entries()) {
    const ys = vec(Ly.y, [20, 60, 0]), sz = vec(Ly.size, [5, 12, 0]), n = Math.round(num(Ly.count, 60));
    for (let c = 0; c < n; c++) {
      const bx = (r() - 0.5) * 2 * B, bz = (r() - 0.5) * 2 * B, by = lerp(ys[0], ys[1], r()), s = lerp(sz[0], sz[1], r());
      const k = 4 + Math.floor(r() * 6);
      for (let j = 0; j < k; j++) {
        const a = r() * 6.283;
        puffs.push({ li, x: bx + Math.cos(a) * s * (0.4 + r() * 0.9), y: by + (r() - 0.3) * s * 0.35, z: bz + Math.sin(a) * s * (0.4 + r() * 0.9),
                     s: s * (0.45 + r() * 0.55), sy: 0.55 + r() * 0.3 });
      }
    }
  }
  const im = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), cloudMat(), puffs.length);
  im.frustumCulled = false;
  const g = new THREE.Group(); g.add(im); g.userData.abs = true;
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), P = new THREE.Vector3();
  const wrap = (v, c) => ((((v - c) % (2 * B)) + 3 * B) % (2 * B)) - B + c;
  POST.push((t, cp) => {
    const vis = (o.layers || []).map((Ly) => {
      const fd = num(Ly.fade, 1.2);
      return Ly.from === undefined ? 1 : clamp(Math.min(prog({ from: Ly.from, to: num(Ly.from, 0) + fd }, t),
        Ly.to === undefined ? 1 : 1 - prog({ from: Ly.to, to: Ly.to + fd }, t)));
    });
    // only the puffs of layers in view are drawn: hidden layers cost nothing (they used to be drawn shrunk to a speck)
    let n = 0;
    for (const p of puffs) {
      const v = vis[p.li] ?? 1;
      if (v < 1e-3) continue;
      P.set(wrap(p.x, cp.x), p.y, wrap(p.z, cp.z));
      S.set(Math.max(1e-3, p.s * v), Math.max(1e-3, p.s * p.sy * v), Math.max(1e-3, p.s * v));
      M.compose(P, Q, S);
      im.setMatrixAt(n++, M);
    }
    im.count = n; im.visible = n > 0;
    im.instanceMatrix.needsUpdate = true;
  });
  return g;
};

// a towering storm cell with an anvil top; its insides light up with the lightning
KIT.cumulus = (o) => {
  const r = rng(num(o.seed, 3)), h = num(o.h, 120), rad = num(o.r, 30);
  const g = new THREE.Group();
  const geo = new THREE.IcosahedronGeometry(1, 1);
  for (let k = 0; k < 46; k++) {
    const y = Math.pow(r(), 0.8) * h, top = y > h * 0.8;
    const spread = top ? rad * 1.9 : rad * (0.55 + 0.45 * (1 - y / h));
    const a = r() * 6.283, d = Math.sqrt(r()) * spread;
    const m = new THREE.Mesh(geo, cloudMat());
    const s = (top ? rad * 0.45 : rad * 0.5) * (0.6 + r() * 0.6);
    m.scale.set(s, s * (top ? 0.45 : 0.85), s);
    m.position.set(Math.cos(a) * d, y, Math.sin(a) * d);
    g.add(m);
  }
  const lights = [];
  for (let k = 0; k < 2; k++) {
    const L = new THREE.PointLight("#c8d4ff", 0, rad * 6, 1.2);
    L.position.set((r() - 0.5) * rad, h * (0.3 + r() * 0.4), (r() - 0.5) * rad);
    g.add(L); lights.push(L);
  }
  g.userData.tick = (t) => { const f = ENV ? ENV.flash : 0; lights.forEach((L, k) => (L.intensity = f * num(o.glow, 9000) * (k ? 0.6 : 1))); };
  g.traverse((m) => { if (m.isMesh) { m.castShadow = false; m.receiveShadow = false; } });
  return g;
};

// ---------------- streaks: rain, ice crystals or marine snow streaming past an object (or the camera)
KIT.streaks = (o) => {
  const n = Math.round(num(o.count, 260)), box = vec(o.box, [10, 6, 10]), dir = new THREE.Vector3(...vec(o.dir, [-1, 0, 0])).normalize();
  const len = num(o.len, 1.2), speed = num(o.speed, 40), r = rng(num(o.seed, 5));
  const base = [];
  for (let k = 0; k < n; k++) base.push([(r() - 0.5) * 2 * box[0], (r() - 0.5) * 2 * box[1], (r() - 0.5) * 2 * box[2]]);
  const pos = new Float32Array(n * 6);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const mat = new THREE.LineBasicMaterial({ color: o.color || "#dfeaff", transparent: true, opacity: 0, fog: o.fog !== false });
  const lines = new THREE.LineSegments(geo, mat);
  lines.frustumCulled = false;
  const g = new THREE.Group(); g.add(lines); g.userData.abs = true;
  const wrap = (v, h) => ((((v + h) % (2 * h)) + 2 * h) % (2 * h)) - h;
  POST.push((t, cp) => {
    const h = o.follow && FOLLOW.has(o.follow) ? FOLLOW.get(o.follow).position : cp;
    const vis = o.from === undefined ? 1 : clamp(Math.min(prog({ from: o.from, to: o.from + 0.6 }, t), o.to === undefined ? 1 : 1 - prog({ from: o.to, to: o.to + 0.6 }, t)));
    mat.opacity = num(o.opacity, 0.55) * vis;
    lines.visible = vis > 0.01;
    if (!lines.visible) return;
    const off = speed * t;
    for (let k = 0; k < n; k++) {
      const b = base[k];
      const x = wrap(b[0] + dir.x * off, box[0]) + h.x, y = wrap(b[1] + dir.y * off, box[1]) + h.y, z = wrap(b[2] + dir.z * off, box[2]) + h.z;
      pos.set([x, y, z, x - dir.x * len, y - dir.y * len, z - dir.z * len], k * 6);
    }
    geo.attributes.position.needsUpdate = true;
  });
  return g;
};

// ---------------- splash: spray, a column and a spreading ring of foam at `at`
KIT.splash = (o) => {
  const at = num(o.at, 0), sz = num(o.size, 1), r = rng(num(o.seed, 9)), n = 520;
  const parts = [];
  for (let k = 0; k < n; k++) {
    const a = r() * 6.283, up = r();
    parts.push({ vx: Math.cos(a) * (2 + r() * 12) * sz, vz: Math.sin(a) * (2 + r() * 12) * sz, vy: (5 + up * up * 26) * sz, s: (0.07 + r() * 0.22) * sz, d: r() * 0.3 });
  }
  const im = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshBasicMaterial({ color: "#dfe8ee" }), n);
  im.frustumCulled = false;
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.94, 1.0, 48), new THREE.MeshBasicMaterial({ color: "#eef5f8", transparent: true, opacity: 0.6, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2;
  const foam = new THREE.Mesh(new THREE.CircleGeometry(1, 40), new THREE.MeshLambertMaterial({ color: "#c9d8e0", transparent: true, opacity: 0.5 }));
  foam.rotation.x = -Math.PI / 2;
  const g = new THREE.Group(); g.add(im, ring, foam);
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), P = new THREE.Vector3();
  g.userData.tick = (t) => {
    const d = t - at;
    g.visible = d >= 0;
    if (d < 0) return;
    parts.forEach((p, k) => {
      const dd = Math.max(0, d - p.d);
      const y = p.vy * dd - 11 * dd * dd;
      const s = y < -0.5 ? 1e-3 : p.s * clamp(1.4 - dd / 3.2) + 1e-3;
      P.set(p.vx * dd, Math.max(0, y), p.vz * dd);
      S.set(s, s, s);
      M.compose(P, Q, S);
      im.setMatrixAt(k, M);
    });
    im.instanceMatrix.needsUpdate = true;
    const rr = (2 + d * 9) * sz;
    ring.scale.setScalar(rr); ring.material.opacity = 0.6 * clamp(1 - d / 4);
    foam.scale.setScalar((1.5 + d * 3) * sz); foam.material.opacity = 0.5 * clamp(1 - d / 6);
    ring.position.y = 0.15; foam.position.y = 0.12;
  };
  return g;
};

// ---------------- floating debris, a search ship
KIT.debris = (o) => {
  const r = rng(num(o.seed, 21)), n = Math.round(num(o.count, 26)), sp = num(o.spread, 14);
  const g = new THREE.Group(); g.userData.abs = true;
  const p0 = vec(o.pos);
  const items = [];
  const cols = ["#e6e8ea", "#c9cdd2", "#f2f2f2", "#9aa1a8", "#e07a2c"];
  for (let k = 0; k < n; k++) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.3 + r() * 1.4, 0.08 + r() * 0.12, 0.3 + r() * 1.0), mat(cols[Math.floor(r() * (k === 3 ? 5 : 4))]));
    const x = p0[0] + (r() - 0.5) * sp * 2, z = p0[2] + (r() - 0.5) * sp * 2;
    m.rotation.y = r() * 6.283;
    g.add(m); items.push({ m, x, z, ph: r() * 6 });
  }
  g.userData.tick = (t) => items.forEach((it) => {
    it.m.position.set(it.x, waveH(it.x, it.z, t) + 0.05, it.z);
    it.m.rotation.x = Math.sin(t * 0.9 + it.ph) * 0.12; it.m.rotation.z = Math.cos(t * 0.8 + it.ph) * 0.12;
  });
  return g;
};

KIT.ship = (o) => {
  const g = new THREE.Group(), L = num(o.length, 9), W = L * 0.18;
  const hull = new THREE.Mesh(new THREE.ExtrudeGeometry(planShape([[-W / 2, -L / 2], [W / 2, -L / 2], [W / 2, L * 0.25], [0, L / 2], [-W / 2, L * 0.25]]),
    { depth: L * 0.12, bevelEnabled: false }), mat(o.color || "#2f3a46"));
  hull.rotation.x = -Math.PI / 2; hull.position.y = -L * 0.05;
  g.add(hull);
  const line = new THREE.Mesh(new THREE.BoxGeometry(W * 1.01, L * 0.02, L * 0.76), mat("#a83228"));
  line.position.set(0, -L * 0.03, -L * 0.12); g.add(line);
  g.add(box(W * 0.8, L * 0.12, L * 0.22, mat("#f1f1ee"), 0, L * 0.12, L * 0.1));
  g.add(box(W * 0.6, L * 0.08, L * 0.12, mat("#f1f1ee"), 0, L * 0.22, L * 0.12));
  g.add(box(W * 0.62, L * 0.02, L * 0.04, mat("#1b232c"), 0, L * 0.235, L * 0.19));
  const mast = box(0.08, L * 0.22, 0.08, mat("#d8d8d4"), 0, L * 0.36, L * 0.08); g.add(mast);
  for (const sx of [-1, 1]) g.add(box(0.12, L * 0.18, 0.12, mat("#e0a23a"), sx * W * 0.38, L * 0.13, -L * 0.42));
  g.add(box(W * 0.9, 0.12, 0.12, mat("#e0a23a"), 0, L * 0.22, -L * 0.42));
  const p0 = vec(o.pos);
  g.userData.abs = true;
  g.rotation.y = num(o.heading, 0) * DEG;
  g.userData.tick = (t) => {
    g.position.set(p0[0], waveH(p0[0], p0[2], t) * 0.7 + num(o.y, 0), p0[2]);
    g.rotation.x = Math.sin(t * 0.7) * 0.04; g.rotation.z = Math.sin(t * 0.55 + 1) * 0.05;
  };
  return g;
};

// ---------------- the deep: seabed, wreckage, flight recorder, an AUV with a searchlight
KIT.seabed = (o) => {
  const size = num(o.size, 160), segs = 80, r = rng(num(o.seed, 4));
  const geo = new THREE.PlaneGeometry(size, size, segs, segs);
  geo.rotateX(-Math.PI / 2);
  const pa = geo.attributes.position;
  const bumps = Array.from({ length: 14 }, () => [(r() - 0.5) * size, (r() - 0.5) * size, 3 + r() * 10, 0.3 + r() * 1.2]);
  for (let k = 0; k < pa.count; k++) {
    const x = pa.getX(k), z = pa.getZ(k);
    let y = 0.35 * Math.sin(x * 0.21 + z * 0.13) + 0.25 * Math.sin(z * 0.37 - x * 0.11);
    for (const [bx, bz, br, bh] of bumps) y += bh * Math.exp(-((x - bx) ** 2 + (z - bz) ** 2) / (br * br));
    const cl = num(o.clear, 0);
    pa.setY(k, cl > 0 ? y * clamp(Math.hypot(x, z) / cl) : y);
  }
  geo.computeVertexNormals();
  const g = new THREE.Group();
  g.add(new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: o.color || "#6d6a5c", flatShading: true })));
  for (let k = 0; k < 40; k++) {
    const m = new THREE.Mesh(new THREE.IcosahedronGeometry(0.2 + r() * 0.8, 0), mat("#4b4a44"));
    m.position.set((r() - 0.5) * size * 0.6, 0.1, (r() - 0.5) * size * 0.6);
    m.scale.y = 0.5;
    g.add(m);
  }
  return g;
};

KIT.wreck = (o) => {
  const g = new THREE.Group(), r = rng(num(o.seed, 8));
  const skin = mat("#cfd3d6"), inner = mat("#4a4f55");
  const section = (len, theta, x, z, ry, rz) => {
    const s = new THREE.Group();
    const outer = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, len, 20, 1, true, 0, theta), new THREE.MeshLambertMaterial({ color: "#d3d7da", side: THREE.DoubleSide, flatShading: true }));
    s.add(outer);
    for (let k = 0; k < 6; k++) {
      const w = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.05, 0.04), mat("#1c232b"));
      const a = theta * 0.55;
      w.position.set(Math.sin(a) * 0.305, -len / 2 + 0.15 + k * (len - 0.3) / 5, Math.cos(a) * 0.305);
      w.rotation.y = a;
      s.add(w);
    }
    s.rotation.set(Math.PI / 2, ry, rz);
    s.position.set(x, 0.18, z);
    g.add(s);
  };
  section(1.7, 4.2, 0, 0, 0.3, 0.5);
  section(1.0, 3.2, 2.4, 1.6, -0.7, 2.1);
  const fin = new THREE.Mesh(new THREE.ExtrudeGeometry(planShape([[0, 0], [0.86, 1.05], [1.16, 1.05], [1.1, 0]]), { depth: 0.05, bevelEnabled: false }), skin);
  fin.position.set(-2.6, 0.05, 1.2); fin.rotation.set(-1.3, 0.6, 0.2); g.add(fin);
  const eng = new THREE.Mesh(new THREE.CylinderGeometry(0.135, 0.11, 0.62, 16), skin);
  eng.position.set(1.4, 0.13, -1.8); eng.rotation.set(Math.PI / 2, 0, 0.7); g.add(eng);
  const wing = new THREE.Mesh(surfaceGeo([[0, 0], [1.6, 0.9], [1.6, 1.25], [0, 1.0]], 0.05), skin);
  wing.position.set(-1.2, 0.1, -1.6); wing.rotation.set(0.15, 2.2, 0.1); g.add(wing);
  for (let k = 0; k < 34; k++) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(0.1 + r() * 0.5, 0.03, 0.1 + r() * 0.4), r() < 0.7 ? skin : inner);
    m.position.set((r() - 0.5) * 9, 0.05, (r() - 0.5) * 8);
    m.rotation.set(r() * 0.6, r() * 6.28, r() * 0.6);
    g.add(m);
  }
  return g;
};

KIT.recorder = (o) => {
  const g = new THREE.Group(), s = num(o.scale, 1);
  const orange = new THREE.MeshPhongMaterial({ color: "#ff5200", shininess: 10, emissive: "#140600" });
  g.add(box(0.34 * s, 0.22 * s, 0.5 * s, orange, 0, 0.11 * s, 0));
  const stripe = new THREE.MeshPhongMaterial({ color: "#f5f5f5", emissive: "#222" });
  g.add(box(0.345 * s, 0.035 * s, 0.06 * s, stripe, 0, 0.12 * s, 0.12 * s));
  g.add(box(0.345 * s, 0.035 * s, 0.06 * s, stripe, 0, 0.12 * s, -0.12 * s));
  const ulb = new THREE.Mesh(new THREE.CylinderGeometry(0.05 * s, 0.05 * s, 0.22 * s, 12), mat("#2b2f34"));
  ulb.rotation.x = Math.PI / 2; ulb.position.set(0, 0.11 * s, 0.34 * s); g.add(ulb);
  g.rotation.set(0.15, num(o.rot, 30) * DEG, 0.25);
  return g;
};

KIT.auv = (o) => {
  const g = new THREE.Group();
  const yellow = new THREE.MeshPhongMaterial({ color: "#f2c230", shininess: 60 });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.13, 1.0, 6, 14), yellow);
  body.rotation.x = Math.PI / 2; g.add(body);
  for (const [x, y] of [[0.2, 0], [-0.2, 0], [0, 0.2], [0, -0.2]]) g.add(box(Math.abs(x) ? 0.16 : 0.02, Math.abs(y) ? 0.16 : 0.02, 0.14, mat("#2a2a2a"), x, y, -0.55));
  const lamp = glow("#fff4d6", 0.9); lamp.position.set(0, -0.05, 0.66); g.add(lamp);
  const spot = new THREE.SpotLight("#fff1d0", num(o.light, 260), 30, 0.55, 0.6, 1.2);
  spot.position.set(0, -0.05, 0.6);
  const tgt = new THREE.Object3D(); tgt.position.set(0, -2.6, 5); g.add(tgt);
  spot.target = tgt;
  g.add(spot);
  g.traverse((m) => { if (m.isMesh) m.castShadow = false; });
  return g;
};

// ---------------- gulf kit: tankers, sea mines, missiles, explosions (shipping-lane stories)
// tanker: bow at +z like the airliner (track yaw 90 = heading +x); with no track it sits at o.pos and rides the waves.
// o.fire {at, z, dur}: a fire with a smoke column at local z from `at` for `dur` seconds.
KIT.tanker = (o) => {
  const g = new THREE.Group(), L = num(o.length, 24), W = L * 0.16, D = L * 0.055;
  const hullHex = o.color || "#1d242c", deckHex = o.deck || "#8a2f2a";
  const plan = [[-W / 2, -L / 2], [W / 2, -L / 2], [W / 2, L * 0.3], [W * 0.18, L / 2], [-W * 0.18, L / 2], [-W / 2, L * 0.3]];
  const hull = new THREE.Mesh(new THREE.ExtrudeGeometry(planShape(plan), { depth: D, bevelEnabled: false }), mat(hullHex));
  hull.rotation.x = -Math.PI / 2; hull.position.y = -D * 0.55; g.add(hull);
  const band = new THREE.Mesh(new THREE.ExtrudeGeometry(planShape(plan.map(([x, y]) => [x * 1.01, y * 1.004])), { depth: D * 0.22, bevelEnabled: false }), mat("#b23a2e"));
  band.rotation.x = -Math.PI / 2; band.position.y = -D * 0.45; g.add(band);
  const deck = new THREE.Mesh(new THREE.ExtrudeGeometry(planShape(plan.map(([x, y]) => [x * 0.985, y * 0.995])), { depth: 0.02, bevelEnabled: false }), mat(deckHex));
  deck.rotation.x = -Math.PI / 2; deck.position.y = D * 0.46; g.add(deck);
  const y0 = D * 0.47;
  // cargo pipework along the centre line, a walkway, tank hatches
  for (const [x, c] of [[0, "#e8e2d0"], [W * 0.12, "#d9b24a"], [-W * 0.12, "#d9b24a"]]) {
    const p = new THREE.Mesh(new THREE.CylinderGeometry(W * 0.035, W * 0.035, L * 0.68, 8), mat(c));
    p.rotation.x = Math.PI / 2; p.position.set(x, y0 + W * 0.05, L * 0.03); g.add(p);
  }
  g.add(box(W * 0.5, W * 0.015, L * 0.68, mat("#cfd3cf"), 0, y0 + W * 0.095, L * 0.03));
  for (let k = 0; k < 6; k++) for (const sx of [-1, 1]) g.add(box(W * 0.18, W * 0.07, W * 0.18, mat("#c9c3b0"), sx * W * 0.3, y0 + W * 0.03, -L * 0.26 + k * L * 0.115));
  // the bridge aft, funnel, mast at the bow
  g.add(box(W * 0.86, W * 0.42, L * 0.1, mat("#f0efe9"), 0, y0 + W * 0.21, -L * 0.37));
  g.add(box(W * 0.9, W * 0.12, L * 0.05, mat("#f0efe9"), 0, y0 + W * 0.48, -L * 0.36));
  g.add(box(W * 0.92, W * 0.03, L * 0.052, mat("#243040"), 0, y0 + W * 0.455, -L * 0.36));
  const fun = new THREE.Mesh(new THREE.CylinderGeometry(W * 0.09, W * 0.1, W * 0.3, 10), mat("#b23a2e"));
  fun.position.set(0, y0 + W * 0.6, -L * 0.43); g.add(fun);
  g.add(box(W * 0.03, W * 0.5, W * 0.03, mat("#d8d8d4"), 0, y0 + W * 0.25, L * 0.44));
  for (const [c, x] of [["#ff3b3b", -W * 0.46], ["#37ff7a", W * 0.46]]) { const s = glow(c, W * 0.22); s.position.set(x, y0 + W * 0.5, -L * 0.34); g.add(s); }
  const bob = !Array.isArray(o.track);
  const p0 = vec(o.pos);
  if (bob) { g.userData.abs = true; g.rotation.y = num(o.heading, 0) * DEG; }
  const fire = o.fire ? makeFire(num(o.fire.at, 0), num(o.fire.dur, 1e9), num(o.fire.size, 1) * W * 0.5, num(o.fire.z, 0.1 * L), y0) : null;
  if (fire) g.add(fire.group);
  const ph = num(o.seed, 1) * 1.7;
  g.userData.tick = (t) => {
    if (bob) g.position.set(p0[0], waveH(p0[0], p0[2], t) * 0.35 + num(o.y, 0), p0[2]);
    g.rotation.x = Math.sin(t * 0.5 + ph) * 0.012; g.rotation.z = Math.sin(t * 0.42 + ph + 1) * 0.02;
    if (fire) fire.tick(t);
  };
  g.traverse((m) => { if (m.isMesh) m.castShadow = false; });
  return g;
};

// a fire with smoke: flickering flames and a rising column of puffs that cycle while it burns
function makeFire(at, dur, size, z, y) {
  const group = new THREE.Group();
  const r = rng(77), N = 36;
  const smoke = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshLambertMaterial({ color: "#2a2a2c", transparent: true, opacity: 0.85 }), N);
  smoke.frustumCulled = false; group.add(smoke);
  const puffs = []; for (let k = 0; k < N; k++) puffs.push({ ph: (k / N) * 7, dx: (r() - 0.5) * 0.8, dz: (r() - 0.5) * 0.8, s: 0.6 + r() * 0.7, w: r() * 6 });
  const flames = []; for (let k = 0; k < 7; k++) { const f = glow(k % 2 ? "#ff9a2a" : "#ffd36a", size * (1.6 + r())); flames.push({ f, ph: r() * 6, dx: (r() - 0.5) * size * 1.4, dz: (r() - 0.5) * size * 1.4 }); group.add(f); }
  const light = new THREE.PointLight("#ff8a2a", 0, size * 40, 1.5); light.position.set(0, y + size, z); group.add(light);
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), P = new THREE.Vector3();
  const tick = (t) => {
    const d = t - at, on = d >= 0 && d < dur, fade = on ? clamp(d / 0.5) * clamp((dur - d) / 2) : 0;
    group.visible = d >= 0 && d < dur + 7;
    if (!group.visible) return;
    const fl = 0.75 + 0.25 * Math.sin(t * 23) * Math.sin(t * 7.3);
    flames.forEach((x, k) => { x.f.visible = on; x.f.position.set(x.dx, y + size * (0.6 + 0.5 * Math.abs(Math.sin(t * 9 + x.ph))), z + x.dz); x.f.material.opacity = fade * (0.55 + 0.45 * Math.sin(t * 17 + x.ph)); });
    light.intensity = fade * fl * size * size * 160;
    const life = 7;
    puffs.forEach((p, k) => {
      const age = on ? (d + p.ph) % life : Math.max(0, d - dur + ((p.ph) % life));
      const alive = on || age < life;
      const u = age / life, s = alive ? size * p.s * (0.5 + u * 3.2) : 1e-3;
      P.set(p.dx * size * (1 + u * 4) + Math.sin(t * 0.6 + p.w) * u * size, y + size * (0.4 + u * 22), z + p.dz * size * (1 + u * 4) - u * size * 6);
      S.set(s, s, s); M.compose(P, Q, S); smoke.setMatrixAt(k, M);
    });
    smoke.instanceMatrix.needsUpdate = true;
    smoke.material.opacity = 0.85 * (on ? 1 : clamp(1 - (d - dur) / 7));
  };
  return { group, tick };
}

// mine: a spiked sphere riding at the surface (o.depth > 0 sinks it below)
KIT.mine = (o) => {
  const g = new THREE.Group(), R = num(o.r, 0.55);
  const m = new THREE.Mesh(new THREE.SphereGeometry(R, 14, 10), new THREE.MeshPhongMaterial({ color: "#6b4f35", shininess: 30 })); g.add(m);
  for (const d of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [0.7, 0.7, 0], [-0.7, 0.7, 0], [0, 0.7, 0.7], [0, 0.7, -0.7]]) {
    const c = new THREE.Mesh(new THREE.ConeGeometry(R * 0.13, R * 0.5, 6), mat("#7a6048"));
    c.position.set(d[0] * R, d[1] * R, d[2] * R); c.lookAt(d[0] * 2 * R, d[1] * 2 * R, d[2] * 2 * R); c.rotateX(Math.PI / 2); g.add(c);
  }
  const p0 = vec(o.pos), ph = num(o.seed, 2) * 2.1;
  g.userData.abs = true;
  g.userData.tick = (t) => { g.position.set(p0[0], waveH(p0[0], p0[2], t) * 0.5 - num(o.depth, 0) + R * 0.35, p0[2]); g.rotation.y = t * 0.15 + ph; g.rotation.x = Math.sin(t * 0.8 + ph) * 0.1; };
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};

// missile: nose at +z, a flame and a fading exhaust trail (moves along o.track)
KIT.missile = (o) => {
  const g = new THREE.Group(), L = num(o.length, 2.2), R = L * 0.07;
  const body = new THREE.Mesh(new THREE.CylinderGeometry(R, R, L * 0.8, 10), mat(o.color || "#d8d8d8")); body.rotation.x = Math.PI / 2; g.add(body);
  const nose = new THREE.Mesh(new THREE.ConeGeometry(R, L * 0.2, 10), mat("#9a9a9a")); nose.rotation.x = Math.PI / 2; nose.position.z = L * 0.5; g.add(nose);
  for (const a of [0, 1, 2, 3]) { const f = box(R * 0.1, R * 2.6, L * 0.14, mat("#777"), 0, 0, -L * 0.33); f.rotation.z = a * Math.PI / 2; g.add(f); }
  const flame = glow("#ffb347", L * 0.9); flame.position.z = -L * 0.48; g.add(flame);
  const trail = []; for (let k = 0; k < 18; k++) { const s = glow("#cfcfcf", L * (0.5 + k * 0.12)); s.material.blending = THREE.NormalBlending; s.material.opacity = 0.35 * (1 - k / 18); s.position.z = -L * (0.6 + k * 0.9); g.add(s); trail.push(s); }
  g.userData.tick = (t) => { flame.material.opacity = 0.7 + 0.3 * Math.sin(t * 40); };
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};

// blast: a fireball, a shock ring, flying sparks and a smoke column at o.pos from o.at; o.burn keeps a fire going
KIT.blast = (o) => {
  const at = num(o.at, 0), sz = num(o.size, 1), r = rng(num(o.seed, 5));
  const g = new THREE.Group(); g.userData.abs = true;
  const p0 = vec(o.pos); g.position.set(p0[0], p0[1], p0[2]);
  const ball = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 2), new THREE.MeshBasicMaterial({ color: "#ffb24a", transparent: true, opacity: 1 })); g.add(ball);
  const core = glow("#fff2c0", 1); g.add(core);
  const ring = new THREE.Mesh(new THREE.RingGeometry(0.92, 1, 40), new THREE.MeshBasicMaterial({ color: "#ffd9a0", transparent: true, opacity: 0.7, side: THREE.DoubleSide }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.3; g.add(ring);
  const N = 160, sparks = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshBasicMaterial({ color: "#ff9a3a" }), N);
  sparks.frustumCulled = false; g.add(sparks);
  const parts = []; for (let k = 0; k < N; k++) { const a = r() * 6.283, up = r(); parts.push({ vx: Math.cos(a) * (3 + r() * 14) * sz, vz: Math.sin(a) * (3 + r() * 14) * sz, vy: (8 + up * up * 30) * sz, s: (0.06 + r() * 0.2) * sz }); }
  const fire = makeFire(at, num(o.burn, 0), sz * 1.6, 0, 0.2); g.add(fire.group);
  const light = new THREE.PointLight("#ffb060", 0, sz * 90, 1.4); light.position.y = sz * 2; g.add(light);
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), P = new THREE.Vector3();
  g.userData.tick = (t) => {
    const d = t - at;
    const show = d >= 0;
    ball.visible = core.visible = ring.visible = sparks.visible = show && d < 4;
    light.intensity = show ? sz * sz * 2600 * Math.exp(-d * 2.2) : 0;
    fire.tick(t);
    if (!ball.visible) return;
    const bs = sz * (1.2 + 7 * (1 - Math.exp(-d * 3.2)));
    ball.scale.setScalar(bs); ball.material.opacity = clamp(1 - d / 1.4); ball.material.color.setHSL(0.07 - d * 0.03, 1, 0.6 - d * 0.2);
    core.scale.setScalar(bs * 3.2); core.material.opacity = clamp(1 - d / 0.6);
    ring.scale.setScalar(sz * (2 + d * 26)); ring.material.opacity = 0.7 * clamp(1 - d / 1.2);
    parts.forEach((p, k) => { const y = p.vy * d - 12 * d * d, s = y < -1 ? 1e-3 : p.s * clamp(1.5 - d / 2); P.set(p.vx * d, y, p.vz * d); S.set(s, s, s); M.compose(P, Q, S); sparks.setMatrixAt(k, M); });
    sparks.instanceMatrix.needsUpdate = true;
  };
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};
for (const k of ["tanker", "mine", "missile", "blast"]) FLIGHT_KIT.add(k);

// ---------------- planet kit: stars, a procedural earth, modern towers and dense crowds (population stories)
function vnoise(seed, N = 64) {
  const r = rng(seed), g = new Float32Array(N * N);
  for (let k = 0; k < N * N; k++) g[k] = r();
  const at = (x, y) => g[((y % N + N) % N) * N + ((x % N + N) % N)];
  const one = (x, y) => {
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    return lerp(lerp(at(x0, y0), at(x0 + 1, y0), sx), lerp(at(x0, y0 + 1), at(x0 + 1, y0 + 1), sx), sy);
  };
  return (x, y, oct = 5) => { let v = 0, a = 0.5, f = 1; for (let o = 0; o < oct; o++) { v += a * one(x * f, y * f); a *= 0.5; f *= 2; } return v; };
}

// stars: a point cloud that rides with the camera
KIT.stars = (o) => {
  const r = rng(num(o.seed, 21)), N = num(o.count, 1800), pos = new Float32Array(N * 3), R0 = 300;
  for (let k = 0; k < N; k++) { const th = r() * 6.283, ph = Math.acos(2 * r() - 1); pos[3 * k] = R0 * Math.sin(ph) * Math.cos(th); pos[3 * k + 1] = R0 * Math.cos(ph); pos[3 * k + 2] = R0 * Math.sin(ph) * Math.sin(th); }
  const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const p = new THREE.Points(geo, new THREE.PointsMaterial({ color: "#ffffff", size: num(o.size, 1.4), sizeAttenuation: false, fog: false, transparent: true, opacity: num(o.opacity, 0.9) }));
  p.renderOrder = -9; p.frustumCulled = false; p.userData.abs = true;
  POST.push((t, cp) => { p.position.copy(cp); });
  return p;
};

// earth: a stylised planet with noise continents, ice caps, a cloud shell, an atmosphere glow; o.tint keys [{at, warm}]
// warm the land and seas (0 normal .. 1 scorched) for the scenario shots
const EARTH_VS = `varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main() { vUv = uv; vN = normalize(mat3(modelMatrix) * normal); vec4 wp = modelMatrix * vec4(position, 1.0);
  vV = normalize(cameraPosition - wp.xyz); gl_Position = projectionMatrix * viewMatrix * wp; }`;
function realEarthMat(o) {
  return new T3.ShaderMaterial({
    uniforms: { day: { value: imgTex("assets/earth/day.jpg") }, night: { value: imgTex("assets/earth/night.jpg") },
                spec: { value: imgTex("assets/earth/spec.jpg", false) }, sunDir: { value: new T3.Vector3(1, 0.3, 0.6).normalize() },
                nightK: { value: 1 }, warm: { value: 0 }, dayK: { value: num(o.day, 1.55) }, atm: { value: new T3.Color(o.atmosphere || "#5aa0ff") } },
    vertexShader: EARTH_VS,
    fragmentShader: `uniform sampler2D day, night, spec; uniform vec3 sunDir; uniform float nightK, warm, dayK; uniform vec3 atm;
varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main() {
  vec3 n = normalize(vN), v = normalize(vV); float d = dot(n, sunDir);
  vec3 dc = texture2D(day, vUv).rgb * dayK;
  vec3 col = dc * (0.012 + 1.05 * smoothstep(-0.12, 0.85, d));
  vec3 nl = max(texture2D(night, vUv).rgb - vec3(0.035, 0.04, 0.075), 0.0);
  col += nl * vec3(1.9, 1.55, 1.05) * nightK * 5.0 * (1.0 - smoothstep(-0.22, 0.12, d));
  float water = texture2D(spec, vUv).r; vec3 h = normalize(sunDir + v);
  col += water * pow(max(dot(n, h), 0.0), 70.0) * 0.55 * smoothstep(0.0, 0.2, d) * vec3(1.0, 0.95, 0.85);
  float fr = pow(1.0 - max(dot(n, v), 0.0), 2.6);
  col = mix(col, atm * (0.05 + 1.15 * smoothstep(-0.35, 0.6, d)), clamp(fr * 0.75, 0.0, 1.0));
  col *= mix(vec3(1.0), vec3(1.0, 0.45, 0.2), warm);
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
}
function realCloudMat(o) {
  return new T3.ShaderMaterial({
    uniforms: { brc: { value: imgTex("assets/earth/brc.jpg", false) }, sunDir: { value: new T3.Vector3(1, 0.3, 0.6).normalize() }, k: { value: num(o.clouds, 0.85) } },
    vertexShader: EARTH_VS, transparent: true, depthWrite: false,
    fragmentShader: `uniform sampler2D brc; uniform vec3 sunDir; uniform float k; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
void main() {
  vec3 n = normalize(vN); float d = dot(n, sunDir);
  float a = smoothstep(0.18, 0.75, texture2D(brc, vUv).b) * k;
  vec3 col = vec3(1.0) * (0.015 + 1.1 * smoothstep(-0.1, 0.8, d));
  gl_FragColor = vec4(col, a * (0.35 + 0.65 * smoothstep(-0.3, 0.2, d)));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`,
  });
}
KIT.earth = (o) => {
  const R = num(o.r, 20), g = new THREE.Group();
  const W = 1024, H = 512, c = document.createElement("canvas"); c.width = W; c.height = H;
  const ctx = c.getContext("2d"), img = ctx.createImageData(W, H), n = vnoise(num(o.seed, 3), 8), n2 = vnoise(num(o.seed, 3) + 9, 24);
  const sea = [26, 70, 120], shelf = [40, 110, 150], land = [96, 128, 62], dry = [168, 150, 96], ice = [236, 240, 244];
  const hmap = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const lat = (y / H - 0.5) * 2, u = x / W * 8, v = y / H * 4, u2 = x / W * 24, v2 = y / H * 12;
    const h = n(u, v) + 0.18 * n2(u2, v2) - 0.09 - 0.25 * Math.pow(Math.abs(lat), 6);
    hmap[y * W + x] = h;
    let col;
    if (Math.abs(lat) > 0.86 + 0.06 * n2(u2, 1)) col = ice;
    else if (h > 0.52) col = lerp3(land, dry, clamp((n2(u2 / 3, v2 / 3) - 0.35) * 2.2 + Math.abs(lat) * 0.4));
    else if (h > 0.48) col = shelf;
    else col = sea;
    const k = 4 * (y * W + x); img.data[k] = col[0]; img.data[k + 1] = col[1]; img.data[k + 2] = col[2]; img.data[k + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  // o.real: NASA day map lit by the sun, city lights on the night side (o.lights [{at, v}]), real clouds, ocean glint
  // and an atmosphere rim; the arcs then join real cities (bright pixels of the night map)
  const real = !!o.real && IMG["assets/earth/day.jpg"];
  const mt = real ? realEarthMat(o) : new THREE.MeshLambertMaterial({ map: tex });
  const sph = new THREE.Mesh(new THREE.SphereGeometry(R, real ? 128 : 64, real ? 80 : 40), mt); g.add(sph);
  if (real) {
    const nc = document.createElement("canvas"); nc.width = W; nc.height = H;
    const nx = nc.getContext("2d"); nx.drawImage(IMG["assets/earth/night.jpg"], 0, 0, W, H);
    const nd = nx.getImageData(0, 0, W, H).data;
    for (let k = 0; k < W * H; k++) { const lum = (nd[k * 4] + nd[k * 4 + 1] - nd[k * 4 + 2] * 0.6) / 255; hmap[k] = 0.5 + (lum - 0.32); }
  }
  // network: o.arcs {count, seed, color, power: [{at, p}]} draws glowing links between land points with pulses running
  // along them; power is the share of links alive (0..1), so the network can go dark and come back
  const arcs = [];
  const toXYZ = (x, y, rr) => { const phi = x / W * 2 * Math.PI, th = y / H * Math.PI; return new THREE.Vector3(-rr * Math.cos(phi) * Math.sin(th), rr * Math.cos(th), rr * Math.sin(phi) * Math.sin(th)); };
  if (o.arcs) {
    const A = o.arcs, ra = rng(num(A.seed, 31)), NA = num(A.count, 36), col = A.color || "#7fd4ff";
    const pts = []; let guard = 0;
    while (pts.length < NA * 0.7 && guard++ < 20000) { const x = Math.floor(ra() * W), y = Math.floor(H * (0.18 + ra() * 0.6)); if (hmap[y * W + x] > 0.53) pts.push([x, y]); }
    for (const [x, y] of pts) { const d = glow(A.city || "#ffd27a", R * 0.07); d.position.copy(toXYZ(x, y, R * 1.004)); d.material.opacity = 0.9; sph.add(d); arcs.push({ dot: d, thr: ra() }); }
    for (let k = 0; k < NA && pts.length > 1; k++) {
      const a = pts[Math.floor(ra() * pts.length)], b = pts[Math.floor(ra() * pts.length)];
      const pa = toXYZ(a[0], a[1], 1), pb = toXYZ(b[0], b[1], 1), ang = pa.angleTo(pb);
      if (ang < 0.3 || ang > 1.5) { k--; if (++guard > 40000) break; continue; }
      const cps = [];
      for (let s = 0; s <= 40; s++) { const u = s / 40, q = new THREE.Vector3().copy(pa).lerp(pb, u).normalize(); cps.push(q.multiplyScalar(R * (1.006 + 0.13 * ang * Math.sin(Math.PI * u)))); }
      const curve = new THREE.CatmullRomCurve3(cps);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, R * 0.0035, 4, false), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending }));
      sph.add(tube);
      const pulse = glow("#ffffff", R * 0.05); sph.add(pulse);
      arcs.push({ tube, pulse, curve, thr: ra(), ph: ra(), sp: 0.25 + ra() * 0.35 });
    }
  }
  const powerKeys = ((o.arcs && o.arcs.power) || [{ at: 0, p: 1 }]).map((k) => ({ at: num(k.at, 0), p: num(k.p, 1) })).sort((a, b) => a.at - b.at);
  const powerAt = (t) => { let i = 0; while (i < powerKeys.length - 1 && t > powerKeys[i + 1].at) i++; const a = powerKeys[i], b = powerKeys[Math.min(i + 1, powerKeys.length - 1)]; return lerp(a.p, b.p, b === a ? 0 : clamp((t - a.at) / Math.max(1e-6, b.at - a.at))); };
  // clouds
  const cc = document.createElement("canvas"); cc.width = W; cc.height = H; const cx = cc.getContext("2d"), ci = cx.createImageData(W, H), n3 = vnoise(num(o.seed, 3) + 77, 10);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const a = clamp((n3(x / W * 10, y / H * 5, 6) - 0.5) * 3.2); const k = 4 * (y * W + x); ci.data[k] = ci.data[k + 1] = ci.data[k + 2] = 255; ci.data[k + 3] = Math.round(a * 170); }
  cx.putImageData(ci, 0, 0);
  const ctex = new THREE.CanvasTexture(cc);
  const clouds = new THREE.Mesh(new THREE.SphereGeometry(R * (real ? 1.008 : 1.015), real ? 96 : 48, real ? 64 : 32),
    real ? realCloudMat(o) : new THREE.MeshLambertMaterial({ map: ctex, transparent: true, depthWrite: false })); g.add(clouds);
  const halo = glow(o.halo || "#6fb1ff", R * (real ? 2.45 : 2.7)); halo.material.opacity = real ? 0.38 : 0.55; halo.material.depthWrite = false; g.add(halo);
  if (o.halo === false) halo.visible = false;
  // city lights on the night side are faked by a faint warm sprite on the far hemisphere: skipped for simplicity
  const p0 = vec(o.pos); g.position.set(p0[0], p0[1], p0[2]); g.userData.abs = true;
  const tint = (o.tint || []).map((k) => ({ at: num(k.at, 0), warm: num(k.warm, 0) })).sort((a, b) => a.at - b.at);
  const warmAt = (t) => { if (!tint.length) return 0; let i = 0; while (i < tint.length - 1 && t > tint[i + 1].at) i++; const a = tint[i], b = tint[Math.min(i + 1, tint.length - 1)]; return lerp(a.warm, b.warm, b === a ? 0 : easeInOut(clamp((t - a.at) / Math.max(1e-6, b.at - a.at)))); };
  const spin = num(o.spin, 0.02);
  // o.face_lon: the longitude that faces +z (towards a camera on the +z side) at t = 0
  let rot0 = 0;
  if (o.face_lon !== undefined) { const phi = 2 * Math.PI * (num(o.face_lon, 0) + 180) / 360; rot0 = Math.atan2(Math.cos(phi), Math.sin(phi)); }
  const lightKeys = (o.lights || [{ at: 0, v: 1 }]).map((k) => ({ at: num(k.at, 0), v: num(k.v, 1) })).sort((a, b) => a.at - b.at);
  const lightsAt = (t) => { let i = 0; while (i < lightKeys.length - 1 && t > lightKeys[i + 1].at) i++; const a = lightKeys[i], b = lightKeys[Math.min(i + 1, lightKeys.length - 1)]; return lerp(a.v, b.v, b === a ? 0 : clamp((t - a.at) / Math.max(1e-6, b.at - a.at))); };
  const SUN = new THREE.Vector3();
  g.userData.tick = (t) => {
    sph.rotation.y = rot0 + t * spin; clouds.rotation.y = rot0 + t * spin * 1.3; g.rotation.z = num(o.tilt, 23) * DEG;
    const w = warmAt(t);
    if (real) {
      const d = o.sun_dir || LIGHTS.sunDir || [60, 20, 40];
      SUN.set(d[0], d[1], d[2]).normalize();
      mt.uniforms.sunDir.value.copy(SUN); clouds.material.uniforms.sunDir.value.copy(SUN);
      mt.uniforms.nightK.value = lightsAt(t); mt.uniforms.warm.value = w; clouds.material.uniforms.k.value = num(o.clouds, 0.85) * (1 - w * 0.6);
    } else { mt.color.setRGB(1, 1 - w * 0.55, 1 - w * 0.8); clouds.material.opacity = 1 - w * 0.6; }
    halo.material.color.set(o.halo || "#6fb1ff").lerp(C2.set("#ff7a3a"), w);
    if (arcs.length) {
      const p = powerAt(t);
      for (const a of arcs) {
        const edge = Math.abs(a.thr - p) < 0.06, flick = edge ? (Math.sin(t * 47 + a.thr * 90) > 0 ? 1 : 0.15) : 1;
        const on = a.thr < p ? flick : (edge ? flick * 0.3 : 0);
        if (a.dot) { a.dot.material.opacity = 0.15 + 0.8 * on; continue; }
        a.tube.material.opacity = 0.03 + 0.75 * on;
        a.pulse.visible = on > 0.5; if (a.pulse.visible) a.pulse.position.copy(a.curve.getPointAt((t * a.sp + a.ph) % 1));
      }
    }
  };
  // ---- geography on the globe (all children of the sphere, so they turn with it):
  // o.lines [{pts: [[lat, lon], ...], color, width, reveal: [{at, p}]}]  a glowing line (a fault, a route)
  // o.pins [{id, lat, lon, h}]  invisible anchors that tags can follow (tag.follow = id)
  // o.ripples [{lat, lon, from, speed (deg/s), max (deg), color, width (deg)}]  a ring spreading over the surface
  const geo = (lat, lon, rr) => {
    const phi = ((lon + 180) / 360) * Math.PI * 2, th = (90 - lat) * DEG;
    return new THREE.Vector3(-rr * Math.cos(phi) * Math.sin(th), rr * Math.cos(th), rr * Math.sin(phi) * Math.sin(th));
  };
  const geoTicks = [];
  for (const L of o.lines || []) {
    const pts = [];
    const P = L.pts || [];
    for (let k = 0; k + 1 < P.length; k++) {
      const a = geo(P[k][0], P[k][1], 1), b = geo(P[k + 1][0], P[k + 1][1], 1);
      for (let j = 0; j < 12; j++) pts.push(a.clone().lerp(b, j / 12).normalize().multiplyScalar(R * 1.004));
    }
    if (P.length) pts.push(geo(P[P.length - 1][0], P[P.length - 1][1], R * 1.004));
    if (pts.length < 2) continue;
    const curve = new THREE.CatmullRomCurve3(pts);
    const tg = new THREE.TubeGeometry(curve, pts.length * 3, num(L.width, R * 0.006), 6, false);
    const lm = new T3.MeshBasicMaterial({ color: L.color || "#ff3b30", transparent: true, opacity: 0.95, toneMapped: false });
    const tube = new T3.Mesh(tg, lm); sph.add(tube);
    const glowM = new T3.MeshBasicMaterial({ color: L.color || "#ff3b30", transparent: true, opacity: 0.25, depthWrite: false, toneMapped: false });
    const halo2 = new T3.Mesh(new THREE.TubeGeometry(curve, pts.length * 3, num(L.width, R * 0.006) * 2.6, 6, false), glowM); sph.add(halo2);
    const keys = (L.reveal || [{ at: 0, p: 1 }]).map((k) => ({ at: num(k.at, 0), p: num(k.p, 1) })).sort((a, b) => a.at - b.at);
    const total = tg.index.count, total2 = halo2.geometry.index.count;
    geoTicks.push((t) => {
      let i = 0; while (i < keys.length - 1 && t > keys[i + 1].at) i++;
      const a = keys[i], b = keys[Math.min(i + 1, keys.length - 1)];
      const pr = b === a ? a.p : lerp(a.p, b.p, smooth(clamp((t - a.at) / Math.max(1e-6, b.at - a.at))));
      const n6 = (x) => Math.floor((x * pr) / 6) * 6;
      tg.setDrawRange(0, n6(total)); halo2.geometry.setDrawRange(0, n6(total2));
      tube.visible = halo2.visible = pr > 0.002;
      glowM.opacity = 0.18 + 0.12 * Math.sin(t * 6);
    });
  }
  for (const P of o.pins || []) {
    const h = new THREE.Object3D(); h.position.copy(geo(num(P.lat, 0), num(P.lon, 0), R * (1 + num(P.h, 0.01)))); sph.add(h);
    if (P.id !== undefined) FOLLOW.set(String(P.id), h);
  }
  for (const Rp of o.ripples || []) {
    const N = 160, src = geo(num(Rp.lat, 0), num(Rp.lon, 0), 1).normalize();
    const e1 = new THREE.Vector3(0, 1, 0).cross(src); if (e1.lengthSq() < 1e-6) e1.set(1, 0, 0); e1.normalize();
    const e2 = src.clone().cross(e1).normalize();
    const pos = new Float32Array(N * 2 * 3), idx = [];
    for (let k = 0; k < N; k++) { const a = k * 2, b = ((k + 1) % N) * 2; idx.push(a, a + 1, b, b, a + 1, b + 1); }
    const rg = new THREE.BufferGeometry(); rg.setAttribute("position", new THREE.BufferAttribute(pos, 3)); rg.setIndex(idx);
    const rm = new T3.MeshBasicMaterial({ color: Rp.color || "#7fe3ff", transparent: true, opacity: 0, side: T3.DoubleSide, depthWrite: false, toneMapped: false });
    const ring = new T3.Mesh(rg, rm); ring.frustumCulled = false; sph.add(ring);
    const from = num(Rp.from, 0), speed = num(Rp.speed, 8), maxA = num(Rp.max, 90), wd = num(Rp.width, 1.6) * DEG;
    const V = new THREE.Vector3();
    geoTicks.push((t) => {
      const ang = (t - from) * speed * DEG;
      ring.visible = t >= from && ang < maxA * DEG;
      if (!ring.visible) return;
      for (let k = 0; k < N; k++) {
        const ph = (k / N) * Math.PI * 2;
        for (let j = 0; j < 2; j++) {
          const th = Math.max(0.001, ang - j * wd);
          V.copy(src).multiplyScalar(Math.cos(th)).addScaledVector(e1, Math.sin(th) * Math.cos(ph)).addScaledVector(e2, Math.sin(th) * Math.sin(ph)).multiplyScalar(R * 1.005);
          pos[(k * 2 + j) * 3] = V.x; pos[(k * 2 + j) * 3 + 1] = V.y; pos[(k * 2 + j) * 3 + 2] = V.z;
        }
      }
      rg.attributes.position.needsUpdate = true;
      rm.opacity = 0.85 * clamp((t - from) / 0.4) * (1 - 0.6 * (ang / (maxA * DEG)));
    });
  }
  if (geoTicks.length) { const base = g.userData.tick; g.userData.tick = (t, cp) => { base(t, cp); for (const f of geoTicks) f(t); }; }
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};
function lerp3(a, b, u) { return [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)]; }

// towers: a modern skyline scattered over o.area; windows lit by o.lit (0..1); o.rise [{at, s}] scales the height over time
KIT.towers = (o) => {
  const r = rng(num(o.seed, 12)), area = o.area || [-60, -60, 60, 60], N = num(o.count, 60), g = new THREE.Group();
  const cs = o.colors || ["#3a4652", "#2d3741", "#4b5867", "#5a6673", "#232b33"];
  const cv = document.createElement("canvas"); cv.width = 64; cv.height = 128; const cx = cv.getContext("2d");
  cx.fillStyle = "#11161c"; cx.fillRect(0, 0, 64, 128);
  const lit = num(o.lit, 0.6), rr = rng(num(o.seed, 12) + 1);
  for (let y = 4; y < 128; y += 8) for (let x = 4; x < 64; x += 8) { cx.fillStyle = rr() < lit ? (rr() < 0.5 ? "#ffe9a8" : "#cfe2ff") : "#1a2029"; cx.fillRect(x, y, 4, 5); }
  const tex = new THREE.CanvasTexture(cv); tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  const items = [];
  for (let k = 0; k < N; k++) {
    const w = 3 + r() * 5, d = 3 + r() * 5, h = (6 + Math.pow(r(), 2.2) * 60) * num(o.scale, 1);
    const m = new THREE.MeshLambertMaterial({ color: cs[Math.floor(r() * cs.length)], map: tex, emissive: "#ffe0a0", emissiveMap: tex, emissiveIntensity: num(o.glow, 0.9) });
    const t = tex.clone(); t.needsUpdate = true; t.repeat.set(Math.max(1, Math.round(w / 3)), Math.max(1, Math.round(h / 6))); m.map = t; m.emissiveMap = t;
    const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); b.position.set(lerp(area[0], area[2], r()), h / 2, lerp(area[1], area[3], r()));
    b.userData.h = h; g.add(b); items.push(b);
    const roof = box(w + 0.2, 0.3, d + 0.2, mat("#1b2129"), b.position.x, h + 0.15, b.position.z); roof.userData.h = h; g.add(roof); items.push(roof);
    if (o.neon && r() < num(o.neon_share, 0.45)) {   // a neon strip around the top of some towers
      const nc = o.neon[Math.floor(r() * o.neon.length)], nm = new THREE.MeshBasicMaterial({ color: nc, toneMapped: false });
      const strip = new THREE.Group(); strip.position.set(b.position.x, h - 0.6, b.position.z); strip.userData.h = h - 0.6;
      strip.add(box(w + 0.12, 0.22, 0.06, nm, 0, 0, d / 2 + 0.03)); strip.add(box(w + 0.12, 0.22, 0.06, nm, 0, 0, -d / 2 - 0.03));
      strip.add(box(0.06, 0.22, d + 0.12, nm, w / 2 + 0.03, 0, 0)); strip.add(box(0.06, 0.22, d + 0.12, nm, -w / 2 - 0.03, 0, 0));
      g.add(strip); items.push(strip);
    }
  }
  g.userData.abs = true;
  const flk = keyed(o.flicker, "f", 0);
  const rise = (o.rise || []).map((k) => ({ at: num(k.at, 0), s: num(k.s, 1) })).sort((a, b) => a.at - b.at);
  g.userData.tick = (t) => {
    if (o.flicker) {   // o.flicker [{at, f}]: 0 steady, 1 lights stuttering and dimming (a grid under strain)
      const f = flk(t), base = num(o.glow, 0.9);
      items.forEach((m, k) => { if (m.material && m.material.emissiveIntensity !== undefined && m.material.emissiveMap) m.material.emissiveIntensity = base * (1 - f * (0.35 + 0.65 * (Math.sin(t * 13 + k * 7.1) > 0.4 ? 1 : 0.2))); });
    }
    if (!rise.length) return;
    let i = 0; while (i < rise.length - 1 && t > rise[i + 1].at) i++;
    const a = rise[i], b = rise[Math.min(i + 1, rise.length - 1)];
    const s = lerp(a.s, b.s, b === a ? 0 : easeInOut(clamp((t - a.at) / Math.max(1e-6, b.at - a.at))));
    for (const m of items) { if (m.geometry && m.geometry.type === "BoxGeometry" && m.userData.h) { const isRoof = m.geometry.parameters.height < 0.5; if (isRoof) m.position.y = m.userData.h * s + 0.15; else { m.scale.y = s; m.position.y = m.userData.h * s / 2; } } }
  };
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};

// crowd: up to o.count simple figures over o.area; o.n [{at, n}] sets how many stand there over time (the rest are hidden),
// so a crowd can fill a square as the story goes on. Figures shuffle on the spot.
KIT.crowd = (o) => {
  const r = rng(num(o.seed, 15)), area = o.area || [-20, -20, 20, 20], N = num(o.count, 2000), s = num(o.scale, 1);
  const g = new THREE.Group();
  const bodyG = new THREE.CylinderGeometry(0.16 * s, 0.22 * s, 0.95 * s, 6); bodyG.translate(0, 0.48 * s, 0);
  const headG = new THREE.SphereGeometry(0.14 * s, 7, 6); headG.translate(0, 1.1 * s, 0);
  const bodies = new THREE.InstancedMesh(bodyG, new THREE.MeshLambertMaterial({ color: "#ffffff" }), N);
  const heads = new THREE.InstancedMesh(headG, new THREE.MeshLambertMaterial({ color: "#ffffff" }), N);
  bodies.frustumCulled = heads.frustumCulled = false;
  const cloths = (o.cloths || ["#d9534f", "#3b6fb6", "#e3c25a", "#4a9a6a", "#f0ece4", "#2f2f35", "#b07bc9", "#e08a4a"]).map((c) => new THREE.Color(c));
  const skins = ["#8a5a3a", "#c89a72", "#5b3a26", "#e8c3a0", "#a9754f"].map((c) => new THREE.Color(c));
  const P = []; const cw = num(area[2] - area[0], 40), ch = num(area[3] - area[1], 40);
  // jittered grid so dense crowds pack without overlapping
  const cols = Math.ceil(Math.sqrt(N * cw / ch)), rows = Math.ceil(N / cols), order = [];
  for (let k = 0; k < cols * rows; k++) order.push(k);
  for (let k = order.length - 1; k > 0; k--) { const j = Math.floor(r() * (k + 1)); [order[k], order[j]] = [order[j], order[k]]; }
  for (let k = 0; k < N; k++) {
    const q = order[k], i = q % cols, j = Math.floor(q / cols);
    P.push({ x: area[0] + (i + 0.3 + r() * 0.4) / cols * cw, z: area[1] + (j + 0.3 + r() * 0.4) / rows * ch, ry: r() * 6.283, ph: r() * 6.283 });
    bodies.setColorAt(k, cloths[Math.floor(r() * cloths.length)]); heads.setColorAt(k, skins[Math.floor(r() * skins.length)]);
  }
  g.add(bodies); g.add(heads); g.userData.abs = true;
  const nk = (o.n || [{ at: 0, n: N }]).map((k) => ({ at: num(k.at, 0), n: num(k.n, N) })).sort((a, b) => a.at - b.at);
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), V = new THREE.Vector3(), E = new THREE.Euler();
  g.userData.tick = (t) => {
    let i = 0; while (i < nk.length - 1 && t > nk[i + 1].at) i++;
    const a = nk[i], b = nk[Math.min(i + 1, nk.length - 1)];
    const n = Math.round(lerp(a.n, b.n, b === a ? 0 : clamp((t - a.at) / Math.max(1e-6, b.at - a.at))));
    for (let k = 0; k < N; k++) {
      const p = P[k], on = k < n, sc = on ? 1 : 1e-4;
      V.set(p.x, num(o.y, 0) + (on ? Math.abs(Math.sin(t * 2.1 + p.ph)) * 0.03 : 0), p.z); E.set(0, p.ry + Math.sin(t * 0.7 + p.ph) * 0.25, 0); Q.setFromEuler(E); S.set(sc, sc, sc);
      M.compose(V, Q, S); bodies.setMatrixAt(k, M); heads.setMatrixAt(k, M);
    }
    bodies.instanceMatrix.needsUpdate = heads.instanceMatrix.needsUpdate = true;
  };
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};
for (const k of ["stars", "earth", "towers", "crowd", "racks"]) FLIGHT_KIT.add(k);

// ---------------- rocket kit: Starship and Super Heavy, the launch tower with its catch arms, a launch mount, the
// launch plume, Starlink satellites. Units are metres. A rocket's nose points along local +z (like the airliner), its
// heat-shielded belly faces local -y, its flaps stick out along +-x: on a track, pitch 90 stands it upright and pitch 0
// lays it belly-down for the belly-flop fall.
function keyed(list, field, dflt) {
  const ks = (list || []).map((k) => ({ at: num(k.at, 0), v: num(k[field], dflt) })).sort((a, b) => a.at - b.at);
  return (t) => {
    if (!ks.length) return dflt;
    let i = 0; while (i < ks.length - 1 && t > ks[i + 1].at) i++;
    const a = ks[i], b = ks[Math.min(i + 1, ks.length - 1)];
    return lerp(a.v, b.v, b === a ? 0 : easeInOut(clamp((t - a.at) / Math.max(1e-6, b.at - a.at))));
  };
}
let TILE_TEX = null;
function tilesTex() {
  if (TILE_TEX) return TILE_TEX;
  const c = document.createElement("canvas"); c.width = c.height = 256; const x = c.getContext("2d"), r = rng(91);
  x.fillStyle = "#0d0e10"; x.fillRect(0, 0, 256, 256);
  for (let j = 0; j < 16; j++) for (let i = 0; i < 17; i++) {
    const v = 26 + Math.floor(r() * 18); x.fillStyle = `rgb(${v},${v},${v + 3})`;
    x.fillRect(i * 16 + (j % 2) * 8 - 8 + 1, j * 16 + 1, 14, 14);
  }
  TILE_TEX = new THREE.CanvasTexture(c); TILE_TEX.wrapS = TILE_TEX.wrapT = THREE.RepeatWrapping;
  return TILE_TEX;
}
function steelMat() { return new THREE.MeshPhongMaterial({ color: "#c3c8cf", specular: "#e2e6ec", shininess: 55 }); }

// a rocket plume along -z from z0: an outer cone, a bright core, a glow at the nozzles
function makeFlame(R, len, z0) {
  const g = new THREE.Group();
  const mk = (rTip, rBase, l, color, op) => {
    const geo = new THREE.CylinderGeometry(rTip, rBase, l, 24, 1, true); geo.rotateX(-Math.PI / 2); geo.translate(0, 0, z0 - l / 2);
    const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: op, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide }));
    g.add(m); return m;
  };
  const outer = mk(R * 1.6, R, len, "#ff9a3c", 0.55), core = mk(R * 0.35, R * 0.8, len * 0.55, "#fff1c8", 0.9);
  const glw = glow("#ffd59a", R * 5); glw.position.z = z0 - R * 0.6; g.add(glw);
  const set = (b, t) => {
    g.visible = b > 0.01; if (!g.visible) return;
    const fl = 0.9 + 0.1 * Math.sin(t * 53) * Math.sin(t * 17.3);
    g.scale.set(1, 1, Math.max(0.05, b * fl));
    outer.material.opacity = 0.55 * Math.min(1, b * 1.5); core.material.opacity = 0.9 * Math.min(1, b * 1.5); glw.material.opacity = Math.min(1, b * 1.5);
  };
  return { group: g, set };
}

// o.kind "ship" (52 m, six engines, flaps, heat shield, catch pins) or "booster" (71 m, 33 engines, grid fins);
// o.burn [{at, b}] engine thrust 0..1; o.plasma [{at, p}] re-entry glow 0..1; o.flame scales the plume.
KIT.starship = (o) => {
  const g = new THREE.Group(), R = 4.5, ship = (o.kind || "ship") === "ship", L = ship ? 52 : 71;
  const st = steelMat(), dark = mat("#2a2c30"), eng = mat("#3a3c42");
  const bodyLen = ship ? L - 13 : L;
  const body = new THREE.Mesh(new THREE.CylinderGeometry(R, R, bodyLen, 48, 1, false), st);
  body.rotation.x = Math.PI / 2; body.position.z = -L / 2 + bodyLen / 2; g.add(body);
  // weld rings
  for (let k = 1; k < bodyLen / 4; k++) { const ring = new THREE.Mesh(new THREE.TorusGeometry(R * 1.002, 0.04, 4, 48), mat("#9da3ab")); ring.position.z = -L / 2 + k * 4; g.add(ring); }
  const tiles = new THREE.MeshLambertMaterial({ map: tilesTex() });
  if (ship) {
    const pts = []; for (let k = 0; k <= 16; k++) { const u = k / 16; pts.push(new THREE.Vector2(R * Math.sqrt(1 - u * u * 0.98) * (1 - 0.15 * u), u * 13)); }
    const nose = new THREE.Mesh(new THREE.LatheGeometry(pts, 48), st); nose.rotation.x = Math.PI / 2; nose.position.z = -L / 2 + bodyLen; g.add(nose);
    // heat shield on the belly half: hull and nose
    const tex = tilesTex().clone(); tex.needsUpdate = true; tex.repeat.set(6, bodyLen / 3);
    const shield = new THREE.Mesh(new THREE.CylinderGeometry(R * 1.012, R * 1.012, bodyLen, 48, 1, true, -Math.PI * 0.55, Math.PI * 1.1), new THREE.MeshLambertMaterial({ map: tex }));
    shield.rotation.x = Math.PI / 2; shield.position.z = body.position.z; g.add(shield);
    const npts = pts.map((v) => new THREE.Vector2(v.x * 1.012, v.y));
    const nshield = new THREE.Mesh(new THREE.LatheGeometry(npts, 48, -Math.PI * 0.55, Math.PI * 1.1), tiles); nshield.rotation.x = Math.PI / 2; nshield.position.z = nose.position.z; g.add(nshield);
    // flaps: steel on top, tiled underneath
    for (const sx of [-1, 1]) {
      for (const [zc, span, len] of [[-L / 2 + 9, 6.2, 12], [L / 2 - 12, 3.6, 7]]) {
        g.add(box(span, 0.45, len, st, sx * (R + span / 2 - 0.3), -0.6, zc));
        g.add(box(span, 0.12, len, dark, sx * (R + span / 2 - 0.3), -0.88, zc));
      }
      g.add(box(0.7, 0.7, 0.5, mat("#8b9097"), sx * (R + 0.35), 0, L / 2 - 14));   // catch pin
    }
    for (const [rr, n, br, ph] of [[1.5, 3, 0.75, 0], [3.0, 3, 1.25, Math.PI / 3]]) for (let k = 0; k < n; k++) {
      const a = ph + k * 2 * Math.PI / n, h = br * 2.2;
      const bell = new THREE.Mesh(new THREE.CylinderGeometry(br * 0.35, br, h, 16, 1, true), new THREE.MeshLambertMaterial({ color: "#3a3c42", side: THREE.DoubleSide }));
      bell.rotation.x = Math.PI / 2; bell.position.set(Math.cos(a) * rr, Math.sin(a) * rr, -L / 2 - h / 2 + 0.2); g.add(bell);
    }
  } else {
    // hot-staging ring and cap, grid fins, engines
    const ring = new THREE.Mesh(new THREE.CylinderGeometry(R * 1.01, R * 1.01, 3.2, 48, 1, false), mat("#34373c"));
    ring.rotation.x = Math.PI / 2; ring.position.z = L / 2 - 1.6; g.add(ring);
    for (let k = 0; k < 24; k++) { const a = k * Math.PI / 12; g.add(box(0.5, 0.5, 2.4, mat("#15171a"), Math.cos(a) * R * 1.02, Math.sin(a) * R * 1.02, L / 2 - 1.6)); }
    const cap = new THREE.Mesh(new THREE.CircleGeometry(R, 40), mat("#5d6168")); cap.position.z = L / 2 + 0.01; g.add(cap);
    for (let k = 0; k < 3; k++) {
      const a = Math.PI / 2 + k * 2 * Math.PI / 3, fin = new THREE.Group();
      fin.add(box(4.2, 0.6, 5.2, mat("#4a4e55"), 0, 0, 0));
      for (let q = -1; q <= 1; q++) fin.add(box(4.3, 0.65, 0.18, mat("#2a2c30"), 0, 0, q * 1.6));
      fin.position.set(Math.cos(a) * (R + 2.1), Math.sin(a) * (R + 2.1), L / 2 - 6); fin.rotation.z = a; g.add(fin);
    }
    for (const [rr, n, br] of [[0, 1, 0.65], [1.6, 2, 0.65], [2.75, 10, 0.6], [3.95, 20, 0.5]]) for (let k = 0; k < n; k++) {
      const a = k * 2 * Math.PI / n + (rr > 3 ? 0.1 : 0), h = br * 2;
      const bell = new THREE.Mesh(new THREE.CylinderGeometry(br * 0.4, br, h, 12, 1, true), new THREE.MeshLambertMaterial({ color: "#3a3c42", side: THREE.DoubleSide }));
      bell.rotation.x = Math.PI / 2; bell.position.set(Math.cos(a) * rr, Math.sin(a) * rr, -L / 2 - h / 2 + 0.2); g.add(bell);
    }
  }
  const fs = num(o.flame, 1);
  const flame = makeFlame(ship ? 3.6 * fs : 4.6 * fs, (ship ? 30 : 55) * fs, -L / 2 - (ship ? 2 : 1.2)); g.add(flame.group);
  // plasma: glowing sheath under the belly, streaming up and back
  const pl = new THREE.Group(); g.add(pl);
  const pr = rng(7), PS = [];
  for (let k = 0; k < 26; k++) {
    const s = glow(k % 3 ? "#ff7a3c" : "#ff4fa0", R * (2.2 + pr() * 2.4));
    const base = new THREE.Vector3((pr() - 0.5) * R * 2.2, -R * (1.1 + pr() * 0.9), -L / 2 + pr() * L);
    pl.add(s); PS.push({ s, base, ph: pr() * 6.283, up: pr() });
  }
  for (let k = 0; k < 18; k++) {
    const s = glow("#ff8a50", R * (3 + k * 0.5)); const base = new THREE.Vector3((pr() - 0.5) * R * 3, R * (1 + k * 1.7), -L / 2 + pr() * L);
    pl.add(s); PS.push({ s, base, ph: pr() * 6.283, up: 1 - k / 18, trail: true });
  }
  const plight = new THREE.PointLight("#ff7a3c", 0, 120, 1.5); plight.position.set(0, -R * 2, 0); g.add(plight);
  if (o.marker) { const mk = glow(o.marker, num(o.marker_size, 30)); g.add(mk); }
  g.scale.setScalar(num(o.scale, 1));
  const burn = keyed(o.burn, "b", 0), plasma = keyed(o.plasma, "p", 0);
  g.userData.tick = (t) => {
    flame.set(burn(t), t);
    const p = plasma(t); pl.visible = p > 0.01; plight.intensity = p * 2600;
    if (pl.visible) PS.forEach((q) => {
      const fl = 0.75 + 0.25 * Math.sin(t * 19 + q.ph);
      q.s.position.copy(q.base); if (!q.trail) q.s.position.y += Math.sin(t * 7 + q.ph) * 0.4;
      q.s.material.opacity = p * fl * (q.trail ? 0.35 * q.up : 0.85);
    });
  };
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};

// tower: a lattice tower H m tall (base at o.pos), a carriage with two catch arms ("chopsticks") reaching out along
// local +z from its front face. o.arms [{at, y, open}] sets the carriage height and how far each arm swings out (deg).
// A rocket caught by the arms sits at tower-local (0, ., S/2 + 22).
KIT.tower = (o) => {
  const g = new THREE.Group(), H = num(o.h, 150), S = 14;
  const lc = document.createElement("canvas"); lc.width = 128; lc.height = 128; const lx = lc.getContext("2d");
  lx.clearRect(0, 0, 128, 128); lx.strokeStyle = "#5c6067"; lx.lineWidth = 9; lx.strokeRect(4, 4, 120, 120);
  lx.lineWidth = 6; lx.beginPath(); lx.moveTo(6, 6); lx.lineTo(122, 122); lx.moveTo(122, 6); lx.lineTo(6, 122); lx.stroke();
  const lt = new THREE.CanvasTexture(lc); lt.wrapS = lt.wrapT = THREE.RepeatWrapping; lt.repeat.set(1, H / S);
  const lm = new THREE.MeshLambertMaterial({ map: lt, transparent: true, alphaTest: 0.4, side: THREE.DoubleSide });
  for (const [x, z, ry] of [[0, S / 2, 0], [0, -S / 2, 0], [S / 2, 0, Math.PI / 2], [-S / 2, 0, Math.PI / 2]]) {
    const f = new THREE.Mesh(new THREE.PlaneGeometry(S, H), lm); f.position.set(x, H / 2, z); f.rotation.y = ry; g.add(f);
  }
  const col = mat("#4b4f56");
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(box(1.4, H, 1.4, col, sx * S / 2, H / 2, sz * S / 2));
  g.add(box(S + 3, 2.5, S + 3, col, 0, H + 1.25, 0));
  g.add(box(2, 9, 2, mat("#7b8088"), 0, H + 6.5, 0));
  const beacon = glow("#ff3b2a", 3); beacon.position.set(0, H + 11.5, 0); g.add(beacon);
  // carriage and arms
  const car = new THREE.Group(); g.add(car);
  car.add(box(S + 3, 7, 3, mat("#3d4147"), 0, 0, S / 2 + 1.5));
  const arm = (sx) => {
    const piv = new THREE.Group(); piv.position.set(sx * (S / 2 - 0.5), 0, S / 2 + 2.5);
    const a = new THREE.Group();
    a.add(box(3, 4, 42, mat("#565b62"), 0, 0, 21));
    a.add(box(3.2, 0.5, 42, mat("#2f3237"), 0, 2.2, 21));
    for (let k = 0; k < 7; k++) a.add(box(3.25, 3.6, 0.35, mat("#3a3e44"), 0, 0, 3 + k * 6));
    a.add(box(1.6, 1.0, 6, mat("#c8a23a"), -sx * 1.4, 1.6, 26));   // the catch rail the pins land on
    piv.add(a); car.add(piv); return piv;
  };
  const L = arm(-1), Rr = arm(1);
  const ay = keyed(o.arms, "y", 100), op = keyed(o.arms, "open", 0);
  const p0 = vec(o.pos); g.position.set(p0[0], p0[1], p0[2]); g.rotation.y = num(o.heading, 0) * DEG; g.userData.abs = true;
  g.userData.tick = (t) => { car.position.y = ay(t); L.rotation.y = -op(t) * DEG; Rr.rotation.y = op(t) * DEG; beacon.material.opacity = 0.4 + 0.6 * (Math.sin(t * 3) > 0 ? 1 : 0); };
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};

// launch mount: a ring table on legs (o.h tall) with a flame trench, centred at o.pos
KIT.mount = (o) => {
  const g = new THREE.Group(), H = num(o.h, 20), m = mat("#5b5f66");
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(7.5, 7.5, 3, 40, 1, true), new THREE.MeshLambertMaterial({ color: "#5b5f66", side: THREE.DoubleSide }));
  ring.position.y = H - 1.5; g.add(ring);
  const top = new THREE.Mesh(new THREE.RingGeometry(4.6, 7.6, 40), new THREE.MeshLambertMaterial({ color: "#6a6e75", side: THREE.DoubleSide })); top.rotation.x = -Math.PI / 2; top.position.y = H; g.add(top);
  for (let k = 0; k < 6; k++) { const a = k * Math.PI / 3; g.add(box(1.6, H, 1.6, m, Math.cos(a) * 7, H / 2, Math.sin(a) * 7)); }
  g.add(box(26, 0.3, 26, mat("#4a4d52"), 0, 0.15, 0));
  const p0 = vec(o.pos); g.position.set(p0[0], p0[1], p0[2]); g.userData.abs = true;
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};

// plume: billowing launch clouds spreading out over the ground from o.pos, from o.at for o.dur seconds
KIT.plume = (o) => {
  const g = new THREE.Group(), r = rng(num(o.seed, 61)), N = num(o.count, 160), at = num(o.at, 0), dur = num(o.dur, 12), sz = num(o.size, 1);
  const puffs = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), new THREE.MeshLambertMaterial({ color: o.color || "#e4e1da" }), N);
  puffs.frustumCulled = false; g.add(puffs);
  const P = []; for (let k = 0; k < N; k++) P.push({ a: r() * 6.283, sp: (10 + r() * 26) * sz, lift: (1 + r() * 6) * sz, s: (5 + r() * 7) * sz, d: r() * 1.2 });
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), V = new THREE.Vector3();
  const p0 = vec(o.pos); g.position.set(p0[0], p0[1], p0[2]); g.userData.abs = true;
  g.userData.tick = (t) => {
    const d = t - at; g.visible = d > 0; if (!g.visible) return;
    P.forEach((p, k) => {
      const age = Math.max(0, d - p.d), u = 1 - Math.exp(-age / 3.5);
      const rad = p.sp * u * 3, sc = age > 0 ? p.s * (0.4 + 1.6 * u) : 1e-3;
      V.set(Math.cos(p.a) * rad, sc * 0.6 + p.lift * u * 3, Math.sin(p.a) * rad); S.set(sc, sc * 0.8, sc);
      M.compose(V, Q, S); puffs.setMatrixAt(k, M);
    });
    puffs.instanceMatrix.needsUpdate = true;
  };
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};

// starlink: a flat satellite bus with its folded solar array (moves along o.track)
KIT.starlink = () => {
  const g = new THREE.Group();
  g.add(box(2.6, 0.35, 5.2, mat("#2b2f36")));
  g.add(box(2.2, 0.08, 4.6, mat("#1d3566"), 0, 0.22, 0));
  g.add(box(2.7, 0.06, 0.12, mat("#c9cdd3"), 0, 0.2, 2.5));
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};
for (const k of ["starship", "tower", "mount", "plume", "starlink"]) FLIGHT_KIT.add(k);

// ---------------- ocean-liner kit (metres): a 1950s liner with a black hull, white superstructure and two red, white
// and blue funnels; bow along local +z, waterline at local y = 0 (sink it by moving the track down and rolling it).
// Keyed options: o.rust [{at, r}] ages the paint, o.growth [{at, g}] covers it in reef life, o.lift [{at, y}] lifts the
// funnels and masts off (gone above 50), o.holes [{at, h}] opens the flooding holes in the decks, o.ports [{at, p}]
// empties the portholes, o.lit [{at, l}] lights the windows, o.wake [{at, w}] the bow wave and wake, o.lights [{at, l}]
// the anchor lights. o.funnels false builds it without funnels or masts.
KIT.liner = (o) => {
  const g = new THREE.Group(), L = num(o.length, 302), B = num(o.beam, 31), r = rng(num(o.seed, 52));
  const plan = new THREE.Shape();
  plan.moveTo(-B / 2, -L / 2 + 14); plan.quadraticCurveTo(-B / 2, -L / 2, 0, -L / 2); plan.quadraticCurveTo(B / 2, -L / 2, B / 2, -L / 2 + 14);
  plan.lineTo(B / 2, L / 2 - 75); plan.quadraticCurveTo(B / 2, L / 2 - 22, 0, L / 2); plan.quadraticCurveTo(-B / 2, L / 2 - 22, -B / 2, L / 2 - 75); plan.closePath();
  const lam = (c) => new THREE.MeshLambertMaterial({ color: c });
  const M = { hull: lam("#16181b"), boot: lam("#9e2a22"), white: lam("#eceae4"), deck: new THREE.MeshLambertMaterial({ color: "#a78b64", side: THREE.DoubleSide }),
    blue: lam("#1f3a7a"), red: lam("#c3272b"), fwhite: lam("#f2f2ee"), dark: lam("#1d2328"), port: lam("#7d8e9a"), win: lam("#2a3238") };
  const BASE = Object.fromEntries(Object.entries(M).map(([k, m]) => [k, m.color.clone()]));
  const hull = new THREE.Mesh(new THREE.ExtrudeGeometry(plan, { depth: 22, bevelEnabled: false, curveSegments: 20 }), M.hull);
  hull.rotation.x = Math.PI / 2; hull.position.y = 12; g.add(hull);
  const boot = new THREE.Mesh(new THREE.ExtrudeGeometry(plan, { depth: 11, bevelEnabled: false, curveSegments: 20 }), M.boot);
  boot.rotation.x = Math.PI / 2; boot.position.y = 1; boot.scale.set(1.006, 1.002, 1); g.add(boot);
  const deck = new THREE.Mesh(new THREE.ShapeGeometry(plan, 20), M.deck); deck.rotation.x = Math.PI / 2; deck.position.y = 12.03; g.add(deck);
  // portholes along the straight run of the hull
  const ports = []; for (let row = 0; row < 2; row++) for (let z = -L / 2 + 22; z < L / 2 - 80; z += 2.6) for (const sx of [-1, 1]) ports.push([sx * (B / 2 + 0.06), 4.5 + row * 3.6, z]);
  const pm = new THREE.InstancedMesh(new THREE.BoxGeometry(0.12, 0.9, 0.9), M.port, ports.length); const PM = new THREE.Matrix4();
  ports.forEach(([x, y, z], k) => { PM.makeTranslation(x, y, z); pm.setMatrixAt(k, PM); }); g.add(pm);
  // superstructure tiers with window bands, and the bridge at the front of the second tier
  const tier = (w, h, l, y, z) => { g.add(box(w, h, l, M.white, 0, y + h / 2, z)); for (const sx of [-1, 1]) g.add(box(0.1, h * 0.3, l * 0.96, M.win, sx * (w / 2 + 0.03), y + h * 0.55, z)); };
  tier(B - 3, 6, 196, 12, 4); tier(B - 7, 5, 170, 18, 11); tier(B - 12, 4.5, 104, 23, 12);
  g.add(box(B - 4, 4.2, 10, M.white, 0, 25.1, 91)); g.add(box(B - 4.2, 1.3, 0.2, M.win, 0, 25.7, 96.05));
  for (const sx of [-1, 1]) g.add(box(2.5, 0.5, 4, M.white, sx * (B / 2 - 0.5), 26.9, 93));   // bridge wings
  // the stripped-off parts: funnels (blue base, white band, red top, side fins) and masts
  const tops = new THREE.Group(); g.add(tops);
  if (o.funnels !== false) {
    for (const fz of [40, -22]) {
      const f = new THREE.Group(); f.position.set(0, 27.5, fz); f.scale.set(0.62, 1, 1);
      const seg = (h, y, m, r0, r1) => { const c = new THREE.Mesh(new THREE.CylinderGeometry(r1, r0, h, 36), m); c.position.y = y + h / 2; f.add(c); };
      seg(9, 0, M.blue, 6.4, 6.1); seg(2.6, 9, M.fwhite, 6.1, 6.0); seg(6.2, 11.6, M.red, 6.0, 5.8);
      const cap = new THREE.Mesh(new THREE.CircleGeometry(5.8, 36), M.dark); cap.rotation.x = -Math.PI / 2; cap.position.y = 17.82; f.add(cap);
      tops.add(f);
      for (const sx of [-1, 1]) tops.add(box(3.4, 1.0, 9, M.red, sx * 5.3, 27.5 + 16.5, fz - 1));
    }
    const mast = (x, y, z, h) => { const m = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.55, h, 8), M.white); m.position.set(x, y + h / 2, z); tops.add(m); };
    mast(0, 12, 116, 24); mast(0, 27.3, 90, 12); mast(0, 23, -60, 14);
    tops.add(box(10, 0.5, 0.5, M.white, 0, 33, 116)); tops.add(box(7, 0.4, 0.4, M.white, 0, 37.5, 90));
  }
  for (const [z, w] of [[126, 6], [134, 4], [-118, 6], [-128, 5]]) g.add(box(w, 2, 3, M.dark, 0, 13, z));
  // flooding holes in the decks
  const holes = new THREE.Group(); g.add(holes);
  const holeMat = new THREE.MeshBasicMaterial({ color: "#050505" });
  for (const [x, y, z] of [[-4, 27.56, 0], [4, 27.56, 22], [-3, 27.56, 55], [3, 27.56, -32], [-5, 23.06, -66], [5, 23.06, 78], [-6, 18.06, 96], [6, 18.06, -86], [0, 12.08, 120], [3, 12.08, 140], [0, 12.08, -110], [-6, 12.08, -125]])
    holes.add(box(3.2, 0.06, 3.2, holeMat, x, y, z));
  // reef growth: lumps of coral and sponge on the decks and the hull
  const NG = 560, gm = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 0), new THREE.MeshLambertMaterial({ color: "#ffffff" }), NG);
  gm.frustumCulled = false; g.add(gm);
  const GP = [], gcol = ["#7a5b8c", "#c07a3a", "#6b7a3a", "#a14d5a", "#8a8f5a", "#d1a14a"].map((c) => new THREE.Color(c));
  const surf = [[B - 7, 23, 170, 11], [B - 12, 27.5, 104, 12], [B - 3, 18, 196, 4], [B * 0.4, 12.05, 40, 122], [B - 6, 12.05, 44, -118]];
  for (let k = 0; k < NG; k++) {
    let x, y, z;
    if (k < NG * 0.7) { const t = surf[Math.floor(r() * surf.length)]; x = (r() - 0.5) * t[0]; y = t[1]; z = t[3] + (r() - 0.5) * t[2]; }
    else { const sx = r() < 0.5 ? -1 : 1; x = sx * (B / 2 + 0.2); y = -8 + r() * 18; z = -130 + r() * 200; }
    GP.push({ x, y, z, s: 0.35 + r() * 1.1, th: r() }); gm.setColorAt(k, gcol[Math.floor(r() * gcol.length)]);
  }
  // bow wave and wake (children: only for a liner that is not rolling)
  const foamTex = (() => { const c = document.createElement("canvas"); c.width = 64; c.height = 256; const x = c.getContext("2d"), rr = rng(7);
    for (let k = 0; k < 900; k++) { const v = rr(); x.fillStyle = `rgba(255,255,255,${0.25 + 0.6 * rr()})`; x.beginPath(); x.arc(rr() * 64, v * 256, 1 + rr() * 3, 0, 6.283); x.fill(); }
    const tx = new THREE.CanvasTexture(c); tx.wrapS = tx.wrapT = THREE.RepeatWrapping; return tx; })();
  const fm = new THREE.MeshBasicMaterial({ color: "#eef4f7", map: foamTex, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide });
  const wakeShape = planShape([[-B / 2 - 1, -L / 2 + 10], [B / 2 + 1, -L / 2 + 10], [B * 1.2, -L / 2 - 380], [-B * 1.2, -L / 2 - 380]]);
  const wake = new THREE.Mesh(new THREE.ShapeGeometry(wakeShape), fm); wake.rotation.x = Math.PI / 2; wake.position.y = 0.8; g.add(wake);
  for (const sx of [-1, 1]) {
    const bw = new THREE.Mesh(new THREE.ShapeGeometry(planShape([[0, L / 2 - 2], [sx * (B / 2 + 1.5), L / 2 - 40], [sx * (B / 2 + 7), L / 2 - 150], [sx * (B / 2 + 3), L / 2 - 150], [sx * (B / 2 - 1), L / 2 - 40]])), fm);
    bw.rotation.x = Math.PI / 2; bw.position.y = 0.85; g.add(bw);
  }
  // anchor lights
  const alights = [glow("#fff4dc", 7), glow("#fff4dc", 7), glow("#ff5a4a", 4), glow("#5aff8a", 4)];
  alights[0].position.set(0, 14, L / 2 - 6); alights[1].position.set(0, 14, -L / 2 + 4); alights[2].position.set(-B / 2, 19, 94); alights[3].position.set(B / 2, 19, 94);
  alights.forEach((s) => g.add(s));
  const rust = keyed(o.rust, "r", 0), growth = keyed(o.growth, "g", 0), lift = keyed(o.lift, "y", 0), hk = keyed(o.holes, "h", 0),
    pk = keyed(o.ports, "p", 0), lk = keyed(o.lit, "l", 0), wk = keyed(o.wake, "w", 0), ak = keyed(o.lights, "l", 0);
  const RUST = { hull: "#3f2a22", boot: "#5e2a20", white: "#a8977c", deck: "#5f4a36", blue: "#4f5866", red: "#8a4636", fwhite: "#c0b29a", dark: "#2a2420", port: "#4a3a30", win: "#3a3028" };
  const ALGAE = new THREE.Color("#4f6a52"), C = new THREE.Color(), GM = new THREE.Matrix4(), GQ = new THREE.Quaternion(), GS = new THREE.Vector3(), GV = new THREE.Vector3(), HOLE = new THREE.Color("#050505");
  let last = "";
  g.userData.tick = (t) => {
    const rr = rust(t), gg = growth(t), pp = pk(t), ll = lk(t);
    const ly = lift(t); tops.position.y = ly; tops.visible = ly < 50;
    const hh = hk(t); holes.visible = hh > 0.01; holes.children.forEach((h) => h.scale.set(hh, 1, hh));
    fm.opacity = 0.5 * wk(t); wake.visible = fm.opacity > 0.01; foamTex.offset.y = -t * 0.35;
    const al = ak(t); alights.forEach((s) => { s.material.opacity = al; s.visible = al > 0.01; });
    const sig = [rr, gg, pp, ll].map((v) => v.toFixed(3)).join();
    if (sig === last) return; last = sig;
    for (const k of Object.keys(M)) { C.copy(BASE[k]).lerp(new THREE.Color(RUST[k]), rr).lerp(ALGAE, gg * 0.7); M[k].color.copy(C); }
    M.port.color.lerp(HOLE, pp);
    for (const k of ["win", "port"]) { M[k].emissive.set("#ffcf7a"); M[k].emissiveIntensity = k === "port" ? ll * (1 - pp) : ll; }
    GP.forEach((p, k) => { const s = gg > p.th * 0.85 ? p.s * clamp((gg - p.th * 0.85) / 0.25) : 1e-4; GV.set(p.x, p.y + s * 0.4, p.z); GS.set(s, s * 0.7, s); GM.compose(GV, GQ, GS); gm.setMatrixAt(k, GM); });
    gm.instanceMatrix.needsUpdate = true; if (gm.instanceColor) gm.instanceColor.needsUpdate = true;
  };
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};

// flotilla: small motorboats scattered in a ring around o.pos (r0 to r1), bobbing on the waves; o.lights [{at, l}]
KIT.flotilla = (o) => {
  const r = rng(num(o.seed, 31)), N = num(o.count, 40), R0 = num(o.r0, 250), R1 = num(o.r1, 600), p0 = vec(o.pos), g = new THREE.Group();
  g.userData.abs = true;
  const hullC = ["#f2f2ee", "#e8e4da", "#d9dee3", "#2b3a4f", "#b0302b"], boats = [], lightsK = keyed(o.lights, "l", 0), sprites = [];
  for (let k = 0; k < N; k++) {
    const a = r() * 6.283, d = lerp(R0, R1, Math.sqrt(r())), Lb = 7 + r() * 16, b = new THREE.Group();
    const hl = new THREE.Shape(); hl.moveTo(-Lb * 0.18, -Lb / 2); hl.lineTo(Lb * 0.18, -Lb / 2); hl.lineTo(Lb * 0.18, Lb * 0.2); hl.lineTo(0, Lb / 2); hl.lineTo(-Lb * 0.18, Lb * 0.2); hl.closePath();
    const hm = new THREE.Mesh(new THREE.ExtrudeGeometry(hl, { depth: Lb * 0.12, bevelEnabled: false }), mat(hullC[Math.floor(r() * hullC.length)]));
    hm.rotation.x = Math.PI / 2; hm.position.y = Lb * 0.09; b.add(hm);
    b.add(box(Lb * 0.26, Lb * 0.1, Lb * 0.3, mat("#f4f4f0"), 0, Lb * 0.14, -Lb * 0.05));
    b.add(box(Lb * 0.27, Lb * 0.04, Lb * 0.06, mat("#22303a"), 0, Lb * 0.16, Lb * 0.1));
    const s = glow(r() < 0.3 ? "#ff6a5a" : "#fff1d0", 2.2 + Lb * 0.12); s.position.y = Lb * 0.32; b.add(s); sprites.push(s);
    const x = p0[0] + Math.cos(a) * d, z = p0[2] + Math.sin(a) * d;
    b.position.set(x, 0, z); b.rotation.y = Math.atan2(p0[0] - x, p0[2] - z) + (r() - 0.5) * 1.6;
    g.add(b); boats.push({ b, x, z, ph: r() * 6.283 });
  }
  g.userData.tick = (t) => {
    for (const q of boats) { q.b.position.y = waveH(q.x, q.z, t) - 0.25; q.b.rotation.z = Math.sin(t * 1.3 + q.ph) * 0.05; q.b.rotation.x = Math.sin(t * 1.1 + q.ph * 2) * 0.04; }
    const l = lightsK(t); sprites.forEach((s) => { s.material.opacity = l; s.visible = l > 0.01; });
  };
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};

// foam: a flat patch of white water at o.pos (o.w across, o.l long, o.heading in degrees), o.op [{at, o}] its opacity
KIT.foam = (o) => {
  const c = document.createElement("canvas"); c.width = c.height = 256; const x = c.getContext("2d"), rr = rng(num(o.seed, 3));
  const gr = x.createRadialGradient(128, 128, 10, 128, 128, 128); gr.addColorStop(0, "rgba(255,255,255,0.9)"); gr.addColorStop(0.7, "rgba(255,255,255,0.45)"); gr.addColorStop(1, "rgba(255,255,255,0)");
  x.fillStyle = gr; x.fillRect(0, 0, 256, 256);
  x.globalCompositeOperation = "destination-out";
  for (let k = 0; k < 500; k++) { x.fillStyle = `rgba(0,0,0,${0.3 + rr() * 0.5})`; x.beginPath(); x.arc(rr() * 256, rr() * 256, 2 + rr() * 9, 0, 6.283); x.fill(); }
  const tex = new THREE.CanvasTexture(c);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(num(o.w, 80), num(o.l, 320)), new THREE.MeshBasicMaterial({ color: o.color || "#eef4f7", map: tex, transparent: true, opacity: 0, depthWrite: false }));
  m.rotation.x = -Math.PI / 2;
  const g = new THREE.Group(); g.add(m); g.rotation.y = num(o.heading, 0) * DEG;
  const ok = keyed(o.op, "o", 0);
  g.userData.tick = (t) => { const v = ok(t); m.material.opacity = v; m.visible = v > 0.01; const s = 1 + 0.15 * v; m.scale.set(s, s, 1); };
  return g;
};

// fish: a school circling o.pos in a band of radii and heights; o.n [{at, n}] how many are there over time
KIT.fish = (o) => {
  const r = rng(num(o.seed, 77)), N = num(o.count, 300), R0 = num(o.r0, 10), R1 = num(o.r1, 60), Y0 = num(o.y0, -10), Y1 = num(o.y1, 10), sz = num(o.size, 1);
  const geo = new THREE.SphereGeometry(1, 8, 6); geo.scale(0.25, 0.32, 1);
  const tail = new THREE.ConeGeometry(0.3, 0.5, 4); tail.rotateX(-Math.PI / 2); tail.translate(0, 0, -1.1);
  const merged = mergeGeos([geo, tail]);
  const mesh = new THREE.InstancedMesh(merged, new THREE.MeshLambertMaterial({ color: "#ffffff" }), N); mesh.frustumCulled = false;
  const cols = (o.colors || ["#c9d3dc", "#e8c34a", "#7fa6c8", "#d98a4a", "#b8c2c8"]).map((c) => new THREE.Color(c));
  const F = []; for (let k = 0; k < N; k++) { F.push({ rad: lerp(R0, R1, r()), y: lerp(Y0, Y1, r()), ph: r() * 6.283, w: (0.08 + r() * 0.12) * (r() < 0.5 ? 1 : -1), s: sz * (0.6 + r() * 0.8), bob: r() * 6.283 }); mesh.setColorAt(k, cols[Math.floor(r() * cols.length)]); }
  const g = new THREE.Group(); g.add(mesh); g.userData.abs = true;
  const p0 = vec(o.pos); g.position.set(p0[0], p0[1], p0[2]);
  const nk = keyed(o.n, "n", N);
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), V = new THREE.Vector3(), E = new THREE.Euler();
  g.userData.tick = (t) => {
    const n = Math.round(nk(t));
    F.forEach((f, k) => {
      const a = f.ph + f.w * t, on = k < n, s = on ? f.s : 1e-4;
      V.set(Math.cos(a) * f.rad, f.y + Math.sin(t * 0.7 + f.bob) * 0.6, Math.sin(a) * f.rad);
      E.set(0, -a + (f.w > 0 ? 0 : Math.PI) + Math.sin(t * 4 + f.bob) * 0.15, 0); Q.setFromEuler(E); S.set(s, s, s);
      M.compose(V, Q, S); mesh.setMatrixAt(k, M);
    });
    mesh.instanceMatrix.needsUpdate = true;
  };
  return g;
};
function mergeGeos(list) {
  let pos = [], nor = [], idx = [], off = 0;
  for (const gg of list) {
    const ng = gg.index ? gg.toNonIndexed() : gg; ng.computeVertexNormals();
    pos.push(...ng.attributes.position.array); nor.push(...ng.attributes.normal.array);
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute("position", new THREE.BufferAttribute(new Float32Array(pos), 3)); out.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(nor), 3));
  return out;
}

// diver: a scuba diver swimming along local +z (move along o.track), kicking, with bubbles rising
KIT.diver = (o) => {
  const g = new THREE.Group(), suit = mat(o.suit || "#1b1f24"), tank = mat("#e2b33a"), skin = mat("#c99a76");
  const body = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.2, 0.9, 10), suit); body.rotation.x = Math.PI / 2; g.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 8), suit); head.position.z = 0.6; g.add(head);
  g.add(box(0.26, 0.08, 0.1, mat("#9fd3ff"), 0, 0.03, 0.72));
  const tk = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.62, 10), tank); tk.rotation.x = Math.PI / 2; tk.position.set(0, 0.24, 0.05); g.add(tk);
  for (const sx of [-1, 1]) { const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.55, 6), suit); arm.rotation.x = Math.PI / 2; arm.position.set(sx * 0.27, -0.02, 0.25); g.add(arm); }
  const legs = [-1, 1].map((sx) => { const lg = new THREE.Group(); lg.position.set(sx * 0.1, 0, -0.45); const th = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.07, 0.75, 6), suit); th.rotation.x = Math.PI / 2; th.position.z = -0.37; lg.add(th); lg.add(box(0.2, 0.03, 0.38, mat(o.fin || "#2b6fd6"), 0, 0, -0.9)); g.add(lg); return lg; });
  const bubbles = []; for (let k = 0; k < 10; k++) { const b = glow("#dff4ff", 0.16 + (k % 3) * 0.05); g.add(b); bubbles.push(b); }
  const ph = num(o.seed, 1) * 1.3;
  g.userData.tick = (t) => {
    legs.forEach((lg, k) => { lg.rotation.x = Math.sin(t * 3.2 + ph + k * Math.PI) * 0.35; });
    bubbles.forEach((b, k) => { const u = ((t * 0.55 + k / bubbles.length) % 1); b.position.set(Math.sin(k * 2.1 + t) * 0.12, 0.25 + u * 4.5, 0.65 - u * 0.4); b.material.opacity = 0.8 * (1 - u); });
  };
  g.scale.setScalar(num(o.scale, 1.8));
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};
for (const k of ["liner", "fish", "diver", "flotilla", "foam"]) FLIGHT_KIT.add(k);

// ---------------- business-jet kit: a Learjet-style jet (same units as the airliner: nose along +z, about 6.2 long)
// with low swept wings and winglets, two engines on the rear fuselage and a T-tail. o.ice {from, to} frosts the
// leading edges and the windscreen; o.elevator {at} tears the left elevator off in three pieces that fly away aft;
// o.stripe the cheatline colour; o.lights false hides the beacon, nav lights and strobes.
function rodBetween(a, b, rad, m) {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), d = B.clone().sub(A);
  const c = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad, d.length(), 8), m);
  c.position.copy(A).add(B).multiplyScalar(0.5);
  c.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  return c;
}
KIT.bizjet = (o) => {
  const g = new THREE.Group(), L = 6.2, R = 0.31;
  const white = new THREE.MeshPhongMaterial({ color: "#f3f4f6", shininess: 60, specular: "#777777" });
  const stripeM = mat(o.stripe || "#1f3a6b"), dark = mat("#161b22"), metal = mat("#9aa1a9");
  const prof = [];
  for (let k = 0; k <= 48; k++) {
    const s = k / 48;
    let r;
    if (s < 0.3) r = R * (0.18 + 0.82 * Math.sin((s / 0.3) * Math.PI / 2));
    else if (s < 0.8) r = R;
    else r = R * Math.sqrt(Math.max(0, 1 - Math.pow((s - 0.8) / 0.2, 2)));
    prof.push(new THREE.Vector2(Math.max(r, 0.002), (s - 0.5) * L));
  }
  const fus = new THREE.Mesh(new THREE.LatheGeometry(prof, 28), white); fus.rotation.x = Math.PI / 2; g.add(fus);
  // windscreen, cabin windows, cheatline
  const ws = box(0.4, 0.1, 0.34, dark, 0, 0.2, 1.95); ws.rotation.x = -0.5; g.add(ws);
  const frost = box(0.42, 0.11, 0.36, new THREE.MeshPhongMaterial({ color: "#eef7ff", transparent: true, opacity: 0, shininess: 80 }), 0, 0.205, 1.95); frost.rotation.x = -0.5; g.add(frost);
  for (const sx of [-1, 1]) {
    for (let z = -0.7; z < 1.3; z += 0.34) g.add(box(0.02, 0.1, 0.13, dark, sx * (R - 0.004), 0.07, z));
    g.add(box(0.02, 0.045, 3.2, stripeM, sx * (R - 0.002), -0.06, 0.3));
  }
  // wings with winglets
  const wingPts = (sx) => [[sx * 0.2, -0.75], [sx * 2.3, 0.3], [sx * 2.3, 0.62], [sx * 0.2, 0.55]];
  const iceM = new THREE.MeshPhongMaterial({ color: "#f4fbff", emissive: "#2a3a48", shininess: 90, specular: "#ffffff", flatShading: true });
  const ices = [];
  for (const sx of [-1, 1]) {
    const w = new THREE.Mesh(surfaceGeo(wingPts(sx), 0.06), white); w.position.set(0, -0.2, -0.1); g.add(w);
    const wl = box(0.03, 0.4, 0.3, white, sx * 2.31, -0.02, -0.1 - 0.46); wl.rotation.x = 0.35; g.add(wl);
    const ic = rodBetween([sx * 0.25, -0.2, -0.1 + 0.72], [sx * 2.28, -0.2, -0.1 - 0.31], 0.035, iceM); g.add(ic); ices.push(ic);
    // nav light and strobe on each tip
    const nav = glow(sx < 0 ? "#ff3020" : "#30ff60", 0.35); nav.position.set(sx * 2.34, -0.15, -0.35); g.add(nav);
    const st = glow("#ffffff", 0.6); st.position.set(sx * 2.34, -0.12, -0.45); st.userData.strobe = sx; g.add(st);
  }
  // engines on the rear fuselage
  for (const sx of [-1, 1]) {
    const n = new THREE.Mesh(new THREE.CylinderGeometry(0.17, 0.15, 0.95, 18), white); n.rotation.x = Math.PI / 2; n.position.set(sx * 0.52, 0.2, -1.75); g.add(n);
    const intake = new THREE.Mesh(new THREE.CircleGeometry(0.15, 18), dark); intake.position.set(sx * 0.52, 0.2, -1.27); g.add(intake);
    const ex = new THREE.Mesh(new THREE.CircleGeometry(0.13, 18), dark); ex.rotation.y = Math.PI; ex.position.set(sx * 0.52, 0.2, -2.23); g.add(ex);
    g.add(box(0.28, 0.05, 0.4, white, sx * 0.34, 0.17, -1.8));
  }
  // T-tail: swept fin, stabiliser on top, elevators behind it
  const fs = new THREE.Shape(); fs.moveTo(2.0, 0.22); fs.lineTo(3.0, 0.2); fs.lineTo(3.42, 1.38); fs.lineTo(2.9, 1.38); fs.closePath();
  const fin = new THREE.Mesh(new THREE.ExtrudeGeometry(fs, { depth: 0.06, bevelEnabled: false }), white);
  fin.geometry.rotateY(Math.PI / 2); fin.geometry.translate(-0.03, 0, 0); g.add(fin);
  // the extrusion was built with x = aft; after rotateY(90) shape x maps to -z, so the fin sits at z from -2.0 to -3.42
  const finIce = rodBetween([0, 0.25, -2.02], [0, 1.36, -2.92], 0.03, iceM); g.add(finIce); ices.push(finIce);
  const stab = new THREE.Mesh(surfaceGeo([[-1.15, 0.35], [1.15, 0.35], [1.15, 0.6], [0.0, 0.62], [-1.15, 0.6], [-1.15, 0.35]].map(([x, y]) => [x, y]), 0.05), white);
  // a swept planform: rebuild with sweep
  stab.geometry.dispose();
  stab.geometry = surfaceGeo([[0, -0.05], [1.15, 0.3], [1.15, 0.52], [0, 0.42], [-1.15, 0.52], [-1.15, 0.3]], 0.05);
  stab.position.set(0, 1.4, -2.95); g.add(stab);
  const stabIce = [-1, 1].map((sx) => rodBetween([0, 1.4, -2.95 + 0.05], [sx * 1.13, 1.4, -2.95 - 0.3], 0.028, iceM));
  stabIce.forEach((s) => { g.add(s); ices.push(s); });
  const elevM = o.elev_color ? new THREE.MeshPhongMaterial({ color: o.elev_color, emissive: o.elev_color, emissiveIntensity: 0.35 }) : white;
  const elevs = [-1, 1].map((sx) => { const e = new THREE.Mesh(surfaceGeo([[sx * 0.06, 0.42], [sx * 1.15, 0.52], [sx * 1.15, 0.68], [sx * 0.06, 0.62]], 0.04), elevM); e.position.set(0, 1.4, -2.95); g.add(e); return e; });
  // the torn-off left elevator: three pieces
  const pieces = [0, 1, 2].map((k) => { const pc = new THREE.Group(); const m = box(0.46, 0.04, 0.2, white); pc.add(m); pc.add(box(0.46, 0.042, 0.05, stripeM, 0, 0, 0.07)); pc.visible = false; g.add(pc); return pc; });
  const PV = [[-0.8, 0.6, -2.4], [-1.5, 1.1, -3.4], [-0.3, -0.2, -4.4]];
  if (o.gear) {   // landing gear: nose and two mains
    const strut = mat("#8a9099"), tyre = mat("#1a1c1f");
    for (const [gx, gz] of [[0, 1.9], [-0.55, -0.35], [0.55, -0.35]]) {
      g.add(box(0.06, 0.36, 0.06, strut, gx, -0.42, gz));
      const wh = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.1, 14), tyre); wh.rotation.z = Math.PI / 2; wh.position.set(gx, -0.62, gz); g.add(wh);
    }
  }
  // lights
  const beacon = glow("#ff2a1a", 0.55); beacon.position.set(0, 0.34, 0.4); g.add(beacon);
  const tailLight = glow("#ffffff", 0.35); tailLight.position.set(0, 1.42, -3.45); g.add(tailLight);
  g.traverse((m) => { if (m.isMesh) { m.castShadow = false; m.receiveShadow = false; } });
  g.scale.setScalar(num(o.scale, 1));
  const eAt = o.elevator ? num(o.elevator.at, 1e9) : 1e9;
  g.userData.tick = (t) => {
    g.children.forEach((ch) => { if (ch.userData.strobe) ch.visible = o.lights !== false && ((t + (ch.userData.strobe > 0 ? 0 : 0.08)) % 1.3) < 0.06; });
    beacon.material.opacity = o.lights === false ? 0 : 0.35 + 0.65 * Math.max(0, Math.sin(t * 6.2));
    const ip = o.ice ? prog(o.ice, t) : 0;
    ices.forEach((c) => { c.visible = ip > 0.01; c.scale.set(0.2 + 0.8 * ip, 1, 0.2 + 0.8 * ip); });
    frost.material.opacity = 0.75 * ip;
    const dt = t - eAt;
    elevs[0].visible = dt < 0;
    pieces.forEach((pc, k) => {
      pc.visible = dt >= 0 && dt < 4;
      if (!pc.visible) return;
      const v = PV[k];
      pc.position.set(-0.6 + (k - 1) * 0.3 + v[0] * dt, 1.4 + v[1] * dt - 0.4 * dt * dt, -3.5 + v[2] * dt - 0.6 * dt * dt);
      pc.rotation.set(dt * (5 + k * 2), dt * (3 - k), dt * (7 - k * 3));
    });
  };
  return g;
};

// wreckage: small static pieces scattered on the ground around o.pos (o.spread, o.count)
KIT.wreckage = (o) => {
  const r = rng(num(o.seed, 23)), g = new THREE.Group(), cols = ["#e6e8ea", "#c9cdd2", "#9aa1a8", "#3a3d42", "#1f3a6b"];
  for (let k = 0; k < num(o.count, 40); k++) {
    const a = r() * 6.283, d = Math.pow(r(), 0.7) * num(o.spread, 20), s = num(o.size, 0.5) * (0.3 + r());
    const m = box(s * (1 + r()), s * 0.15, s * (0.6 + r()), mat(cols[Math.floor(r() * cols.length)]), Math.cos(a) * d, s * 0.08, Math.sin(a) * d);
    m.rotation.set((r() - 0.5) * 0.4, r() * 6.283, (r() - 0.5) * 0.4); g.add(m);
  }
  return g;
};

// crater: a scorched pit with a ring of earth, o.r radius, o.water fills the bottom
KIT.crater = (o) => {
  const R = num(o.r, 4), g = new THREE.Group();
  const scorch = new THREE.Mesh(new THREE.CircleGeometry(R * 2.4, 40), new THREE.MeshLambertMaterial({ color: "#2a2622", transparent: true, opacity: 0.85 }));
  scorch.rotation.x = -Math.PI / 2; scorch.position.y = 0.03; g.add(scorch);
  const pit = new THREE.Mesh(new THREE.CircleGeometry(R, 40), mat("#141210")); pit.rotation.x = -Math.PI / 2; pit.position.y = 0.05; g.add(pit);
  if (o.water) { const w = new THREE.Mesh(new THREE.CircleGeometry(R * 0.7, 32), new THREE.MeshPhongMaterial({ color: "#3d4a52", shininess: 90 })); w.rotation.x = -Math.PI / 2; w.position.y = 0.07; g.add(w); }
  const rim = new THREE.Mesh(new THREE.TorusGeometry(R * 1.05, R * 0.18, 8, 40), mat("#5a4a3a")); rim.rotation.x = Math.PI / 2; rim.scale.z = 0.5; rim.position.y = 0.05; g.add(rim);
  return g;
};

// part: a small spinning panel (o.w, o.d, o.color) moved by its track, o.spin [x, y, z] in turns per second
KIT.part = (o) => {
  const g = new THREE.Group(), inner = box(num(o.w, 0.4), 0.04, num(o.d, 0.18), mat(o.color || "#f3f4f6")); g.add(inner);
  const sp = vec(o.spin, [1, 0.6, 1.4]);
  g.userData.tick = (t) => inner.rotation.set(t * sp[0] * 6.283, t * sp[1] * 6.283, t * sp[2] * 6.283);
  g.scale.setScalar(num(o.scale, 1));
  return g;
};
for (const k of ["bizjet", "wreckage", "crater", "part"]) FLIGHT_KIT.add(k);

// ---------------- explainer kit for documentary scenes
// mapboard: a flat map on the XZ plane (north is -z) drawn from a land mask: o.bounds [lon0, lat0, lon1, lat1],
// o.rows (strings of 0/1, north row first), o.size [W, D]; o.pins [{lon, lat, label, color}] are printed on it;
// o.route [[lon, lat], ...] is a glowing line revealed by o.reveal [{at, p}] with a marker at o.marker [{at, p}];
// o.storms [{lon, lat, r}] (r in degrees) are radar-style rain cells faded in by o.storm_op [{at, o}].
KIT.mapboard = (o) => {
  const b = o.bounds || [-100, 22, -74, 32], rows = o.rows || [], R = rows.length, C = R ? rows[0].length : 1;
  const [W, D] = vec(o.size, [260, 100]);
  const px = 4, cw = C * px, ch = R * px;
  const cv = document.createElement("canvas"); cv.width = cw; cv.height = ch;
  const x = cv.getContext("2d");
  x.fillStyle = o.water || "#0a1626"; x.fillRect(0, 0, cw, ch);
  // the mask goes into a small canvas pixel by pixel, then is scaled up (smooth coasts) with one blurred copy as a glow
  const maskCanvas = (hex) => { const sm = document.createElement("canvas"); sm.width = C; sm.height = R; const sx = sm.getContext("2d"), id = sx.createImageData(C, R), col = new THREE.Color(hex);
    const cr = Math.round(col.r * 255), cg = Math.round(col.g * 255), cb = Math.round(col.b * 255);
    for (let r = 0; r < R; r++) { const s = rows[r]; for (let c = 0; c < C; c++) if (s.charCodeAt(c) === 49) { const q = (r * C + c) * 4; id.data[q] = cr; id.data[q + 1] = cg; id.data[q + 2] = cb; id.data[q + 3] = 255; } }
    sx.putImageData(id, 0, 0); return sm; };
  x.imageSmoothingEnabled = true;
  x.filter = "blur(6px)"; x.drawImage(maskCanvas(o.coast || "#4aa6d0"), 0, 0, cw, ch); x.filter = "none"; x.drawImage(maskCanvas(o.land || "#42606a"), 0, 0, cw, ch);
  x.strokeStyle = "rgba(160,200,230,0.10)"; x.lineWidth = 1.5;
  const toPx = (lon, lat) => [(lon - b[0]) / (b[2] - b[0]) * cw, (b[3] - lat) / (b[3] - b[1]) * ch];
  for (let lon = Math.ceil(b[0] / 2) * 2; lon <= b[2]; lon += 2) { const [a] = toPx(lon, b[1]); x.beginPath(); x.moveTo(a, 0); x.lineTo(a, ch); x.stroke(); }
  for (let lat = Math.ceil(b[1] / 2) * 2; lat <= b[3]; lat += 2) { const [, a] = toPx(b[0], lat); x.beginPath(); x.moveTo(0, a); x.lineTo(cw, a); x.stroke(); }
  for (const p of o.pins || []) {
    const [u, v] = toPx(p.lon, p.lat);
    x.fillStyle = p.color || "#ffd54a"; x.beginPath(); x.arc(u, v, 9, 0, 6.283); x.fill();
    x.strokeStyle = "rgba(0,0,0,0.6)"; x.lineWidth = 3; x.stroke();
    x.font = `bold ${num(p.size, 34)}px sans-serif`; x.lineWidth = 7; x.strokeStyle = "rgba(5,10,18,0.85)"; x.fillStyle = "#f4f6f8";
    const tx = u + num(p.dx, 16), ty = v + num(p.dy, -14); x.strokeText(p.label || "", tx, ty); x.fillText(p.label || "", tx, ty);
  }
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const g = new THREE.Group();
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshBasicMaterial({ map: tex })); plane.rotation.x = -Math.PI / 2; g.add(plane);
  const frame = new THREE.Mesh(new THREE.BoxGeometry(W + 2, 1, D + 2), mat("#0a0f16")); frame.position.y = -0.55; g.add(frame);
  const at = (lon, lat, y = 0) => new THREE.Vector3((lon - b[0]) / (b[2] - b[0]) * W - W / 2, y, (b[3] - lat) / (b[3] - b[1]) * D - D / 2);
  // radar cells
  let stormMesh = null;
  if (o.storms) {
    const sc = document.createElement("canvas"); sc.width = cw; sc.height = ch; const s = sc.getContext("2d"), rr = rng(num(o.seed, 9));
    for (const st of o.storms) {
      const [u, v] = toPx(st.lon, st.lat), rad = num(st.r, 0.6) / (b[2] - b[0]) * cw;
      for (let k = 0; k < 70; k++) {
        const a = rr() * 6.283, d = Math.pow(rr(), 0.7) * rad, cu = u + Math.cos(a) * d, cv2 = v + Math.sin(a) * d * 0.8, core = 1 - d / rad;
        const col = core > 0.75 ? "rgba(230,40,40,0.55)" : core > 0.45 ? "rgba(240,200,40,0.45)" : "rgba(40,190,80,0.35)";
        const gr = s.createRadialGradient(cu, cv2, 0, cu, cv2, rad * (0.25 + 0.35 * rr())); gr.addColorStop(0, col); gr.addColorStop(1, "rgba(0,0,0,0)");
        s.fillStyle = gr; s.beginPath(); s.arc(cu, cv2, rad * 0.6, 0, 6.283); s.fill();
      }
    }
    const stex = new THREE.CanvasTexture(sc); stex.colorSpace = THREE.SRGBColorSpace;
    stormMesh = new THREE.Mesh(new THREE.PlaneGeometry(W, D), new THREE.MeshBasicMaterial({ map: stex, transparent: true, opacity: 0, depthWrite: false }));
    stormMesh.rotation.x = -Math.PI / 2; stormMesh.position.y = 0.15; g.add(stormMesh);
  }
  // route and marker
  let tube = null, curve = null, idx = 0, marker = null;
  if (o.route && o.route.length > 1) {
    curve = new THREE.CatmullRomCurve3(o.route.map(([lon, lat]) => at(lon, lat, 0.5)), false, "centripetal");
    const tg = new THREE.TubeGeometry(curve, 240, num(o.line_w, 0.5), 8, false); idx = tg.index.count;
    tube = new THREE.Mesh(tg, new THREE.MeshBasicMaterial({ color: o.route_color || "#ffd54a" })); g.add(tube);
    marker = glow(o.route_color || "#ffe680", num(o.marker_size, 5)); g.add(marker);
  }
  const rev = keyed(o.reveal, "p", 1), mk = keyed(o.marker, "p", -1), so = keyed(o.storm_op, "o", 0);
  g.userData.tick = (t) => {
    if (tube) { const p = clamp(rev(t)); tube.geometry.setDrawRange(0, Math.floor(idx * p / 48) * 48); tube.visible = p > 0.002; }
    if (marker) { const p = mk(t); marker.visible = p >= 0; if (p >= 0) { marker.position.copy(curve.getPoint(clamp(p))); marker.position.y += 0.6; marker.material.opacity = 0.75 + 0.25 * Math.sin(t * 6); } }
    if (stormMesh) { stormMesh.material.opacity = so(t); stormMesh.visible = stormMesh.material.opacity > 0.01; }
  };
  return g;
};

// airfoil: a wing cross-section (NACA 2412, chord o.chord, leading edge at x = 0, span along z) in a stream of
// supercooled droplets; o.ice [{at, i}] grows clear ice with horns on the leading edge, o.flow [{at, f}] the droplets,
// and the streamlines behind the ice start to break up as it grows.
KIT.airfoil = (o) => {
  const c = num(o.chord, 10), span = num(o.span, 6), g = new THREE.Group(), N = 70;
  const prof = (xc) => {   // NACA 2412: camber line and thickness at x / c
    const m = 0.02, p = 0.4, t = 0.12;
    const yt = 5 * t * (0.2969 * Math.sqrt(xc) - 0.126 * xc - 0.3516 * xc * xc + 0.2843 * xc ** 3 - 0.1015 * xc ** 4);
    const yc = xc < p ? m / (p * p) * (2 * p * xc - xc * xc) : m / ((1 - p) ** 2) * ((1 - 2 * p) + 2 * p * xc - xc * xc);
    return [yc, yt];
  };
  const upper = [], lower = [];
  for (let k = 0; k <= N; k++) { const xc = 0.5 * (1 - Math.cos(Math.PI * k / N)), [yc, yt] = prof(xc); upper.push([xc * c, (yc + yt) * c]); lower.push([xc * c, (yc - yt) * c]); }
  const sh = new THREE.Shape(); sh.moveTo(...upper[N]); for (let k = N - 1; k >= 0; k--) sh.lineTo(...upper[k]); for (let k = 1; k <= N; k++) sh.lineTo(...lower[k]); sh.closePath();
  const wingM = new THREE.MeshPhongMaterial({ color: o.color || "#c9cfd6", shininess: 50, specular: "#666" });
  const wing = new THREE.Mesh(new THREE.ExtrudeGeometry(sh, { depth: span, bevelEnabled: false, curveSegments: 4 }), wingM); wing.position.z = -span / 2; g.add(wing);
  // ice: an offset contour around the front of the section, thickest in two horns
  const iceM = new THREE.MeshPhongMaterial({ color: "#e8f6ff", emissive: "#203848", transparent: true, opacity: 0.88, shininess: 120, specular: "#ffffff" });
  const ice = new THREE.Mesh(new THREE.BufferGeometry(), iceM); ice.position.z = -span / 2 - 0.05; g.add(ice);
  const front = []; for (let k = 22; k >= 0; k--) front.push(upper[k]); for (let k = 1; k <= 22; k++) front.push(lower[k]);
  let lastI = -1;
  const buildIce = (ii) => {
    const out = [];
    for (let k = 0; k < front.length; k++) {
      const a = front[Math.max(0, k - 1)], bb = front[Math.min(front.length - 1, k + 1)], tx = bb[0] - a[0], ty = bb[1] - a[1], L = Math.hypot(tx, ty) || 1;
      const nx = ty / L, ny = -tx / L, s = k / (front.length - 1);   // outward normal
      const horn = Math.exp(-(((s - 0.36) / 0.07) ** 2)) + 0.8 * Math.exp(-(((s - 0.62) / 0.07) ** 2)), taper = Math.min(1, Math.min(s, 1 - s) * 5);
      const th = ii * c * (0.012 + 0.05 * horn) * taper;
      out.push([front[k][0] - nx * th, front[k][1] - ny * th]);
    }
    const s2 = new THREE.Shape(); s2.moveTo(...out[0]); for (const q of out.slice(1)) s2.lineTo(...q); for (let k = front.length - 1; k >= 0; k--) s2.lineTo(...front[k]); s2.closePath();
    ice.geometry.dispose(); ice.geometry = new THREE.ExtrudeGeometry(s2, { depth: span + 0.1, bevelEnabled: false, curveSegments: 2 });
  };
  // droplets
  const ND = num(o.drops, 160), rr = rng(num(o.seed, 5));
  const dm = new THREE.InstancedMesh(new THREE.SphereGeometry(0.07, 6, 4), new THREE.MeshBasicMaterial({ color: "#9fd6ff" }), ND); dm.frustumCulled = false; g.add(dm);
  const DP = []; for (let k = 0; k < ND; k++) DP.push({ y: (rr() - 0.5) * c * 0.5, z: (rr() - 0.5) * span * 0.9, ph: rr(), sp: 0.8 + rr() * 0.4 });
  // streamlines
  const lines = [], NL = 9;
  for (let k = 0; k < NL; k++) {
    const y0 = (k - (NL - 1) / 2) * c * 0.06 + c * 0.02;
    const geo = new THREE.BufferGeometry(); geo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(120 * 3), 3));
    const ln = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: "#7fb8e0", transparent: true, opacity: 0.55 })); ln.position.z = span / 2 + 0.02; g.add(ln); lines.push({ ln, y0 });
  }
  const ik = keyed(o.ice, "i", 0), fk = keyed(o.flow, "f", 1), M = new THREE.Matrix4();
  const thick = (xx) => { const xc = clamp(xx / c); const [yc, yt] = prof(xc); return [(yc + yt) * c, (yc - yt) * c]; };
  g.userData.tick = (t) => {
    const ii = ik(t); if (Math.abs(ii - lastI) > 0.004) { buildIce(ii); lastI = ii; } ice.visible = ii > 0.005;
    const f = fk(t);
    DP.forEach((d, k) => {
      const u = ((t * 0.35 * d.sp + d.ph) % 1), xx = -c * 0.9 + u * c * 1.3;
      let y = d.y, s = f > 0.02 ? 1 : 1e-4;
      if (xx > -c * 0.12 && Math.abs(y) < c * 0.06) s *= Math.max(0, 1 - (xx + c * 0.12) / (c * 0.1));   // freezes on the leading edge
      else if (xx > -c * 0.2) { const [yu, yl] = thick(Math.max(0, xx)); y = y > 0 ? Math.max(y, yu + 0.15) : Math.min(y, yl - 0.15); }
      M.makeTranslation(xx, y, d.z); M.scale(new THREE.Vector3(s, s, s)); dm.setMatrixAt(k, M);
    });
    dm.instanceMatrix.needsUpdate = true;
    lines.forEach(({ ln, y0 }, k) => {
      const pa = ln.geometry.attributes.position.array;
      for (let q = 0; q < 120; q++) {
        const xx = -c * 0.6 + (q / 119) * c * 2.0;
        let y = y0;
        const [yu, yl] = thick(Math.max(0, Math.min(c, xx)));
        const near = xx > -c * 0.15 && xx < c * 1.05;
        if (near) y = y0 >= c * 0.02 ? Math.max(y0, yu + (y0 - c * 0.02) * 0.6 + 0.12) : Math.min(y0, yl + (y0 - c * 0.02) * 0.6 - 0.12);
        if (y0 > c * 0.02 && xx > c * 0.05) y += ii * c * 0.06 * Math.sin(xx * 2.2 - t * 6 + k) * Math.min(1, (xx - c * 0.05) / (c * 0.3)) * (1 - Math.abs(k - (NL - 1) / 2) / NL);
        pa[q * 3] = xx; pa[q * 3 + 1] = y; pa[q * 3 + 2] = 0;
      }
      ln.geometry.attributes.position.needsUpdate = true;
    });
  };
  return g;
};

// flow: chevrons streaming from o.from to o.to (air moving: updrafts, downdrafts), o.op [{at, o}] fades it in
KIT.flow = (o) => {
  const A = new THREE.Vector3(...vec(o.from)), B = new THREE.Vector3(...vec(o.to)), dir = B.clone().sub(A), L = dir.length(); dir.normalize();
  const g = new THREE.Group(); g.userData.abs = true;
  const n = num(o.count, 8), sz = num(o.size, 3), m = new THREE.MeshBasicMaterial({ color: o.color || "#ff6a4a", transparent: true, opacity: 0 });
  const geo = new THREE.ConeGeometry(sz * 0.6, sz * 1.2, 4); geo.rotateY(Math.PI / 4);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  const cones = []; for (let k = 0; k < n; k++) { const c = new THREE.Mesh(geo, m); c.quaternion.copy(q); g.add(c); cones.push(c); }
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(sz * 0.12, sz * 0.12, L, 6), m); shaft.quaternion.copy(q); shaft.position.copy(A).add(B).multiplyScalar(0.5); g.add(shaft);
  const ok = keyed(o.op, "o", 1), sp = num(o.speed, 0.25);
  g.userData.tick = (t) => {
    m.opacity = ok(t); g.visible = m.opacity > 0.01;
    cones.forEach((c, k) => { const u = (k / n + t * sp) % 1; c.position.copy(A).addScaledVector(dir, u * L); c.scale.setScalar(Math.sin(u * Math.PI) * 0.8 + 0.2); });
  };
  return g;
};

// ring: a flat ring of radius o.r on the ground (a distance marker), o.op [{at, o}]
KIT.ring = (o) => {
  const r = num(o.r, 50), w = num(o.w, 1.2);
  const m = new THREE.Mesh(new THREE.RingGeometry(r - w / 2, r + w / 2, 128), new THREE.MeshBasicMaterial({ color: o.color || "#ffd54a", transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.y = num(o.y, 0.2);
  const g = new THREE.Group(); g.add(m); const ok = keyed(o.op, "o", 1);
  g.userData.tick = (t) => { m.material.opacity = ok(t); m.visible = m.material.opacity > 0.01; };
  return g;
};

// gauge: a speed dial facing +z, o.label under the hub, needle at o.value [{at, v}] (0 to 1 across the arc, red zone
// from o.red), a flashing warning (o.warn text) when the needle is in the red
KIT.gauge = (o) => {
  const S = num(o.size, 10), red = num(o.red, 0.8), g = new THREE.Group();
  const cv = document.createElement("canvas"); cv.width = cv.height = 1024; const x = cv.getContext("2d"), C = 512;
  x.fillStyle = "#0d1117"; x.beginPath(); x.arc(C, C, 500, 0, 6.283); x.fill();
  x.strokeStyle = "#3a4250"; x.lineWidth = 18; x.stroke();
  const a0 = Math.PI * 0.75, a1 = Math.PI * 2.25, ang = (v) => a0 + (a1 - a0) * v;
  x.lineWidth = 40; x.strokeStyle = "#c62828"; x.beginPath(); x.arc(C, C, 400, ang(red), a1); x.stroke();
  for (let k = 0; k <= 40; k++) { const v = k / 40, a = ang(v), L = k % 5 === 0 ? 70 : 34; x.strokeStyle = v >= red ? "#ff8a80" : "#e8ecf0"; x.lineWidth = k % 5 === 0 ? 10 : 5;
    x.beginPath(); x.moveTo(C + Math.cos(a) * 440, C + Math.sin(a) * 440); x.lineTo(C + Math.cos(a) * (440 - L), C + Math.sin(a) * (440 - L)); x.stroke(); }
  x.fillStyle = "#e8ecf0"; x.font = "bold 72px sans-serif"; x.textAlign = "center"; x.fillText(o.label || "AIRSPEED", C, C + 230);
  x.fillStyle = "#ff8a80"; x.font = "bold 56px sans-serif"; x.fillText("MAX", C + Math.cos(ang((red + 1) / 2)) * 300, C + Math.sin(ang((red + 1) / 2)) * 300 + 20);
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const face = new THREE.Mesh(new THREE.CircleGeometry(S, 64), new THREE.MeshBasicMaterial({ map: tex })); g.add(face);
  const rim = new THREE.Mesh(new THREE.TorusGeometry(S * 1.0, S * 0.04, 8, 64), mat("#596270")); g.add(rim);
  const needle = new THREE.Group(); const nm = new THREE.MeshBasicMaterial({ color: "#ffffff" });
  const nd = new THREE.Mesh(new THREE.BoxGeometry(S * 0.035, S * 0.8, S * 0.02), nm); nd.position.y = S * 0.36; needle.add(nd);
  needle.add(new THREE.Mesh(new THREE.CircleGeometry(S * 0.08, 24), mat("#c9cfd6"))); needle.position.z = 0.05; g.add(needle);
  const wc = document.createElement("canvas"); wc.width = 1024; wc.height = 200; const w = wc.getContext("2d");
  w.fillStyle = "#c62828"; w.fillRect(0, 0, 1024, 200); w.fillStyle = "#ffffff"; w.font = "bold 120px sans-serif"; w.textAlign = "center"; w.fillText(o.warn || "OVERSPEED", 512, 145);
  const wt = new THREE.CanvasTexture(wc); wt.colorSpace = THREE.SRGBColorSpace;
  const warn = new THREE.Mesh(new THREE.PlaneGeometry(S * 1.4, S * 0.27), new THREE.MeshBasicMaterial({ map: wt, transparent: true })); warn.position.set(0, -S * 1.25, 0.05); g.add(warn);
  const vk = keyed(o.value, "v", 0);
  g.userData.tick = (t) => {
    const v = vk(t) + (vk(t) > 0.05 ? Math.sin(t * 23) * 0.004 : 0);
    needle.rotation.z = -(ang(clamp(v, 0, 1.05)) - Math.PI * 1.5);
    nm.color.set(v >= red ? "#ff5252" : "#ffffff");
    warn.visible = v >= red && Math.sin(t * 9) > -0.2;
  };
  return g;
};

// plot: a chart panel facing +z (o.w by o.h) with a line through o.data [[x, y], ...] (both 0 to 1) drawn by
// o.reveal [{at, p}]; o.yticks [{v, label}] and o.xlabel / o.ylabel print on the panel
KIT.plot = (o) => {
  const W = num(o.w, 40), H = num(o.h, 22), g = new THREE.Group();
  const cv = document.createElement("canvas"); cv.width = 1600; cv.height = Math.round(1600 * H / W); const x = cv.getContext("2d"), cw = cv.width, ch = cv.height;
  const L = 270, Rm = 80, T = 60, Bm = 140, toX = (u) => L + u * (cw - L - Rm), toY = (v) => ch - Bm - v * (ch - T - Bm);
  x.fillStyle = "rgba(10,14,20,0.92)"; x.fillRect(0, 0, cw, ch);
  x.strokeStyle = "rgba(200,215,230,0.14)"; x.lineWidth = 2; x.font = "bold 40px sans-serif"; x.fillStyle = "#c9d3dd"; x.textAlign = "right";
  for (const tk of o.yticks || []) { const yy = toY(tk.v); x.beginPath(); x.moveTo(L, yy); x.lineTo(cw - Rm, yy); x.stroke(); x.fillText(tk.label, L - 18, yy + 14); }
  x.strokeStyle = "#c9d3dd"; x.lineWidth = 4; x.beginPath(); x.moveTo(L, T); x.lineTo(L, ch - Bm); x.lineTo(cw - Rm, ch - Bm); x.stroke();
  x.textAlign = "center"; if (o.xlabel) x.fillText(o.xlabel, (L + cw - Rm) / 2, ch - 40);
  for (const tk of o.xticks || []) { const xx = toX(tk.v); x.strokeStyle = "#c9d3dd"; x.lineWidth = 4; x.beginPath(); x.moveTo(xx, ch - Bm); x.lineTo(xx, ch - Bm + 18); x.stroke();
    x.textAlign = tk.align || "center"; x.fillStyle = "#e8ecf0"; x.fillText(tk.label, xx, ch - Bm + 66 + num(tk.row, 0) * 52); }
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  g.add(new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshBasicMaterial({ map: tex })));
  const toW = ([u, v]) => new THREE.Vector3(toX(u) / cw * W - W / 2, H / 2 - toY(v) / ch * H, 0.08);
  const path = new THREE.CurvePath(); const pts = (o.data || [[0, 0], [1, 1]]).map(toW);
  for (let k = 0; k < pts.length - 1; k++) path.add(new THREE.LineCurve3(pts[k], pts[k + 1]));
  const segs = Math.max(40, pts.length * 12), tg = new THREE.TubeGeometry(path, segs, num(o.line_w, 0.22), 6, false), idx = tg.index.count;
  const line = new THREE.Mesh(tg, new THREE.MeshBasicMaterial({ color: o.color || "#ffd54a" })); g.add(line);
  const head = glow(o.color || "#ffd54a", num(o.line_w, 0.22) * 9); g.add(head);
  const rk = keyed(o.reveal, "p", 1);
  g.userData.tick = (t) => {
    const p = clamp(rk(t)); line.geometry.setDrawRange(0, Math.floor(idx * p / 36) * 36); line.visible = p > 0.003;
    head.visible = p > 0.003 && p < 0.999; if (head.visible) { head.position.copy(path.getPointAt(p)); head.position.z = 0.15; }
  };
  return g;
};

// gridfloor: an investigation floor (o.size, o.div) with a dark slab under a grid
KIT.gridfloor = (o) => {
  const s = num(o.size, 60), g = new THREE.Group();
  const slab = new THREE.Mesh(new THREE.BoxGeometry(s, 0.2, s), mat(o.color || "#2a3038")); slab.position.y = -0.1; g.add(slab);
  const grid = new THREE.GridHelper(s, num(o.div, 30), o.line || "#556070", o.line || "#3e4652"); grid.position.y = 0.01; g.add(grid);
  return g;
};

// pole: a utility pole o.h tall with a crossarm, leaning o.lean degrees
KIT.pole = (o) => {
  const h = num(o.h, 12), g = new THREE.Group(), wood = mat(o.color || "#6b5644");
  const p = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, h, 8), wood); p.position.y = h / 2; g.add(p);
  g.add(box(2.4, 0.18, 0.18, wood, 0, h - 0.8, 0));
  g.rotation.z = num(o.lean, 0) * DEG;
  return g;
};
for (const k of ["mapboard", "airfoil", "flow", "ring", "gauge", "plot", "gridfloor", "pole"]) FLIGHT_KIT.add(k);

// ---------------- launch-night kit
// tvroom: a dark living room (TV on a stand, a console, a sofa, a lamp) whose TV shows a generic download screen:
// o.title, o.size_label; o.progress [{at, p}] fills the bar, o.speed [{at, v}] prints Mbps, o.queue [{at, q}] prints
// a queue position, o.state [{at, s}]: 0 downloading, 1 in queue, 2 server busy error, 3 ready to play. o.clock [{at, c}]
// (minutes before midnight, negative after) prints a clock in the corner.
KIT.tvroom = (o) => {
  const g = new THREE.Group();
  g.add(box(14, 0.1, 10, mat("#2a2420"), 0, -0.05, 0));                       // floor
  g.add(box(14, 6, 0.2, mat("#1d2330"), 0, 3, -3.2));                         // back wall
  g.add(box(3.6, 0.7, 0.9, mat("#2b2b30"), 0, 0.35, -2.5));                   // TV stand
  const cv = document.createElement("canvas"); cv.width = 1280; cv.height = 720; const x = cv.getContext("2d");
  const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 1.8), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
  screen.position.set(0, 1.75, -2.43); g.add(screen);
  g.add(box(3.32, 1.92, 0.08, mat("#0b0c0f"), 0, 1.75, -2.49));                // bezel
  g.add(box(0.5, 0.1, 0.3, mat("#0b0c0f"), 0, 0.75, -2.5));
  // a console standing beside the TV: white panels around a black core, a light strip
  const con = new THREE.Group(); con.position.set(1.35, 0.7, -2.45);
  con.add(box(0.12, 0.62, 0.42, mat("#121317"), 0, 0.31, 0)); con.add(box(0.05, 0.66, 0.44, mat("#e9ebee"), -0.085, 0.33, 0)); con.add(box(0.05, 0.66, 0.44, mat("#e9ebee"), 0.085, 0.33, 0));
  const led = glow("#5ab0ff", 0.25); led.position.set(0, 0.62, 0.23); con.add(led); g.add(con);
  // sofa and lamp
  const sofa = mat("#3b4a5c"); g.add(box(3.6, 0.5, 1.2, sofa, 0, 0.45, 2.6)); g.add(box(3.6, 0.9, 0.3, sofa, 0, 0.9, 3.15)); g.add(box(0.3, 0.75, 1.2, sofa, -1.95, 0.6, 2.6)); g.add(box(0.3, 0.75, 1.2, sofa, 1.95, 0.6, 2.6));
  g.add(box(0.06, 1.6, 0.06, mat("#555"), -3, 0.8, -1.8)); const lamp = glow("#ffcf8a", 1.4); lamp.position.set(-3, 1.7, -1.8); g.add(lamp);
  const tvLight = new THREE.PointLight("#7fb0ff", 2.2, 9, 1.6); tvLight.position.set(0, 1.7, -1.6); g.add(tvLight);
  const pk = keyed(o.progress, "p", 0), sk = keyed(o.speed, "v", 0), qk = keyed(o.queue, "q", 0), ck = keyed(o.clock, "c", 9999);
  const stK = (o.state || [{ at: 0, s: 0 }]).map((k) => ({ at: num(k.at, 0), s: num(k.s, 0) })).sort((a, b) => a.at - b.at);
  const stateAt = (t) => { let s = stK.length ? stK[0].s : 0; for (const k of stK) if (t >= k.at) s = k.s; return s; };
  let last = "";
  const draw = (t) => {
    const p = clamp(pk(t)), v = sk(t), q = Math.round(qk(t)), s = stateAt(t), c = ck(t);
    const blink = s === 2 ? (Math.sin(t * 7) > 0 ? 1 : 0) : 0, spin = Math.floor(t * 8) % 8;
    const sig = [p.toFixed(3), v.toFixed(0), q, s, Math.round(c * 60), blink, s === 1 ? spin : 0].join();
    if (sig === last) return; last = sig;
    const gr = x.createLinearGradient(0, 0, 0, 720); gr.addColorStop(0, "#0d1b33"); gr.addColorStop(1, "#060b16"); x.fillStyle = gr; x.fillRect(0, 0, 1280, 720);
    x.fillStyle = "#e8eef6"; x.font = "bold 64px sans-serif"; x.textAlign = "left"; x.fillText(o.title || "NEW GAME", 90, 170);
    x.fillStyle = "#8fa3bd"; x.font = "36px sans-serif"; x.fillText(o.size_label || "212 GB", 90, 225);
    if (c < 9000) { const m = Math.round(c * 60), neg = m <= 0, mm = Math.abs(m); const hh = neg ? 0 : 23 - Math.floor(mm / 3600), mi = neg ? Math.floor(mm / 60) : 59 - Math.floor((mm % 3600) / 60), se = neg ? mm % 60 : (60 - (mm % 60)) % 60;
      x.textAlign = "right"; x.fillStyle = m <= 0 ? "#ffd54a" : "#cfd8e3"; x.font = "bold 46px monospace"; x.fillText(`${String(hh).padStart(2, "0")}:${String(mi).padStart(2, "0")}:${String(se).padStart(2, "0")}`, 1190, 110); x.textAlign = "left"; }
    x.fillStyle = "#1f2c40"; x.fillRect(90, 330, 1100, 38);
    x.fillStyle = s === 2 ? "#e53935" : s === 3 ? "#43a047" : "#3d8bff"; x.fillRect(90, 330, 1100 * p, 38);
    x.font = "bold 44px sans-serif"; x.fillStyle = "#e8eef6"; x.fillText(`${Math.floor(p * 100)}%`, 90, 440);
    x.textAlign = "right"; x.fillStyle = "#8fa3bd"; x.font = "38px sans-serif";
    if (s === 0) x.fillText(`${v >= 10 ? v.toFixed(0) : v.toFixed(1)} Mbps`, 1190, 440);
    x.textAlign = "left";
    if (s === 1) { x.fillStyle = "#ffd54a"; x.font = "bold 48px sans-serif"; x.fillText("Waiting in queue", 90, 560); x.fillStyle = "#cfd8e3"; x.font = "40px sans-serif"; x.fillText(`Position: ${q.toLocaleString("en-US")}`, 90, 620);
      for (let k = 0; k < 8; k++) { x.fillStyle = `rgba(232,238,246,${k === spin ? 1 : 0.25})`; x.beginPath(); x.arc(1120 + Math.cos(k * 0.785) * 34, 580 + Math.sin(k * 0.785) * 34, 9, 0, 6.283); x.fill(); } }
    if (s === 2) { if (blink) { x.fillStyle = "#e53935"; x.fillRect(90, 520, 1100, 120); } x.fillStyle = "#ffffff"; x.font = "bold 50px sans-serif"; x.fillText("Error: servers are busy. Try again later.", 120, 598); }
    if (s === 3) { x.fillStyle = "#43a047"; x.fillRect(90, 520, 520, 110); x.fillStyle = "#ffffff"; x.font = "bold 56px sans-serif"; x.fillText("▶  Ready to play", 120, 595); }
    tex.needsUpdate = true;
  };
  g.userData.tick = (t) => { draw(t); led.material.opacity = 0.6 + 0.4 * Math.sin(t * 2); tvLight.color.set(stateAt(t) === 2 ? "#ff6a6a" : "#7fb0ff"); };
  g.traverse((m) => { if (m.isMesh) m.castShadow = false; });
  return g;
};

// datacube: a cube of n x n x n glowing blocks (o.size across) that drains from the top as o.drain [{at, d}] goes 0 to 1
KIT.datacube = (o) => {
  const n = num(o.n, 14), S = num(o.size, 20), cell = S / n, g = new THREE.Group();
  const im = new THREE.InstancedMesh(new THREE.BoxGeometry(cell * 0.82, cell * 0.82, cell * 0.82), new THREE.MeshBasicMaterial({ color: "#ffffff", toneMapped: false }), n * n * n);
  const r = rng(num(o.seed, 8)), cols = (o.colors || ["#2bd1ff", "#5a8cff", "#9b6bff", "#25e0b0"]).map((c) => new THREE.Color(c)), M = new THREE.Matrix4(), C = new THREE.Color();
  const cells = []; for (let a = 0; a < n; a++) for (let b = 0; b < n; b++) for (let c = 0; c < n; c++) cells.push({ x: (a - (n - 1) / 2) * cell, y: b * cell + cell / 2, z: (c - (n - 1) / 2) * cell, ph: r() * 6.283, col: cols[Math.floor(r() * cols.length)] });
  cells.sort((p, q) => q.y - p.y || p.ph - q.ph);
  cells.forEach((cl, k) => { M.makeTranslation(cl.x, cl.y, cl.z); im.setMatrixAt(k, M); im.setColorAt(k, cl.col); });
  g.add(im);
  const edge = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(S * 1.02, S * 1.02, S * 1.02)), new THREE.LineBasicMaterial({ color: "#7fe3ff", transparent: true, opacity: 0.5 }));
  edge.position.y = S / 2; g.add(edge);
  const dk = keyed(o.drain, "d", 0);
  g.userData.tick = (t) => {
    const gone = Math.floor(clamp(dk(t)) * cells.length);
    im.count = cells.length - gone;
    for (let k = gone; k < cells.length; k++) { const cl = cells[k], b = 0.55 + 0.45 * Math.sin(t * 2 + cl.ph); C.copy(cl.col).multiplyScalar(b); im.setColorAt(k - gone, C); M.makeTranslation(cl.x, cl.y, cl.z); im.setMatrixAt(k - gone, M); }
    im.instanceMatrix.needsUpdate = true; if (im.instanceColor) im.instanceColor.needsUpdate = true;
  };
  return g;
};

// pipe: a glass tube from o.from to o.to (radius o.r) with data blocks crawling through it at o.speed
KIT.pipe = (o) => {
  const A = new THREE.Vector3(...vec(o.from)), B = new THREE.Vector3(...vec(o.to)), d = B.clone().sub(A), L = d.length(), dir = d.clone().normalize(), R = num(o.r, 1);
  const g = new THREE.Group(); g.userData.abs = true;
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
  const tube = new THREE.Mesh(new THREE.CylinderGeometry(R, R, L, 32, 1, true), new THREE.MeshPhongMaterial({ color: "#9fdcff", transparent: true, opacity: 0.22, shininess: 100, side: THREE.DoubleSide, depthWrite: false }));
  tube.quaternion.copy(q); tube.position.copy(A).add(B).multiplyScalar(0.5); g.add(tube);
  for (const e of [A, B]) { const rim = new THREE.Mesh(new THREE.TorusGeometry(R, R * 0.08, 8, 32), mat("#7fe3ff")); rim.quaternion.copy(q).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2)); rim.position.copy(e); g.add(rim); }
  const nb = num(o.count, 24), cube = new THREE.BoxGeometry(R * 0.7, R * 0.7, R * 0.7), bm = new THREE.MeshBasicMaterial({ color: o.color || "#2bd1ff", toneMapped: false });
  const blocks = []; for (let k = 0; k < nb; k++) { const b = new THREE.Mesh(cube, bm); g.add(b); blocks.push(b); }
  const sp = num(o.speed, 0.05);
  g.userData.tick = (t) => blocks.forEach((b, k) => { const u = (k / nb + t * sp) % 1; b.position.copy(A).addScaledVector(dir, u * L); b.rotation.set(t + k, t * 0.7 + k, 0); });
  return g;
};

// palm: a palm tree o.h tall, its trunk leaning o.lean, swaying a little
KIT.palm = (o, r = rng(num(o.seed, 4))) => {
  const g = new THREE.Group(), h = num(o.h, 9) * (0.8 + r() * 0.4), lean = (r() - 0.5) * 0.5, segs = 8, trunkM = mat("#6e5a45");
  const top = new THREE.Vector3();
  for (let k = 0; k < segs; k++) {
    const u = k / segs, s = new THREE.Mesh(new THREE.CylinderGeometry(0.16 - u * 0.05, 0.2 - u * 0.05, h / segs, 7), trunkM);
    s.position.set(Math.sin(u * 1.2) * lean * h * 0.3, (u + 0.5 / segs) * h, 0); g.add(s);
    top.set(Math.sin(1.2) * lean * h * 0.3, h, 0);
  }
  const crown = new THREE.Group(); crown.position.copy(top); g.add(crown);
  const leafM = new THREE.MeshLambertMaterial({ color: o.color || "#2f6b3a", side: THREE.DoubleSide });
  for (let k = 0; k < 9; k++) {
    const sh = new THREE.Shape(); sh.moveTo(0, 0); sh.quadraticCurveTo(1.6, 0.5, 3.2, -0.6); sh.quadraticCurveTo(1.6, -0.1, 0, 0);
    const leaf = new THREE.Mesh(new THREE.ShapeGeometry(sh), leafM); leaf.rotation.y = (k / 9) * 6.283 + r(); leaf.rotation.z = -0.25 - r() * 0.3; crown.add(leaf);
  }
  const ph = r() * 6.283;
  g.userData.tick = (t) => { crown.rotation.z = Math.sin(t * 0.8 + ph) * 0.05; crown.rotation.x = Math.cos(t * 0.6 + ph) * 0.04; };
  g.scale.setScalar(num(o.scale, 1));
  return g;
};
KIT.palms = (o, terrain) => scatter(o, (r) => KIT.palm({ ...o, seed: Math.floor(r() * 1e6) }, r), terrain);
for (const k of ["tvroom", "datacube", "pipe", "palm", "palms"]) FLIGHT_KIT.add(k);
// racks: a data-centre aisle running from o.pos towards -z, rows of server racks either side with status LEDs.
// o.health [{at, h}] is the share of racks up (0..1): healthy racks blink green and blue, failed ones glow red, and a
// red alarm light pulses when health is low. o.count racks per side.
KIT.racks = (o) => {
  const g = new THREE.Group(), r = rng(num(o.seed, 41)), NR = num(o.count, 14), RW = 0.72, RH = 2.3, RD = 1.15, AIS = num(o.aisle, 1.6);
  const L = NR * RW;
  g.add(box(AIS + 2 * RD + 1.2, 0.05, L + 2, mat("#2a2f36"), 0, -0.025, -L / 2));
  // floor tiles
  const ft = document.createElement("canvas"); ft.width = ft.height = 64; const fx = ft.getContext("2d"); fx.fillStyle = "#3a4048"; fx.fillRect(0, 0, 64, 64); fx.strokeStyle = "#20252b"; fx.lineWidth = 3; fx.strokeRect(0, 0, 64, 64);
  for (let k = 0; k < 9; k++) { fx.fillStyle = "#2c3238"; fx.fillRect(6 + (k % 3) * 20, 6 + Math.floor(k / 3) * 20, 8, 8); }
  const ftex = new THREE.CanvasTexture(ft); ftex.wrapS = ftex.wrapT = THREE.RepeatWrapping; ftex.repeat.set((AIS + 2 * RD + 1.2) / 0.6, (L + 2) / 0.6);
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(AIS + 2 * RD + 1.2, L + 2), new THREE.MeshLambertMaterial({ map: ftex }));
  floor.rotation.x = -Math.PI / 2; floor.position.set(0, 0.002, -L / 2); g.add(floor);
  // the rack faces: a mesh grille texture
  const gc = document.createElement("canvas"); gc.width = 64; gc.height = 192; const gx = gc.getContext("2d");
  gx.fillStyle = "#14171b"; gx.fillRect(0, 0, 64, 192);
  for (let y = 4; y < 192; y += 12) { gx.fillStyle = "#1f242a"; gx.fillRect(3, y, 58, 9); for (let x = 6; x < 58; x += 4) { gx.fillStyle = "#0c0e10"; gx.fillRect(x, y + 2, 2, 5); } }
  const gtex = new THREE.CanvasTexture(gc);
  const body = mat("#1a1e23"), face = new THREE.MeshLambertMaterial({ map: gtex });
  const LEDS = [], PER = 22;
  for (const side of [-1, 1]) for (let k = 0; k < NR; k++) {
    const x = side * (AIS / 2 + RD / 2), z = -RW / 2 - k * RW;
    g.add(box(RD, RH, RW * 0.96, body, x, RH / 2, z));
    const f = new THREE.Mesh(new THREE.PlaneGeometry(RW * 0.86, RH * 0.94), face);
    f.position.set(x - side * (RD / 2 + 0.003), RH / 2, z); f.rotation.y = side > 0 ? -Math.PI / 2 : Math.PI / 2; g.add(f);
    const thr = r();
    for (let q = 0; q < PER; q++) LEDS.push({ x: x - side * (RD / 2 + 0.01), y: 0.18 + (q % 11) * (RH - 0.36) / 10, z: z + (q < 11 ? -0.22 : 0.22) * RW, thr, ph: r() * 6.283, sp: 2 + r() * 9, blue: r() < 0.3 });
  }
  const ledM = new THREE.InstancedMesh(new THREE.SphereGeometry(0.022, 6, 4), new THREE.MeshBasicMaterial({ color: "#ffffff" }), LEDS.length);
  ledM.frustumCulled = false; g.add(ledM);
  const halo = new THREE.InstancedMesh(new THREE.PlaneGeometry(0.16, 0.16), new THREE.MeshBasicMaterial({ color: "#ffffff", map: glowTex(), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0.6 }), LEDS.length);
  halo.frustumCulled = false; g.add(halo);
  // ceiling: cable trays and light strips
  for (const sx of [-1, 1]) g.add(box(0.5, 0.08, L + 1, mat("#5a6068"), sx * (AIS / 2 + RD / 2), RH + 0.35, -L / 2));
  const strips = [];
  for (let k = 0; k < NR; k += 2) { const s = box(0.12, 0.04, RW * 1.6, new THREE.MeshBasicMaterial({ color: "#e8f2ff" }), 0, RH + 0.75, -RW - k * RW); g.add(s); strips.push(s); }
  const lights = [];
  for (let k = 0; k < 3; k++) { const pl = new THREE.PointLight("#cfe4ff", 6, 9, 1.4); pl.position.set(0, RH + 0.5, -L * (k + 0.5) / 3); g.add(pl); lights.push(pl); }
  const alarm = new THREE.PointLight("#ff2a2a", 0, 14, 1.2); alarm.position.set(0, RH + 0.2, -L * 0.5); g.add(alarm);
  const beacon = glow("#ff3a2a", 0.9); beacon.position.set(0, RH + 0.55, -0.4); g.add(beacon);
  const p0 = vec(o.pos); g.position.set(p0[0], p0[1], p0[2]); g.rotation.y = num(o.heading, 0) * DEG; g.userData.abs = true;
  const hk = (o.health || [{ at: 0, h: 1 }]).map((k) => ({ at: num(k.at, 0), h: num(k.h, 1) })).sort((a, b) => a.at - b.at);
  const healthAt = (t) => { let i = 0; while (i < hk.length - 1 && t > hk[i + 1].at) i++; const a = hk[i], b = hk[Math.min(i + 1, hk.length - 1)]; return lerp(a.h, b.h, b === a ? 0 : clamp((t - a.at) / Math.max(1e-6, b.at - a.at))); };
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(1, 1, 1), V = new THREE.Vector3(), CL = new THREE.Color(), E = new THREE.Euler();
  const GREEN = new THREE.Color("#38ff7a"), BLUE = new THREE.Color("#4ab8ff"), RED = new THREE.Color("#ff2a1a"), OFF = new THREE.Color("#101010");
  g.userData.tick = (t) => {
    const h = healthAt(t);
    LEDS.forEach((l, k) => {
      const up = l.thr < h, edge = Math.abs(l.thr - h) < 0.04;
      let c, on;
      if (up && !edge) { on = Math.sin(t * l.sp + l.ph) > -0.3 ? 1 : 0; c = l.blue ? BLUE : GREEN; }
      else if (edge) { on = Math.sin(t * 31 + l.ph) > 0 ? 1 : 0; c = Math.sin(t * 7 + l.ph) > 0 ? GREEN : RED; }
      else { on = Math.sin(t * 3.2 + l.thr * 20) > -0.6 ? 1 : 0.2; c = RED; }
      CL.copy(OFF).lerp(c, on);
      V.set(l.x, l.y, l.z); M.compose(V, Q, S); ledM.setMatrixAt(k, M); ledM.setColorAt(k, CL);
      E.set(0, l.x < 0 ? Math.PI / 2 : -Math.PI / 2, 0); const q2 = new THREE.Quaternion().setFromEuler(E);
      V.x += l.x < 0 ? 0.01 : -0.01; M.compose(V, q2, S); halo.setMatrixAt(k, M); halo.setColorAt(k, CL);
    });
    ledM.instanceMatrix.needsUpdate = halo.instanceMatrix.needsUpdate = true; ledM.instanceColor.needsUpdate = halo.instanceColor.needsUpdate = true;
    const bad = clamp((0.75 - h) / 0.6), pulse = 0.5 + 0.5 * Math.sin(t * 6);
    alarm.intensity = bad * pulse * 22; beacon.material.opacity = bad * (0.3 + 0.7 * pulse);
    lights.forEach((pl) => { pl.intensity = 6 * (0.35 + 0.65 * h); });
    strips.forEach((s) => s.material.color.setRGB(0.55 + 0.45 * h, 0.6 + 0.35 * h, 0.65 + 0.35 * h));
  };
  g.traverse((x) => { if (x.isMesh) x.castShadow = false; });
  return g;
};


// ------------------------------------------------------------------ camera
function makeCamera(keys, W, H, far = 400) {
  const cam = new THREE.PerspectiveCamera(35, W / H, far > 1000 ? 0.5 : 0.1, far);
  const ks = (keys && keys.length ? keys : [{ at: 0, pos: [22, 16, 26], look: [0, -2, -8] }])
    .map((k) => ({ at: num(k.at, 0), pos: new THREE.Vector3(...vec(k.pos, [20, 14, 24])), look: new THREE.Vector3(...vec(k.look, [0, -2, -8])),
                   fov: num(k.fov, 35), ease: k.ease || "inout", follow: k.follow, off: vec(k.offset, [0, 2, 12]),
                   loff: vec(k.look_offset, [0, 0, 0]), shake: num(k.shake, 0), roll: num(k.roll, 0) }))
    .sort((a, b) => a.at - b.at);
  // keys at (almost) the same time are a cut: each run between cuts gets its own spline, so the path never
  // swerves towards the far side of a cut
  const runs = [];
  for (const k of ks) {
    const run = runs[runs.length - 1];
    if (run && k.at - run.keys[run.keys.length - 1].at < 0.02) runs.push({ keys: [k] });
    else if (run) run.keys.push(k);
    else runs.push({ keys: [k] });
  }
  // keys that `follow` an object sit at `offset` from it (turned with its heading) and look at `look_offset` from it
  const at3 = (k, which, out) => {
    if (!k.follow || !FOLLOW.has(k.follow)) return out.copy(which === "pos" ? k.pos : k.look);
    const h = FOLLOW.get(k.follow), o = which === "pos" ? k.off : k.loff, c = Math.cos(h.rotation.y), s = Math.sin(h.rotation.y);
    return out.set(h.position.x + o[0] * c + o[2] * s, h.position.y + o[1], h.position.z - o[0] * s + o[2] * c);
  };
  const A = new THREE.Vector3(), B = new THREE.Vector3();
  for (const r of runs) {
    r.dyn = r.keys.some((k) => k.follow);
    r.pos = r.keys.length > 1 ? new THREE.CatmullRomCurve3(r.keys.map((k) => k.pos), false, "centripetal") : null;
    r.look = r.keys.length > 1 ? new THREE.CatmullRomCurve3(r.keys.map((k) => k.look), false, "centripetal") : null;
  }
  // Where along a shot the camera is: a monotone cubic (Fritsch-Carlson) through (key time, key index), so the
  // camera keeps moving through its keys instead of stopping at each one; it only eases in and out at the ends
  // of a shot. A key with ease "linear" keeps the old constant-speed segments.
  for (const r of runs) {
    const n = r.keys.length, xs = r.keys.map((k) => k.at), ys = r.keys.map((k, i) => i / Math.max(1, n - 1));
    const d = [], m = new Array(n).fill(0);
    for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]));
    for (let i = 1; i < n - 1; i++) {
      if (d[i - 1] <= 0 || d[i] <= 0) { m[i] = 0; continue; }
      const h0 = xs[i] - xs[i - 1], h1 = xs[i + 1] - xs[i], w1 = 2 * h1 + h0, w2 = h1 + 2 * h0;
      m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
    }
    if (n > 1) { m[0] = 0.35 * d[0]; m[n - 1] = 0.35 * d[n - 2]; }
    r.linear = r.keys.some((k) => k.ease === "linear");
    r.param = (t) => {
      if (n < 2 || t <= xs[0]) return 0;
      if (t >= xs[n - 1]) return 1;
      let i = 0;
      while (i < n - 2 && t > xs[i + 1]) i++;
      const h = Math.max(1e-6, xs[i + 1] - xs[i]), u = (t - xs[i]) / h;
      if (r.linear) return (i + u) / (n - 1);
      const u2 = u * u, u3 = u2 * u;
      const s = (2 * u3 - 3 * u2 + 1) * ys[i] + (u3 - 2 * u2 + u) * h * m[i] + (-2 * u3 + 3 * u2) * ys[i + 1] + (u3 - u2) * h * m[i + 1];
      return clamp(s);
    };
    if (r.dyn) { r.dpos = r.keys.map(() => new THREE.Vector3()); r.dlook = r.keys.map(() => new THREE.Vector3()); }
  }
  const tmp = new THREE.Vector3(), tmpL = new THREE.Vector3();
  const catmull = (pts, s, out) => {     // centripetal Catmull-Rom through moving points, evaluated at s in [0, 1]
    if (pts.length === 1) return out.copy(pts[0]);
    return new THREE.CatmullRomCurve3(pts, false, "centripetal").getPoint(s, out);
  };
  return {
    cam,
    update(t) {
      let ri = 0;
      while (ri < runs.length - 1 && t >= runs[ri + 1].keys[0].at) ri++;
      const r = runs[ri], rk = r.keys, n = rk.length;
      const s = r.param(t), f = s * Math.max(1, n - 1), i = Math.min(n - 1, Math.floor(f)), u = f - i;
      const a = rk[i], b = rk[Math.min(i + 1, n - 1)];
      const fov = lerp(a.fov, b.fov, u), shake = lerp(a.shake, b.shake, u), roll = lerp(a.roll, b.roll, u);
      if (r.dyn) {
        rk.forEach((k, q) => { at3(k, "pos", r.dpos[q]); at3(k, "look", r.dlook[q]); });
        catmull(r.dpos, s, tmp); catmull(r.dlook, s, tmpL);
      } else if (n === 1) { tmp.copy(rk[0].pos); tmpL.copy(rk[0].look); }
      else { r.pos.getPoint(s, tmp); r.look.getPoint(s, tmpL); }
      // a gentle handheld drift so held shots never freeze
      tmp.x += Math.sin(t * 0.45) * 0.12; tmp.y += Math.sin(t * 0.37 + 1) * 0.08;
      if (shake) {     // turbulence
        tmp.x += shake * (Math.sin(t * 13.7) * 0.5 + Math.sin(t * 7.1 + 2) * 0.5);
        tmp.y += shake * (Math.sin(t * 11.3 + 1) * 0.6 + Math.sin(t * 5.3) * 0.4);
      }
      cam.position.copy(tmp); cam.lookAt(tmpL);
      cam.userData.focus = tmp.distanceTo(tmpL);
      if (roll) cam.rotateZ(roll * DEG);
      if (cam.fov !== fov) { cam.fov = fov; cam.updateProjectionMatrix(); }
    },
  };
}

// ------------------------------------------------------------------ world
// ------------------------------------------------------------------ post: the finishing pass on every frame
// The frame is drawn exactly as before (tone mapping, sRGB), copied, and then finished on top of that copy:
// ambient occlusion (contact shadows in creases and where things meet the ground, at half resolution), an optional
// depth of field, a soft bloom on the brightest highlights only, and a light grade (contrast, saturation, warmth,
// vignette, a touch of lens fringe, optional grain). Pill tags live on their own layer and are drawn after the
// finish, so they stay crisp. world.look.post = false turns all of it off; look.post = {ao, bloom, dof, grade}
// tunes or disables each part (dof: {focus (distance, default the camera's look distance), aperture, maxblur}).
const OVERLAY = 1;
const GRADE = {
  uniforms: { tDiffuse: { value: null }, contrast: { value: 1.06 }, saturation: { value: 1.08 }, warmth: { value: 0 },
              vignette: { value: 0.3 }, grain: { value: 0 }, fringe: { value: 0.0008 }, seed: { value: 0 }, aspect: { value: 9 / 16 } },
  vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: `
    uniform sampler2D tDiffuse; uniform float contrast, saturation, warmth, vignette, grain, fringe, seed, aspect;
    varying vec2 vUv;
    float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + seed) * 43758.5453); }
    void main() {
      vec2 d = vUv - 0.5;
      vec3 c;
      c.r = texture2D(tDiffuse, vUv + d * fringe).r;
      c.g = texture2D(tDiffuse, vUv).g;
      c.b = texture2D(tDiffuse, vUv - d * fringe).b;
      c = (c - 0.5) * contrast + 0.5;
      float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
      c = mix(vec3(l), c, saturation);
      c += vec3(warmth, warmth * 0.35, -warmth) * 0.06;
      vec2 v = d * vec2(aspect, 1.0) * 1.6;
      c *= 1.0 - vignette * smoothstep(0.35, 1.25, dot(v, v) * 1.6);
      if (grain > 0.0) c += (hash(vUv * 1000.0) - 0.5) * grain;
      gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
    }`,
};
const SOURCE = {   // hands the copied frame to the composer unchanged
  uniforms: { tDiffuse: { value: null }, src: { value: null } },
  vertexShader: GRADE.vertexShader,
  fragmentShader: "uniform sampler2D src; varying vec2 vUv; void main() { gl_FragColor = texture2D(src, vUv); }",
};
let FX = null;
function makePost(look, W, H) {
  const P = look.post === false ? null : (typeof look.post === "object" ? look.post : {});
  if (!P) return null;
  const comp = new EffectComposer(R, new T3.WebGLRenderTarget(W, H, { type: T3.HalfFloatType }));
  comp.setPixelRatio(1);
  comp.setSize(W, H);
  const frameTex = new T3.FramebufferTexture(W, H);
  const src = new ShaderPass(SOURCE);
  src.uniforms.src.value = frameTex;
  comp.addPass(src);
  let ao = null;
  if (P.ao !== false) {
    const A = typeof P.ao === "object" ? P.ao : {};
    const res = num(A.res, 0.5);
    ao = new GTAOPass(SCENE, CAM.cam, Math.round(W * res), Math.round(H * res));
    ao.output = GTAOPass.OUTPUT.Default;
    ao.blendIntensity = num(A.intensity, 0.7);
    ao.updateGtaoMaterial({ radius: num(A.radius, 0.5), distanceExponent: 1, thickness: num(A.thickness, 1), scale: 1, samples: num(A.samples, 8), screenSpaceRadius: true });   // radius in screen terms, so it suits any world scale
    ao.updatePdMaterial({ lumaPhi: 10, depthPhi: 2, normalPhi: 3, radius: 4, rings: 2, samples: 8 });
    // sky domes, glows, clouds, water and anything see-through are not solid: keep them out of the occlusion
    const hidden = [];
    ao._overrideVisibility = function () {
      SCENE.traverse((m) => {
        if (!m.visible) return;
        const mt = m.material;
        if (m.isPoints || m.isLine || m.isSprite || m.userData.noAO || (mt && (mt.transparent || mt.side === T3.BackSide || mt.depthWrite === false))) {
          m.visible = false; hidden.push(m);
        }
      });
    };
    ao._restoreVisibility = function () { for (const m of hidden) m.visible = true; hidden.length = 0; };
    comp.addPass(ao);
    ao.setSize(Math.round(W * res), Math.round(H * res));
  }
  let dof = null;
  if (P.dof) {
    const D = typeof P.dof === "object" ? P.dof : {};
    dof = new BokehPass(SCENE, CAM.cam, { focus: num(D.focus, 20), aperture: num(D.aperture, 0.00012), maxblur: num(D.maxblur, 0.006) });
    dof.userData = { auto: D.focus === undefined };
    comp.addPass(dof);
  }
  if (P.bloom !== false) {
    const B = typeof P.bloom === "object" ? P.bloom : {};
    comp.addPass(new UnrealBloomPass(new T3.Vector2(W, H), num(B.strength, 0.28), num(B.radius, 0.35), num(B.threshold, 0.93)));
  }
  const grade = new ShaderPass(GRADE);
  const G = typeof P.grade === "object" ? P.grade : {};
  for (const k of ["contrast", "saturation", "warmth", "vignette", "grain", "fringe"]) if (typeof G[k] === "number") grade.uniforms[k].value = G[k];
  grade.uniforms.aspect.value = W / H;
  if (P.grade === false) { grade.uniforms.contrast.value = 1; grade.uniforms.saturation.value = 1; grade.uniforms.vignette.value = 0; grade.uniforms.fringe.value = 0; }
  comp.addPass(grade);
  return { comp, frameTex, ao, dof, grade, origin: new T3.Vector2(0, 0) };
}

// draw one frame: the world, then the finish, then the tags on top
function draw(t) {
  const cam = CAM.cam;
  if (!FX) { cam.layers.enableAll(); R.render(SCENE, cam); return; }
  cam.layers.set(0);
  R.render(SCENE, cam);
  R.copyFramebufferToTexture(FX.frameTex, FX.origin);
  if (FX.dof && FX.dof.userData.auto) FX.dof.uniforms.focus.value = num(cam.userData.focus, 20);
  FX.grade.uniforms.seed.value = (t * 7.31) % 13;
  const au = R.shadowMap.autoUpdate;
  R.shadowMap.autoUpdate = false;
  FX.comp.render();
  R.shadowMap.autoUpdate = au;
  // tags: same camera, overlay layer only, drawn over the finished frame
  const bg = SCENE.background, fog = SCENE.fog, ac = R.autoClear;
  SCENE.background = null; R.autoClear = false;
  cam.layers.set(OVERLAY);
  R.render(SCENE, cam);
  SCENE.background = bg; SCENE.fog = fog; R.autoClear = ac;
  cam.layers.set(0);
}

let R = null, SCENE = null, CAM = null, TERRAIN = null, ITEMS = [], QUALITY = 0.9;

const TONE = { neutral: T3.NeutralToneMapping, aces: T3.ACESFilmicToneMapping, agx: T3.AgXToneMapping };
async function setup(world, opts = {}) {
  const W = Math.round(num(opts.width, 1080)), H = Math.round(num(opts.height, 1920));
  QUALITY = num(opts.quality, 0.9);
  const canvas = document.getElementById("c");
  if (!R) {
    R = new THREE.WebGLRenderer({ canvas, antialias: opts.antialias !== false, preserveDrawingBuffer: true });
    R.shadowMap.enabled = true;
    R.shadowMap.type = THREE.PCFShadowMap;
    R.outputColorSpace = THREE.SRGBColorSpace;
    R.toneMapping = THREE.NeutralToneMapping;
  }
  const look = world.look || {};
  if (!!look.pbr !== PBR) MAT.clear();
  LOOK = look; PBR = !!look.pbr;
  DETAIL.amt.value = look.detail === false ? 0 : num(look.detail, 0.14);
  DETAIL.scale.value = num(look.detail_scale, 0.6);
  R.toneMapping = TONE[look.tone] || T3.NeutralToneMapping;
  await preload(world);
  R.setPixelRatio(1);
  R.setSize(W, H, false);
  R.shadowMap.enabled = world.shadows !== false;
  const style = { ...STYLES[world.style] || STYLES.desert, ...(world.style_overrides || {}) };
  SCENE = new THREE.Scene();
  SCENE.background = new THREE.Color(style.sky);
  if (style.fog) SCENE.fog = new THREE.Fog(style.sky, style.fog[0], style.fog[1]);
  SCENE.add(new THREE.HemisphereLight(style.hemiSky, style.hemiGround, style.hemiI));
  SCENE.add(new THREE.AmbientLight("#ffffff", num(style.ambient, 0.45)));   // lifts the shade inside deep pits
  const sun = new THREE.DirectionalLight(style.sunColor, style.sunI);
  sun.position.set(...style.sun);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const ext = num((world.terrain || {}).width, 40) * 0.75;
  Object.assign(sun.shadow.camera, { left: -ext, right: ext, top: ext, bottom: -ext, near: 1, far: 140 });
  sun.shadow.bias = -0.0006;
  sun.shadow.normalBias = 0.02;
  if (look.soft) sun.shadow.radius = num(look.soft, 3);
  if (num(world._extent, 0) > ext) Object.assign(sun.shadow.camera, { left: -world._extent, right: world._extent, top: world._extent, bottom: -world._extent, far: 220 });
  sun.target.position.set(0, -2, -10);
  SCENE.add(sun); SCENE.add(sun.target);

  STYLE = style;
  TERRAIN = null; ITEMS = [];
  FOLLOW.clear(); POST.length = 0; ENV = null; OCEAN = null; CLOUD_MAT = null;
  LIGHTS = { hemi: SCENE.children.find((c) => c.isHemisphereLight), amb: SCENE.children.find((c) => c.isAmbientLight), sun };
  ENV = makeEnv(world, style);
  if (world.terrain !== false) {
    TERRAIN = makeTerrain(world.terrain || {}, style);
    SCENE.add(TERRAIN.group); SCENE.add(TERRAIN.aprons);
  }
  for (const o of world.objects || []) {
    const make = KIT[o.type];
    if (!make) { console.warn("world3d: unknown object type " + o.type); continue; }
    const inner = make(o, TERRAIN);
    if (typeof o.mag === "number" && o.mag !== 1) inner.scale.multiplyScalar(o.mag);   // any object, scaled up or down
    if (!FLIGHT_KIT.has(o.type)) shadow(inner, o.cast !== false, true);
    const holder = new THREE.Group();
    holder.add(inner);
    const p = inner.userData.abs ? [0, 0, 0] : inner.userData.pos || vec(o.pos || [o.x, o.y, o.z], [0, 0, 0]);
    holder.userData.base = new THREE.Vector3(...p);
    holder.position.copy(holder.userData.base);
    holder.rotation.y = num(o.rot, 0) * Math.PI / 180;
    if (inner.userData.stagger) holder.userData.stagger = inner.userData.stagger;
    SCENE.add(holder);
    const it = { o, holder, inner };
    if (o.type !== "person" && Array.isArray(o.path) && o.path.length >= 2) it.follow = follower(o, holder);
    else if (Array.isArray(o.track) && o.track.length) it.follow = tracker(o, holder);
    if (o.id !== undefined) FOLLOW.set(String(o.id), holder);
    ITEMS.push(it);
  }
  CAM = makeCamera(world.camera, W, H, num(world.far, 400));
  if (FX) { FX.comp.dispose(); FX.frameTex.dispose(); }
  FX = makePost(look, W, H);
  return { objects: ITEMS.length, width: W, height: H, post: !!FX };
}

// Any object with a `path` and a {from, to} window travels along it (constant speed, eased at the ends), facing
// its direction of travel; `pitch: true` also tilts it with the slope (a sledge on a ramp).
function follower(o, holder) {
  const pts = o.path.map((p) => vec(p)), acc = [0];
  for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]));
  const total = acc[acc.length - 1] || 1, yaw0 = (num(o.rot, 0) * Math.PI) / 180;
  holder.rotation.order = "YXZ";
  return (t) => {
    const p = o.from === undefined ? 0 : (o.ease === "linear" ? prog({ from: o.from, to: o.to }, t) : easeInOut(prog({ from: o.from, to: o.to }, t)));
    const d = p * total;
    let i = 0;
    while (i < pts.length - 2 && acc[i + 1] < d) i++;
    const a = pts[i], b = pts[i + 1], u = clamp((d - acc[i]) / Math.max(1e-6, acc[i + 1] - acc[i]));
    holder.userData.base.set(lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u));
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
    if (o.face !== false) holder.rotation.y = Math.atan2(dx, dz) + yaw0;
    if (o.pitch) holder.rotation.x = -Math.atan2(dy, Math.hypot(dx, dz));
  };
}

// o.scale_keys [{at, s: [x, y, z] or a number}]: the object's scale eased between keys (stretching, squashing, growing)
function scaleAt(keys, t) {
  const ks = keys.map((k) => ({ at: num(k.at, 0), s: Array.isArray(k.s) ? vec(k.s, [1, 1, 1]) : [num(k.s, 1), num(k.s, 1), num(k.s, 1)] })).sort((a, b) => a.at - b.at);
  if (!ks.length) return [1, 1, 1];
  if (t <= ks[0].at) return ks[0].s;
  for (let i = 0; i < ks.length - 1; i++) {
    if (t < ks[i + 1].at) { const u = easeInOut((t - ks[i].at) / Math.max(1e-6, ks[i + 1].at - ks[i].at)); return [0, 1, 2].map((j) => lerp(ks[i].s[j], ks[i + 1].s[j], u)); }
  }
  return ks[ks.length - 1].s;
}

function update(t) {
  applyEnv(t);
  if (TERRAIN) TERRAIN.update(t);
  for (const it of ITEMS) {
    if (it.follow) it.follow(t);
    applyBuild(it.holder, it.o, t);
    if (it.o.scale_keys) { const k = scaleAt(it.o.scale_keys, t); it.holder.scale.x *= k[0]; it.holder.scale.y *= k[1]; it.holder.scale.z *= k[2]; }
    if (it.inner.userData.tick) it.inner.userData.tick(t);
  }
  CAM.update(t);
  postFrame(t);
}

function frame(t, type = "image/jpeg") {
  update(t);
  draw(t);
  return R.domElement.toDataURL(type, QUALITY);
}

function renderOnly(t) {   // profiling: draw a frame and wait for it, without encoding it
  update(t);
  draw(t);
  const gl = R.getContext(), px = new Uint8Array(4);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return px[0];
}

function benchSplit(t) {   // profiling: time update() and render() separately
  const a = performance.now(); update(t); const b = performance.now();
  draw(t); const gl = R.getContext(), px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const c = performance.now(); return [Math.round(b - a), Math.round(c - b), R.info.render.calls];
}
function bench(mode) {   // profiling switches: "base", "noshadow", "noaa" (needs a fresh renderer), "info"
  if (mode === "noshadow") { R.shadowMap.enabled = false; SCENE.traverse((m) => { if (m.material) m.material.needsUpdate = true; }); }
  if (mode === "base") { R.shadowMap.enabled = true; SCENE.traverse((m) => { if (m.material) m.material.needsUpdate = true; }); }
  return { calls: R.info.render.calls, tris: R.info.render.triangles, meshes: (() => { let n = 0; SCENE.traverse((m) => { if (m.isMesh) n++; }); return n; })() };
}

// ---------------- planet: a textured world drawn on a canvas at build time. o.kind "rocky" (noise terrain and craters in o.colors) or
// "banded" (gas-giant stripes with turbulence in o.colors); o.r radius, o.ring [inner, outer, colour] for Saturn's
// rings, o.spin turns per second, o.tilt degrees, o.halo a soft atmosphere glow colour (o.halo_size, o.halo_opacity),
// o.glow true for a star (unlit and bright enough to bloom).
KIT.planet = (o) => {
  const R = num(o.r, 10), r = rng(num(o.seed, 5)), g = new THREE.Group();
  const W = 1024, H = 512, c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d"), cols = o.colors || ["#9a9590", "#7d7873", "#b5afa8"];
  const n1 = vnoise(num(o.seed, 5), 6), n2 = vnoise(num(o.seed, 5) + 11, 24);
  const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
  const P = cols.map(hex), img = x.createImageData(W, H);
  const pick = (f) => { f = clamp(f, 0, 0.9999) * (P.length - 1); const i = Math.floor(f), u = f - i; return [0, 1, 2].map((j) => lerp(P[i][j], P[i + 1][j], u)); };
  for (let yy = 0; yy < H; yy++) {
    for (let xx = 0; xx < W; xx++) {
      const u = xx / W, v = yy / H;
      let f;
      if (o.kind === "banded") {
        const warp = n1(u * 6, v * 3) * 0.08 + n2(u * 24, v * 12) * 0.02;
        f = 0.5 + 0.5 * Math.sin((v + warp) * Math.PI * num(o.bands, 14) + Math.sin(v * 9) * 1.5);
      } else {
        f = clamp(n1(u * 8, v * 4) * 0.7 + n2(u * 32, v * 16) * 0.3, 0, 1);
      }
      const p = pick(f), k = (yy * W + xx) * 4;
      img.data[k] = p[0]; img.data[k + 1] = p[1]; img.data[k + 2] = p[2]; img.data[k + 3] = 255;
    }
  }
  x.putImageData(img, 0, 0);
  if (o.kind !== "banded") {            // craters: dark rims with lit floors
    for (let k = 0; k < num(o.craters, 160); k++) {
      const cx = r() * W, cy = H * (0.1 + 0.8 * r()), cr = 2 + Math.pow(r(), 3) * 26;
      x.fillStyle = "rgba(0,0,0,0.22)"; x.beginPath(); x.ellipse(cx, cy, cr, cr, 0, 0, 6.283); x.fill();
      x.fillStyle = "rgba(255,255,255,0.10)"; x.beginPath(); x.ellipse(cx - cr * 0.15, cy - cr * 0.15, cr * 0.72, cr * 0.72, 0, 0, 6.283); x.fill();
    }
  }
  if (o.spot) {                          // a great storm
    const [su, sv, sw, sc] = o.spot;
    x.fillStyle = sc || "#c46a42"; x.beginPath(); x.ellipse(su * W, sv * H, sw * W, sw * W * 0.55, 0, 0, 6.283); x.fill();
  }
  const tex = new T3.CanvasTexture(c); tex.colorSpace = T3.SRGBColorSpace;
  const body = new THREE.Mesh(new T3.SphereGeometry(R, 96, 64), o.glow
    ? new T3.MeshBasicMaterial({ map: tex, toneMapped: false, color: new T3.Color(1.6, 1.5, 1.3) })
    : new THREE.MeshLambertMaterial({ map: tex, noDetail: true }));
  const tilt = new THREE.Group(); tilt.rotation.z = (num(o.tilt, 0) * Math.PI) / 180; tilt.add(body); g.add(tilt);
  if (o.ring) {
    const [ri, ro, rc] = o.ring;
    const rcv = document.createElement("canvas"); rcv.width = 512; rcv.height = 8;
    const rx = rcv.getContext("2d");
    for (let k = 0; k < 512; k++) { rx.fillStyle = rc || "#d8c8a0"; rx.globalAlpha = 0.25 + 0.6 * Math.abs(Math.sin(k * 0.09) * Math.sin(k * 0.031)); rx.fillRect(k, 0, 1, 8); }
    const rt = new T3.CanvasTexture(rcv); rt.colorSpace = T3.SRGBColorSpace;
    const geo = new T3.RingGeometry(R * ri, R * ro, 160, 1);
    const pos = geo.attributes.position, uv = geo.attributes.uv;
    for (let k = 0; k < pos.count; k++) { const d = Math.hypot(pos.getX(k), pos.getY(k)); uv.setXY(k, (d - R * ri) / (R * (ro - ri)), 0.5); }
    const ring = new T3.Mesh(geo, new T3.MeshBasicMaterial({ map: rt, transparent: true, side: T3.DoubleSide, depthWrite: false }));
    ring.rotation.x = -Math.PI / 2 + 0.35; tilt.add(ring);
  }
  if (o.halo) { const h = glow(o.halo, R * num(o.halo_size, 2.6)); h.material.opacity = num(o.halo_opacity, 0.45); g.add(h); }
  const sp = num(o.spin, 0.01);
  g.userData.tick = (t) => { body.rotation.y = t * sp * 6.283; };
  return g;
};

// ================================================================== mountaineering kit (Everest, December 2026)
// massif: one heightfield mesh for mountains, snowfields, ice walls and cloud seas. Local units are metres-ish.
// o.size [w, d] and o.n (grid cells per side); o.peaks [[x, z, h, r, sharp], ...] (each peak a ridged pyramid, the
// highest wins); o.ridges (main ridges per peak, 3); o.amp (rolling noise height everywhere), o.noise_scale;
// o.incline (degrees: the ground rises towards -z, for an ice face); o.flat [x, z, r, y] pads levelled to y (a tent
// ledge); o.palette "snow" (rock below o.snowline, snow on gentle slopes above), "ice", "moraine", "rock" or "cloud";
// o.snowline (absolute height); o.crest {x, base, incline, side} adds a knife-edge ridge rising towards -z.
// The surface is coloured by slope and height, so faces read as rock and snow.
const PALETTES = {
  snow: { snow: "#eef2f7", snow2: "#c9d6e4", rock: "#3e4046", rock2: "#5e6067", slope: 0.42, line: 0.16 },
  ice: { snow: "#e9f2f9", snow2: "#bcd6ea", rock: "#8fb6d6", rock2: "#a9c9e2" },
  moraine: { snow: "#eef2f6", snow2: "#cfd7e0", rock: "#6b6560", rock2: "#8a827a" },
  rock: { snow: "#e8ecf1", snow2: "#c3ccd6", rock: "#4f4a46", rock2: "#77706a" },
  cloud: { snow: "#f4f7fb", snow2: "#c8d4e4", rock: "#bccadb", rock2: "#e6edf5" },
  forest: { snow: "#58813f", snow2: "#466c34", rock: "#3b5530", rock2: "#5a7a45", slope: 0.0, line: 0 },
};
function massifHeight(o) {
  const peaks = (o.peaks || []).map((p) => ({ x: num(p[0], 0), z: num(p[1], 0), h: num(p[2], 100), r: num(p[3], 120), k: num(p[4], 1.6) }));
  const n1 = vnoise(num(o.seed, 3), 64), n2 = vnoise(num(o.seed, 3) + 7, 64), r = rng(num(o.seed, 3) + 1);
  const ridges = num(o.ridges, 3), phases = peaks.map(() => r() * 6.283), amp = num(o.amp, 0), ns = num(o.noise_scale, 0.012);
  const inc = Math.tan(num(o.incline, 0) * Math.PI / 180), flats = o.flat || [];
  const RA = num(o.ridge_amt, 1), WA = num(o.warp, 1), CA = num(o.crag, 1); const CR = o.crest || null;   // 0 makes peak tips exactly o.peaks heights
  const fbm = (x, z) => n1(x * ns * 64 / 64, z * ns) * 0.6 + n2(x * ns * 2.7, z * ns * 2.7) * 0.3 + n1(x * ns * 7.3 + 3, z * ns * 7.3) * 0.1;
  return (x, z) => {
    let H = amp * (fbm(x, z) - 0.5) * 2 + inc * -z;
    peaks.forEach((p, i) => {
      const dx = x - p.x, dz = z - p.z, d = Math.hypot(dx, dz), th = Math.atan2(dz, dx);
      const ridge = 1 + RA * (0.28 * Math.pow(Math.abs(Math.cos(ridges * th / 2 + phases[i])), 3) - 0.12);
      const warp = 1 + (n2(x * 0.004 + i * 3, z * 0.004) - 0.5) * 0.35 * WA;
      const s = clamp(1 - d / (p.r * ridge * warp));
      if (s <= 0) return;
      const crag = CA * ((n1(x * 0.02 + i, z * 0.02) - 0.5) * 0.16 + (n2(x * 0.07, z * 0.07 + i) - 0.5) * 0.05);
      H = Math.max(H, p.h * Math.pow(s, p.k) * (1 + crag * (1 - s * 0.6)));
    });
    if (CR) H = Math.max(H, num(CR.base, 0) + Math.tan(num(CR.incline, 12) * Math.PI / 180) * -z - num(CR.side, 1.1) * Math.abs(x - num(CR.x, 0))
                             - CA * (n1(x * 0.05, z * 0.05) - 0.5) * 2 * Math.min(1, Math.abs(x - num(CR.x, 0)) * 0.08));
    for (const f of flats) {   // [x, z, r, y]: a levelled pad that blends out over half its radius
      const d = Math.hypot(x - f[0], z - f[1]), w = 1 - smooth(clamp((d - f[2]) / (f[2] * 0.5)));
      if (w > 0) H = lerp(H, f[3], w);
    }
    return H;
  };
}
KIT.massif = (o) => {
  const [W, D] = vec(o.size, [800, 800, 0]), n = Math.round(num(o.n, 160));
  const geo = new T3.PlaneGeometry(W, D, n, n); geo.rotateX(-Math.PI / 2);
  const Hf = massifHeight(o), P = PALETTES[o.palette || "snow"], pos = geo.attributes.position;
  const ys = new Float32Array(pos.count);
  for (let k = 0; k < pos.count; k++) { ys[k] = Hf(pos.getX(k), pos.getZ(k)); pos.setY(k, ys[k]); }
  geo.computeVertexNormals();
  const nrm = geo.attributes.normal, cols = new Float32Array(pos.count * 3), nz = vnoise(num(o.seed, 3) + 13, 64);
  const cS = new T3.Color(P.snow), cS2 = new T3.Color(P.snow2), cR = new T3.Color(P.rock), cR2 = new T3.Color(P.rock2), c = new T3.Color(), c2 = new T3.Color();
  let hmax = 1; for (const y of ys) hmax = Math.max(hmax, y);
  const snowline = num(o.snowline, o.palette === "ice" || o.palette === "cloud" ? -1e9 : hmax * num(P.line, 0.32));
  for (let k = 0; k < pos.count; k++) {
    const x = pos.getX(k), z = pos.getZ(k), y = ys[k], ny = nrm.getY(k), jitter = nz(x * 0.01, z * 0.01) - 0.5;
    c2.copy(cR).lerp(cR2, 0.5 + 0.5 * Math.sin(y * 0.08 + jitter * 6));          // rock in strata
    c.copy(cS).lerp(cS2, clamp((1 - ny) * 1.6 + jitter * 0.4));                     // snow, bluer on steeper faces
    const steep = o.palette === "cloud" ? 1 : smooth(clamp((ny - num(o.snow_slope, num(P.slope, 0.62)) - jitter * 0.25) / 0.12));
    const high = smooth(clamp((y - snowline + jitter * hmax * 0.12) / Math.max(1, hmax * 0.06)));
    c2.lerp(c, o.palette === "ice" ? 0.55 + 0.45 * steep : steep * high);
    cols[3 * k] = c2.r; cols[3 * k + 1] = c2.g; cols[3 * k + 2] = c2.b;
  }
  geo.setAttribute("color", new T3.BufferAttribute(cols, 3));
  const m = new THREE.Mesh(geo, o.palette === "cloud"
    ? new T3.MeshLambertMaterial({ vertexColors: true, emissive: new T3.Color(o.glow || "#000000") })
    : new THREE.MeshLambertMaterial({ vertexColors: true }));
  if (o.palette === "cloud") { m.userData.noAO = true; m.castShadow = false; }
  const g = new THREE.Group(); g.add(m);
  g.userData.heightAt = Hf;
  return g;
};

// tent: a dome tent about 2.2 m across (o.s scales it), o.color fly colour, a dark door on +z
KIT.tent = (o) => {
  const s = num(o.s, 1), g = new THREE.Group(), col = o.color || "#f2b01e";
  const dome = new THREE.Mesh(new T3.SphereGeometry(1, 18, 9, 0, Math.PI * 2, 0, Math.PI / 2), mat(col));
  dome.scale.set(1.15 * s, 0.85 * s, 0.95 * s); g.add(dome);
  const door = new THREE.Mesh(new T3.SphereGeometry(1.002, 10, 6, -0.5, 1.0, 0.55, 1.0), mat(o.door || "#2a2622"));
  door.scale.copy(dome.scale); door.rotation.y = 0; g.add(door);
  const poleM = mat(o.pole || "#3a3a3a");
  for (const a of [Math.PI / 4, -Math.PI / 4]) {
    const arc = new THREE.Mesh(new T3.TorusGeometry(1.005, 0.018, 4, 24, Math.PI), poleM);
    arc.scale.set(1.15 * s, 0.85 * s, 1); arc.rotation.y = a; g.add(arc);
  }
  const fly = new THREE.Mesh(new T3.CylinderGeometry(1.25 * s, 1.3 * s, 0.08 * s, 18), mat(shade(col, 0.8)));
  fly.position.y = 0.04 * s; g.add(fly);
  return g;
};

// prayerflags: strings of Tibetan prayer flags between o.points [[x,y,z], ...] (world positions), sagging, fluttering
KIT.prayerflags = (o) => {
  const g = new THREE.Group(), pts = (o.points || []).map((p) => vec(p)), cols = ["#2f6fd6", "#f4f4f0", "#d8332f", "#2e9d4c", "#f2c81f"];
  const flags = [], fs = num(o.size, 0.34), gap = num(o.gap, 0.42), sag = num(o.sag, 0.08), lineM = new T3.LineBasicMaterial({ color: "#d9d2c3" });
  let ci = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], L = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]), N = Math.max(2, Math.floor(L / gap));
    const at = (u) => [lerp(a[0], b[0], u), lerp(a[1], b[1], u) - sag * L * 4 * u * (1 - u), lerp(a[2], b[2], u)];
    const lp = []; for (let k = 0; k <= 24; k++) lp.push(new T3.Vector3(...at(k / 24)));
    g.add(new T3.Line(new T3.BufferGeometry().setFromPoints(lp), lineM));
    const yaw = Math.atan2(b[0] - a[0], b[2] - a[2]);
    for (let k = 1; k < N; k++) {
      const p = at(k / N), f = new THREE.Mesh(new T3.PlaneGeometry(fs * 0.8, fs), new T3.MeshLambertMaterial({ color: cols[ci++ % 5], side: T3.DoubleSide }));
      f.geometry.translate(0, -fs / 2, 0);
      f.position.set(...p); f.rotation.y = yaw + Math.PI / 2; flags.push(f); g.add(f);
    }
  }
  g.userData.abs = true;
  const wind = num(o.wind, 1);
  g.userData.tick = (t) => flags.forEach((f, k) => { f.rotation.x = Math.sin(t * 5.3 * wind + k * 0.9) * 0.35 * wind + 0.25 * wind; });
  return g;
};

// climber: a high-altitude climber in a down suit, about 1.8 m tall, facing +z. o.suit, o.pants, o.helmet, o.pack;
// o.oxygen (a bottle on the pack and a mask), o.lamp (a headlamp glow), o.walk (legs and arms swing, steps per
// second), o.pose "climb" (arms up on the rope), o.axe (an ice axe in the right hand), o.s scale
KIT.climber = (o) => {
  const s = num(o.s, 1), g = new THREE.Group(), suit = o.suit || "#f0642a", pants = o.pants || suit;
  const M = (c) => mat(c);
  const leg = (x) => {
    const hip = new THREE.Group(); hip.position.set(x * s, 0.88 * s, 0);
    const th = new THREE.Mesh(new T3.CylinderGeometry(0.11 * s, 0.1 * s, 0.82 * s, 8), M(pants)); th.position.y = -0.41 * s; hip.add(th);
    const boot = box(0.17 * s, 0.14 * s, 0.3 * s, M(o.boots || "#e8e2d4"), 0, -0.82 * s, 0.05 * s); hip.add(boot);
    g.add(hip); return hip;
  };
  const L = leg(-0.12), R = leg(0.12);
  const torso = new THREE.Mesh(new T3.CapsuleGeometry(0.25 * s, 0.42 * s, 4, 10), M(suit)); torso.position.y = 1.22 * s; g.add(torso);
  const band = new THREE.Mesh(new T3.CylinderGeometry(0.26 * s, 0.26 * s, 0.06 * s, 12), M(o.harness || "#2b2f3a")); band.position.y = 0.97 * s; g.add(band);
  const head = new THREE.Mesh(new T3.SphereGeometry(0.15 * s, 12, 10), M(o.hood || shade(suit, 0.9))); head.position.y = 1.7 * s; g.add(head);
  const helm = new THREE.Mesh(new T3.SphereGeometry(0.165 * s, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), M(o.helmet || "#f5d21f")); helm.position.y = 1.73 * s; g.add(helm);
  const gog = box(0.24 * s, 0.075 * s, 0.06 * s, M("#14161c"), 0, 1.71 * s, 0.13 * s); g.add(gog);
  const pack = box(0.4 * s, 0.55 * s, 0.24 * s, M(o.pack || "#33476a"), 0, 1.2 * s, -0.3 * s); g.add(pack);
  if (o.oxygen) {
    const bot = new THREE.Mesh(new T3.CylinderGeometry(0.06 * s, 0.06 * s, 0.42 * s, 10), M("#d9532b")); bot.position.set(0.1 * s, 1.42 * s, -0.4 * s); g.add(bot);
    const mask = box(0.14 * s, 0.1 * s, 0.08 * s, M("#2a2d33"), 0, 1.62 * s, 0.15 * s); g.add(mask);
  }
  if (o.lamp) { const gl = glow(o.lamp === true ? "#fff3cf" : o.lamp, 0.9 * s); gl.position.set(0, 1.78 * s, 0.2 * s); g.add(gl); }
  const arm = (x) => {
    const sh = new THREE.Group(); sh.position.set(x * s, 1.48 * s, 0);
    const a = new THREE.Mesh(new T3.CylinderGeometry(0.08 * s, 0.075 * s, 0.62 * s, 8), M(suit)); a.position.y = -0.31 * s; sh.add(a);
    const mitt = new THREE.Mesh(new T3.SphereGeometry(0.085 * s, 8, 6), M(o.mitts || "#1f2228")); mitt.position.y = -0.64 * s; sh.add(mitt);
    g.add(sh); return sh;
  };
  const LA = arm(-0.33), RA = arm(0.33);
  if (o.axe) {
    const axe = new THREE.Group();
    axe.add(box(0.035 * s, 0.6 * s, 0.035 * s, M("#30343a"), 0, -0.3 * s, 0));
    axe.add(box(0.3 * s, 0.05 * s, 0.05 * s, M("#9aa1aa"), 0.05 * s, 0, 0));
    axe.position.set(0, -0.64 * s, 0.05 * s); RA.add(axe);
  }
  const climb = o.pose === "climb", rate = num(o.walk, 0);
  if (climb) { LA.rotation.x = -2.5; RA.rotation.x = -2.1; }
  else { LA.rotation.z = -0.12; RA.rotation.z = 0.12; }
  g.userData.tick = (t) => {
    if (!rate) return;
    const ph = Math.sin(t * rate * Math.PI);
    L.rotation.x = ph * 0.45; R.rotation.x = -ph * 0.45;
    if (climb) { LA.rotation.x = -2.5 + ph * 0.25; RA.rotation.x = -2.1 - ph * 0.25; }
    else { LA.rotation.x = -ph * 0.35; RA.rotation.x = ph * 0.35; }
    g.position.y = Math.abs(Math.cos(t * rate * Math.PI)) * 0.03 * s;
  };
  return g;
};

// seracs: a jumble of ice blocks (the Khumbu Icefall) over an area o.size [w, d], o.n blocks of o.min..o.max metres
KIT.seracs = (o) => {
  const r = rng(num(o.seed, 9)), [W, D] = vec(o.size, [60, 60, 0]), n = num(o.n, 60), g = new THREE.Group();
  const cols = o.colors || ["#eef5fb", "#dbeaf6", "#c4dcef", "#f6f9fc"], lo = num(o.min, 1.5), hi = num(o.max, 7);
  const keep = o.keep_clear || [];   // [[x, z, r], ...] areas left open (a path, a crevasse)
  for (let k = 0; k < n; k++) {
    const x = (r() - 0.5) * W, z = (r() - 0.5) * D;
    if (keep.some((c) => Math.hypot(x - c[0], z - c[1]) < c[2])) continue;
    const sz = lo + Math.pow(r(), 2) * (hi - lo), h = sz * (0.6 + r() * 0.9);
    const b = new THREE.Mesh(new T3.BoxGeometry(sz * (0.7 + r() * 0.6), h, sz * (0.7 + r() * 0.6)), mat(cols[Math.floor(r() * cols.length)]));
    b.position.set(x, h * 0.3, z); b.rotation.set((r() - 0.5) * 0.5, r() * 3, (r() - 0.5) * 0.5);
    g.add(b);
  }
  return g;
};

// rope: a fixed line through o.points (world positions), o.color, o.r thickness
KIT.rope = (o) => {
  const pts = (o.points || []).map((p) => new T3.Vector3(...vec(p)));
  const g = new THREE.Group();
  if (pts.length >= 2) g.add(new THREE.Mesh(new T3.TubeGeometry(new T3.CatmullRomCurve3(pts), Math.max(16, pts.length * 12), num(o.r, 0.03), 5), mat(o.color || "#e0453a")));
  g.userData.abs = true;
  return g;
};

// lamps: headlamps of a line of climbers in the dark, glows at o.points (world positions), gently bobbing
KIT.lamps = (o) => {
  const g = new THREE.Group(), list = [];
  (o.points || []).forEach((p, k) => { const gl = glow(o.color || "#fff1c4", num(o.size, 2)); gl.position.set(...vec(p)); gl.userData.y0 = gl.position.y; list.push(gl); g.add(gl); });
  g.userData.abs = true;
  g.userData.tick = (t) => list.forEach((gl, k) => { gl.position.y = gl.userData.y0 + Math.sin(t * 2.2 + k * 1.7) * 0.06; gl.material.opacity = 0.8 + 0.2 * Math.sin(t * 3 + k); });
  return g;
};

// ================================================================== meteor kit (Geminids, December 2026)
// meteors: a meteor shower that rides with the camera. Streaks shoot outward from o.radiant (a direction [x, y, z])
// at o.rate per second between o.from and o.to, each living 0.4 to 1.3 s with a white head and a fading tail; a few
// are tinted (sodium yellow, magnesium green). o.spread (degrees from the radiant), o.dist, o.width (pixels-ish),
// o.burst [{at, n}] adds a cluster at a moment. Drawn after the sky, never occluded by far scenery.
KIT.meteors = (o) => {
  const r = rng(num(o.seed, 7)), dist = num(o.dist, 5000), t0 = num(o.from, 0), t1 = num(o.to, t0 + 60), rate = num(o.rate, 2);
  const rad = new T3.Vector3(...vec(o.radiant, [0.3, 0.8, -0.5])).normalize(), spread = num(o.spread, 55) * Math.PI / 180;
  const tints = [[1, 1, 1], [1, 1, 1], [1, 1, 1], [1, 0.92, 0.6], [0.7, 1, 0.75], [0.8, 0.9, 1]];
  const list = [];
  const add = (ts) => {
    const ang = 0.08 + r() * spread, az = r() * Math.PI * 2;
    const u = new T3.Vector3().crossVectors(rad, Math.abs(rad.y) < 0.9 ? new T3.Vector3(0, 1, 0) : new T3.Vector3(1, 0, 0)).normalize();
    const v = new T3.Vector3().crossVectors(rad, u);
    const off = u.clone().multiplyScalar(Math.cos(az)).add(v.clone().multiplyScalar(Math.sin(az)));
    const start = rad.clone().multiplyScalar(Math.cos(ang)).add(off.clone().multiplyScalar(Math.sin(ang))).normalize();
    const axis = new T3.Vector3().crossVectors(rad, start).normalize();   // they move away from the radiant
    list.push({ ts, life: 0.4 + r() * 0.9, start, axis, sweep: (0.08 + r() * 0.22) * (0.6 + ang), tint: tints[Math.floor(r() * tints.length)], b: 0.55 + r() * 0.45 });
  };
  for (let t = t0; t < t1; t += -Math.log(1 - r() * 0.999) / Math.max(0.01, rate)) add(t);
  for (const b of o.burst || []) for (let k = 0; k < num(b.n, 6); k++) add(num(b.at, 0) + r() * 0.8);
  const MAX = 64, SEG = 10, pos = new Float32Array(MAX * SEG * 2 * 3), col = new Float32Array(MAX * SEG * 2 * 3), idx = [];
  for (let m = 0; m < MAX; m++) for (let s = 0; s < SEG - 1; s++) { const a = (m * SEG + s) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const geo = new T3.BufferGeometry();
  geo.setAttribute("position", new T3.BufferAttribute(pos, 3)); geo.setAttribute("color", new T3.BufferAttribute(col, 3)); geo.setIndex(idx);
  const mesh = new T3.Mesh(geo, new T3.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: T3.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false, side: T3.DoubleSide }));
  mesh.frustumCulled = false; mesh.renderOrder = -8; mesh.userData.abs = true; mesh.userData.noAO = true;
  const heads = [];
  for (let m = 0; m < 16; m++) { const h = glow("#ffffff", 1); h.material.fog = false; h.material.toneMapped = false; h.renderOrder = -7; h.visible = false; heads.push(h); mesh.add(h); }
  const W = num(o.width, 1.6) * dist * 0.0012, tmp = new T3.Vector3(), tmp2 = new T3.Vector3(), side = new T3.Vector3(), q = new T3.Quaternion();
  POST.push((t, cp) => {
    mesh.position.copy(cp);
    pos.fill(0); col.fill(0);
    let m = 0, hk = 0;
    for (const e of list) {
      const a = (t - e.ts) / e.life;
      if (a < 0 || a > 1 || m >= MAX) continue;
      const env = Math.min(1, a * 6) * (1 - Math.pow(a, 3)) * e.b, headAng = e.sweep * a, tailLen = e.sweep * Math.min(0.55, 0.15 + a * 0.6);
      for (let s = 0; s < SEG; s++) {
        const f = s / (SEG - 1), ang = Math.max(0, headAng - tailLen * f);
        q.setFromAxisAngle(e.axis, ang); tmp.copy(e.start).applyQuaternion(q).multiplyScalar(dist);
        q.setFromAxisAngle(e.axis, ang + 0.002); tmp2.copy(e.start).applyQuaternion(q).multiplyScalar(dist);
        side.crossVectors(tmp2.sub(tmp), tmp).normalize().multiplyScalar(W * (1 - f * 0.85));
        const k = (m * SEG + s) * 2 * 3, w = env * Math.pow(1 - f, 1.6);
        pos[k] = tmp.x + side.x; pos[k + 1] = tmp.y + side.y; pos[k + 2] = tmp.z + side.z;
        pos[k + 3] = tmp.x - side.x; pos[k + 4] = tmp.y - side.y; pos[k + 5] = tmp.z - side.z;
        for (let c = 0; c < 3; c++) { col[k + c] = e.tint[c] * w * 1.6; col[k + 3 + c] = e.tint[c] * w * 1.6; }
        if (s === 0 && hk < heads.length) { const h = heads[hk++]; h.visible = true; h.position.copy(tmp); h.scale.setScalar(W * 9 * env + 0.001); h.material.opacity = env; }
      }
      m++;
    }
    for (; hk < heads.length; hk++) heads[hk].visible = false;
    geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true;
  });
  return mesh;
};

// asteroid: a lumpy, cratered rock of radius o.r (o.shape [sx, sy, sz] stretches it), o.color; o.spin turns per
// second; o.hot glows its surface red-orange (0..1, or keys [{at, v}]), for a rock baking near the Sun
KIT.asteroid = (o) => {
  const R = num(o.r, 3), geo = new T3.IcosahedronGeometry(1, num(o.detail, 5)), p = geo.attributes.position, sd = num(o.seed, 5);
  const n1 = vnoise(sd, 32), n2 = vnoise(sd + 3, 32), r = rng(sd + 1), sh = vec(o.shape, [1.25, 0.85, 1]);
  const craters = []; for (let k = 0; k < num(o.craters, 14); k++) { const v = new T3.Vector3(r() - 0.5, r() - 0.5, r() - 0.5).normalize(); craters.push([v, 0.12 + r() * 0.28, 0.05 + r() * 0.08]); }
  const v = new T3.Vector3(), cols = new Float32Array(p.count * 3), c0 = new T3.Color(o.color || "#4a4540"), c1 = new T3.Color(o.color2 || "#6b625a");
  for (let k = 0; k < p.count; k++) {
    v.fromBufferAttribute(p, k).normalize();
    let d = 1 + 0.22 * (n1(v.x * 2.2 + v.z * 1.3 + 4, v.y * 2.2 + 4) - 0.5) + 0.08 * (n2(v.x * 7 + v.z * 3 + 9, v.y * 7 - v.z * 2 + 9) - 0.5);
    for (const [cv, cr, cd] of craters) { const a = v.angleTo(cv) / cr; if (a < 1) d -= cd * (1 - a * a); else if (a < 1.3) d += cd * 0.25 * Math.sin((a - 1) / 0.3 * Math.PI); }
    p.setXYZ(k, v.x * d * R * sh[0], v.y * d * R * sh[1], v.z * d * R * sh[2]);
    const c = c0.clone().lerp(c1, n2(v.x * 5 + 2, v.y * 5 + v.z * 2));
    cols[3 * k] = c.r; cols[3 * k + 1] = c.g; cols[3 * k + 2] = c.b;
  }
  geo.setAttribute("color", new T3.BufferAttribute(cols, 3));
  geo.computeVertexNormals();
  const mt = new THREE.MeshLambertMaterial({ vertexColors: true, emissive: new T3.Color(o.hot_color || "#ff4a14"), emissiveIntensity: 0, noDetail: true });
  const m = new THREE.Mesh(geo, mt), g = new THREE.Group(); g.add(m);
  const hot = Array.isArray(o.hot) ? keyed(o.hot, "v", 0) : () => num(o.hot, 0), spin = num(o.spin, 0.05);
  g.userData.tick = (t) => { m.rotation.y = t * spin * Math.PI * 2; m.rotation.x = t * spin * 0.7; mt.emissiveIntensity = hot(t); };
  return g;
};

// dust: a stream of glinting grains along a line from o.a to o.b (world positions), radius o.r, drifting along it at
// o.speed units per second; o.count, o.size (pixels), o.color
KIT.dust = (o) => {
  const a = new T3.Vector3(...vec(o.a)), b = new T3.Vector3(...vec(o.b)), r = rng(num(o.seed, 11)), N = num(o.count, 3000), R = num(o.r, 10);
  const dir = b.clone().sub(a), L = dir.length(); dir.normalize();
  const u = new T3.Vector3().crossVectors(dir, new T3.Vector3(0, 1, 0)); if (u.lengthSq() < 1e-6) u.set(1, 0, 0); u.normalize();
  const w = new T3.Vector3().crossVectors(dir, u);
  const base = new Float32Array(N * 3), pos = new Float32Array(N * 3), cols = new Float32Array(N * 3);
  for (let k = 0; k < N; k++) {
    const s = r(), rr = R * Math.sqrt(r()) * (0.4 + 0.6 * Math.sin(s * Math.PI)), th = r() * 6.283;
    base[3 * k] = s; base[3 * k + 1] = rr * Math.cos(th); base[3 * k + 2] = rr * Math.sin(th);
    const br = 0.6 + r() * 0.8; cols[3 * k] = br; cols[3 * k + 1] = br * 0.92; cols[3 * k + 2] = br * 0.82;
  }
  const geo = new T3.BufferGeometry(); geo.setAttribute("position", new T3.BufferAttribute(pos, 3)); geo.setAttribute("color", new T3.BufferAttribute(cols, 3));
  const pts = new T3.Points(geo, new T3.PointsMaterial({ size: num(o.size, 2.2), sizeAttenuation: false, vertexColors: true, color: o.color || "#ffe9c8", transparent: true, opacity: num(o.opacity, 0.85), blending: T3.AdditiveBlending, depthWrite: false, toneMapped: false }));
  pts.frustumCulled = false; pts.userData.abs = true;
  const sp = num(o.speed, 0) / Math.max(1, L);
  pts.userData.tick = (t) => {
    for (let k = 0; k < N; k++) {
      const s = (base[3 * k] + t * sp) % 1;
      pos[3 * k] = a.x + dir.x * s * L + u.x * base[3 * k + 1] + w.x * base[3 * k + 2];
      pos[3 * k + 1] = a.y + dir.y * s * L + u.y * base[3 * k + 1] + w.y * base[3 * k + 2];
      pos[3 * k + 2] = a.z + dir.z * s * L + u.z * base[3 * k + 1] + w.z * base[3 * k + 2];
    }
    geo.attributes.position.needsUpdate = true;
  };
  return pts;
};

// fireball: a burning meteoroid: a white-hot head inside an orange glow and a tail of glowing air streaming back along
// -o.dir (world direction of travel) for o.len units, o.w wide. o.burn keys [{at, v}] set how hard it burns (0..1):
// ramp it up as it hits the air and back to 0 as it vaporises. Ride it on a path with the rock it belongs to.
KIT.fireball = (o) => {
  const g = new THREE.Group(), S = 16, L = num(o.len, 30), Wd = num(o.w, 1.2), dir = new T3.Vector3(...vec(o.dir, [0, -1, 0])).normalize();
  const burn = Array.isArray(o.burn) ? keyed(o.burn, "v", 0) : () => num(o.burn, 1);
  const core = glow("#fffaf0", Wd * 2.2), halo = glow(o.color || "#ff8a3a", Wd * 5), halo2 = glow("#9fc8ff", Wd * 3.2);
  for (const h of [core, halo, halo2]) { h.material.toneMapped = false; g.add(h); }
  const pos = new Float32Array(S * 2 * 3), col = new Float32Array(S * 2 * 3), idx = [];
  for (let s = 0; s < S - 1; s++) { const a = s * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const geo = new T3.BufferGeometry(); geo.setAttribute("position", new T3.BufferAttribute(pos, 3)); geo.setAttribute("color", new T3.BufferAttribute(col, 3)); geo.setIndex(idx);
  const tail = new T3.Mesh(geo, new T3.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: T3.AdditiveBlending, depthWrite: false, toneMapped: false, side: T3.DoubleSide }));
  tail.frustumCulled = false; tail.userData.noAO = true; g.add(tail);
  const hot = new T3.Color(o.color || "#ff8a3a"), wp = new T3.Vector3(), p = new T3.Vector3(), side = new T3.Vector3(), toCam = new T3.Vector3(), inv = new T3.Quaternion();
  POST.push((t, cp) => {
    const k = clamp(burn(t));
    core.material.opacity = k; halo.material.opacity = k * 0.8; halo2.material.opacity = k * 0.35;
    core.scale.setScalar(Wd * 2.2 * (0.4 + k * 0.6) + 1e-3); halo.scale.setScalar(Wd * 5 * (0.3 + k * 0.7) + 1e-3); halo2.scale.setScalar(Wd * 3.2 * (0.3 + k * 0.7) + 1e-3);
    g.getWorldPosition(wp); g.getWorldQuaternion(inv); inv.invert();
    toCam.copy(cp).sub(wp).normalize();
    side.crossVectors(dir, toCam).normalize();
    for (let s = 0; s < S; s++) {
      const f = s / (S - 1), len = L * k * f, wdt = Wd * (1 - f * 0.9) * (0.5 + k * 0.5);
      for (let j = 0; j < 2; j++) {
        p.copy(dir).multiplyScalar(-len).addScaledVector(side, j ? -wdt : wdt).applyQuaternion(inv);
        const i = (s * 2 + j) * 3; pos[i] = p.x; pos[i + 1] = p.y; pos[i + 2] = p.z;
        const e = k * Math.pow(1 - f, 1.4) * 1.4;
        col[i] = lerp(1, hot.r, f) * e; col[i + 1] = lerp(0.95, hot.g, f) * e; col[i + 2] = lerp(0.85, hot.b, f) * e;
      }
    }
    geo.attributes.position.needsUpdate = true; geo.attributes.color.needsUpdate = true;
  });
  return g;
};

// ================================================================== Taipei 101 kit (December 2026)
// facade texture: one window cell (glass, mullions, a floor band), repeated over every face
function facadeTex(glass, frame, band, lit) {
  const c = document.createElement("canvas"); c.width = 64; c.height = 64; const x = c.getContext("2d");
  if (lit) { x.fillStyle = "#000"; x.fillRect(0, 0, 64, 64); x.fillStyle = lit; x.fillRect(6, 10, 52, 44); }
  else {
    const gr = x.createLinearGradient(0, 0, 64, 64); gr.addColorStop(0, shade(glass, 1.12)); gr.addColorStop(1, shade(glass, 0.86));
    x.fillStyle = gr; x.fillRect(0, 0, 64, 64);
    x.fillStyle = frame; x.fillRect(0, 0, 64, 4); x.fillRect(0, 0, 4, 64); x.fillRect(31, 0, 2, 64);
    x.fillStyle = band; x.fillRect(0, 54, 64, 10);
    x.fillStyle = "rgba(255,255,255,0.18)"; x.fillRect(6, 8, 20, 4);
  }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = T3.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}
// cityblocks: a grid of towers around a clear centre: o.area [x0, z0, x1, z1], o.clear radius, o.n, heights o.h [min, max]
KIT.cityblocks = (o) => {
  const g = new THREE.Group(), r = rng(num(o.seed, 3)), A = Array.isArray(o.area) ? o.area.map(Number) : [-600, -600, 600, 600], [x0, z0, x1, z1] = A, n = num(o.n, 120);
  const H = Array.isArray(o.h) ? o.h.map(Number) : [20, 120], clear = num(o.clear, 120);
  const tints = ["#9aa6b2", "#b7c0c8", "#8e9aa5", "#c9cfd4", "#7f8d99", "#a7b4ae"];
  const tex = tints.map((c) => facadeTex(c, shade(c, 1.25), shade(c, 0.7)));
  for (let k = 0; k < n; k++) {
    const x = x0 + r() * (x1 - x0), z = z0 + r() * (z1 - z0);
    if (Math.hypot(x, z) < clear) continue;
    const w = 18 + r() * 30, d = 18 + r() * 30, h = H[0] + Math.pow(r(), 2.2) * (H[1] - H[0]), ti = Math.floor(r() * tints.length);
    const t = tex[ti].clone(); t.needsUpdate = true; t.repeat.set(Math.max(1, Math.round(w / 4)), Math.max(1, Math.round(h / 4)));
    const m = new THREE.Mesh(new T3.BoxGeometry(w, h, d), new THREE.MeshLambertMaterial({ map: t, noDetail: true }));
    m.position.set(x, h / 2, z); m.rotation.y = Math.round(r() * 3) * 0.04; g.add(m);
  }
  return g;
};

// taipei101: the tower, about 508 m to the tip, built of a podium, a tapering base, eight flared eight-floor modules,
// a stepped crown and the spire; the 660-tonne damper ball hangs inside near the top.
// o.build [{at, v}] 0..1 stacks the pieces in order; o.sway [{at, v}] leans the tower back and forth by up to v degrees
// (period o.period seconds) while the ball lags the other way (up to o.ball_max metres); o.push [{at, v}] shoves the
// ball by v metres by itself (the typhoon record); o.cut [{at, v}] turns the upper facade to clear glass to show the
// ball, cables, shock absorbers and the viewing floors; o.night [{at, v}] lights the windows.
KIT.taipei101 = (o) => {
  const root = new THREE.Group(), tower = new THREE.Group(); root.add(tower);
  const glass = o.glass || "#3f8186", tex = facadeTex(glass, "#b9cfd0", "#2a4b50"), lit = facadeTex(glass, "#000", "#000", "#ffd79a");
  const pieces = [], shells = [];
  const frustum = (rb, rt, h, y, floors, cut) => {   // a square frustum (radius to the corners), facade on four sides
    const geo = new T3.CylinderGeometry(rt, rb, h, 4, 1, true); geo.rotateY(Math.PI / 4); geo.translate(0, h / 2, 0);
    const t = tex.clone(); t.needsUpdate = true; t.repeat.set(4 * Math.max(2, Math.round(rb / 3.2)), floors);
    const e = lit.clone(); e.needsUpdate = true; e.repeat.copy(t.repeat);
    const mt = new T3.MeshStandardMaterial({ map: t, emissiveMap: e, emissive: new T3.Color("#ffd79a"), emissiveIntensity: 0, roughness: 0.25, metalness: 0.45, transparent: !!cut, side: T3.DoubleSide });
    const m = new THREE.Mesh(geo, mt); m.position.y = y;
    const grp = new THREE.Group(); grp.add(m); tower.add(grp);
    if (!cut) { const cap = new THREE.Mesh(new T3.CylinderGeometry(rt * 0.98, rt * 0.98, 0.8, 4, 1), mat("#c9d2d4")); cap.rotation.y = Math.PI / 4; cap.position.y = y + h; grp.add(cap); }
    pieces.push({ g: grp, y }); if (cut) shells.push(mt);
    return grp;
  };
  // podium (mall), the base section, eight modules, crown, spire
  const pod = new THREE.Mesh(new T3.BoxGeometry(150, 30, 110), mat("#b9b3a6")); pod.position.set(0, 15, 25);
  const podG = new THREE.Group(); podG.add(pod); tower.add(podG); pieces.push({ g: podG, y: 0 });
  frustum(46, 36, 100, 0, 25, false);
  for (const [i, sx] of [[0, 1], [1, -1]]) for (const sz of [1, -1]) {   // the gold "coin" ornaments on the base
    const ring = new THREE.Mesh(new T3.TorusGeometry(6, 1.1, 8, 24), mat("#d4a62a")); ring.position.set(i ? sx * 26.5 : 0, 92, i ? 0 : sz * 26.5); ring.rotation.y = i ? Math.PI / 2 : 0;
    pieces[1].g.add(ring);
  }
  for (let k = 0; k < 8; k++) frustum(25.5, 34, 36, 100 + k * 36, 8, k >= 6);
  frustum(24, 21, 26, 388, 6, true);
  frustum(18, 15, 20, 414, 4, false);
  const crown = new THREE.Mesh(new T3.CylinderGeometry(7, 10, 14, 8), mat("#9fb3b5")); crown.position.y = 441;
  const spire = new THREE.Mesh(new T3.CylinderGeometry(0.6, 2.2, 60, 8), mat("#c8cfd4")); spire.position.y = 448 + 30;
  const top = new THREE.Group(); top.add(crown, spire); tower.add(top); pieces.push({ g: top, y: 434 });
  // inside: viewing floors, the damper ball on cables, shock absorbers
  const inner = new THREE.Group(); tower.add(inner);
  for (const fy of [338, 343, 348]) { const f = new THREE.Mesh(new T3.CylinderGeometry(21, 21, 0.6, 4, 1), mat("#d8d3c8")); f.rotation.y = Math.PI / 4; f.position.y = fy; f.userData.noAO = false; inner.add(f); }
  const BY = 352, R = 2.75, ballG = new THREE.Group(); ballG.position.y = BY; inner.add(ballG);
  const ball = new THREE.Mesh(new T3.SphereGeometry(R, 40, 24), new T3.MeshStandardMaterial({ color: "#d9a326", metalness: 0.85, roughness: 0.32 }));
  ballG.add(ball);
  for (let k = 0; k < 41; k += 4) { const pl = new THREE.Mesh(new T3.TorusGeometry(R * Math.sqrt(1 - Math.pow((k - 20) / 21, 2)) + 0.02, 0.03, 4, 32), mat("#8a6a1a")); pl.rotation.x = Math.PI / 2; pl.position.y = (k - 20) / 21 * R; ballG.add(pl); }
  const cables = [];
  for (let k = 0; k < 8; k++) {
    const a = k / 8 * Math.PI * 2, top0 = new T3.Vector3(Math.cos(a) * 4.5, 392, Math.sin(a) * 4.5);
    const c = new THREE.Mesh(new T3.CylinderGeometry(0.09, 0.09, 1, 6), mat("#40464d")); inner.add(c); cables.push({ c, top0, a });
  }
  const pist = [];
  for (let k = 0; k < 8; k++) {
    const a = k / 8 * Math.PI * 2 + Math.PI / 8, foot = new T3.Vector3(Math.cos(a) * 8, 343.3, Math.sin(a) * 8);
    const p = new THREE.Mesh(new T3.CylinderGeometry(0.22, 0.22, 1, 8), mat("#9aa3ab")); inner.add(p); pist.push({ p, foot, a });
  }
  const ring = new THREE.Mesh(new T3.TorusGeometry(7.5, 0.35, 6, 40), mat("#5b6168")); ring.rotation.x = Math.PI / 2; ring.position.y = 344.5; inner.add(ring);
  const people = [];
  for (let k = 0; k < 7; k++) { const a = 0.4 + k * 0.32, p = KIT.person({ cloth: ["#2f6fd6", "#d8332f", "#f2b01e", "#2e9d4c", "#e8e2d4"][k % 5], turban: false, scale: 1 }); p.position.set(Math.cos(a) * 12.5, 348.3, Math.sin(a) * 12.5); p.rotation.y = -a - Math.PI / 2; inner.add(p); people.push(p); }
  const build = keyed(o.build || [{ at: 0, v: 1 }], "v", 1), sway = keyed(o.sway || [], "v", 0), push = keyed(o.push || [], "v", 0);
  const cut = keyed(o.cut || [], "v", 0), night = keyed(o.night || [], "v", 0), per = num(o.period, 2.4), bmax = num(o.ball_max, 1.5);
  const tmp = new T3.Vector3(), up = new T3.Vector3(0, 1, 0);
  const place = (mesh, a, b) => { tmp.subVectors(b, a); mesh.position.copy(a).addScaledVector(tmp, 0.5); mesh.scale.set(1, tmp.length(), 1); mesh.quaternion.setFromUnitVectors(up, tmp.normalize()); };
  root.userData.tick = (t) => {
    const b = clamp(build(t)), n = pieces.length;
    pieces.forEach((p, k) => {   // each piece rises into place in turn
      const u = clamp(b * n - k);
      p.g.visible = u > 0.001; p.g.scale.set(1, Math.max(0.001, smooth(u)), 1);
    });
    inner.visible = b > 0.98;
    const lean = sway(t) * Math.sin(t * 2 * Math.PI / per);
    tower.rotation.z = lean * Math.PI / 180;
    const bx = clamp(-lean / Math.max(0.01, num(o.sway_ref, 1.5)) * bmax * 0.6 + push(t) * Math.sin(Math.max(0, t) * 2 * Math.PI / (per * 1.8)), -bmax, bmax);
    ballG.position.x = bx;
    const bc = new T3.Vector3(bx, BY + R * 0.92, 0);
    for (const c of cables) place(c.c, c.top0, new T3.Vector3(bx + Math.cos(c.a) * 1.6, BY + R * 0.85, Math.sin(c.a) * 1.6));
    for (const q of pist) place(q.p, q.foot, new T3.Vector3(bx + Math.cos(q.a) * 2.0, BY - R * 0.75, Math.sin(q.a) * 2.0));
    const cv = clamp(cut(t));
    for (const m of shells) { m.opacity = 1 - cv * 0.88; m.depthWrite = cv < 0.5; }
    const nv = clamp(night(t)); for (const p of pieces) p.g.traverse((m) => { if (m.material && m.material.emissiveMap) m.material.emissiveIntensity = nv * 1.4; });
    ball.material.emissive = ball.material.emissive || new T3.Color(); ball.material.emissive.set("#3a2600"); ball.material.emissiveIntensity = nv * 0.6;
  };
  return root;
};


// twisttower: the Shanghai Tower, 632 m. A rounded-triangle plan with a V notch that tapers and turns 120 degrees as it
// rises, its skin banded at the nine zones. All keys run 0..1: o.build raises it floor by floor; o.round (square plan
// to rounded triangle), o.taper (straight to tapered) and o.twist (0 to 120 degrees), so 0/0/0 is a plain square tower;
// o.sway [{at, v}] rocks it across the wind (+x) by v degrees (period o.period s); o.cut [{at, v}] clears the skin to
// show the core, the eight super columns and the nine stacked inner buildings; o.swing [{at, v}] swings the 1,000-tonne
// damper near the top by v metres.
KIT.twisttower = (o) => {
  const TOPS = num(o.skin_top, 600), RB = num(o.r_base, 42), RT = num(o.r_top, 23), NA = 120, NY = 128, TW = 2 * Math.PI / 3;
  const root = new THREE.Group(), tower = new THREE.Group(); root.add(tower);
  const NV = (NA + 1) * (NY + 1);
  const pos = new Float32Array(NV * 3), uv = new Float32Array(NV * 2), col = new Float32Array(NV * 3);
  let idx = [];
  for (let j = 0; j < NY; j++) for (let i = 0; i < NA; i++) { const a = j * (NA + 1) + i, b = a + 1, c = a + NA + 1, d = c + 1; idx.push(a, b, c, b, d, c); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
  geo.setAttribute("color", new THREE.BufferAttribute(col, 3));
  geo.setIndex(idx);
  const glass = o.glass || "#8fb0c4";
  const tex = facadeTex(glass, "#e3e9ec", "#6b7f8c");
  const skinMat = new T3.MeshStandardMaterial({ map: tex, vertexColors: true, roughness: 0.16, metalness: 0.55, side: T3.DoubleSide, transparent: false, opacity: 1 });
  const skin = new THREE.Mesh(geo, skinMat); tower.add(skin);
  // roof: a fan over the top ring
  const NC = NA + 2, cpos = new Float32Array(NC * 3), cidx = [];
  for (let i = 0; i < NA; i++) cidx.push(0, i + 1, i + 2);
  const cgeo = new THREE.BufferGeometry(); cgeo.setAttribute("position", new THREE.BufferAttribute(cpos, 3)); cgeo.setIndex(cidx);
  const roof = new THREE.Mesh(cgeo, new T3.MeshStandardMaterial({ color: "#7f95a2", roughness: 0.35, metalness: 0.6, side: T3.DoubleSide })); tower.add(roof);
  const sq = (th) => 0.82 / Math.max(Math.abs(Math.cos(th)), Math.abs(Math.sin(th)));
  const tri = (th) => {
    let r = (1 + 0.17 * Math.cos(3 * th)) / 1.17;
    const d = Math.atan2(Math.sin(th), Math.cos(th)), w = 0.2;
    if (Math.abs(d) < w) r -= 0.16 * (1 - Math.abs(d) / w);
    return r;
  };
  const build = keyed(o.build || [{ at: 0, v: 1 }], "v", 1), kr = keyed(o.round || [{ at: 0, v: 1 }], "v", 1), kt = keyed(o.taper || [{ at: 0, v: 1 }], "v", 1);
  const kw = keyed(o.twist || [{ at: 0, v: 1 }], "v", 1), sway = keyed(o.sway || [], "v", 0), cut = keyed(o.cut || [], "v", 0), swing = keyed(o.swing || [], "v", 0);
  const per = num(o.period, 3.2);
  const zoneY = []; for (let k = 1; k <= 8; k++) zoneY.push(k * TOPS / 9);
  const radiusAt = (th, y, R, T) => {
    const s = Math.pow(clamp(y / TOPS), 1.12);
    return RB * lerp(1, lerp(1, RT / RB, s), T) * lerp(sq(th), tri(th), R);
  };
  let last = "";
  let flipped = null;
  const shape = (R, T, Wt) => {
    const key = [R, T, Wt].map((v) => v.toFixed(4)).join();
    if (key === last) return; last = key;
    let sumTop = 0;
    for (let i = 0; i <= NA; i++) {
      const th0 = (i / NA) * 2 * Math.PI;
      const ytop = lerp(TOPS, 572 + 60 * (0.5 + 0.5 * Math.cos(th0)), R);
      for (let j = 0; j <= NY; j++) {
        const y = (j / NY) * ytop, th = th0 + Wt * TW * (y / 632), r = radiusAt(th0, y, R, T);
        const v = j * (NA + 1) + i;
        pos[v * 3] = r * Math.cos(th); pos[v * 3 + 1] = y; pos[v * 3 + 2] = -r * Math.sin(th);
        uv[v * 2] = (i / NA) * 72; uv[v * 2 + 1] = y / 4.4;
        let c = 1; for (const zy of zoneY) if (Math.abs(y - zy) < 2.6) c = 0.55;
        const dn = Math.abs(Math.atan2(Math.sin(th0), Math.cos(th0))); if (dn < 0.21) c *= lerp(1, 0.38, R);
        col[v * 3] = col[v * 3 + 1] = col[v * 3 + 2] = c;
      }
      const vt = NY * (NA + 1) + i;
      if (i < NA) { cpos.set([pos[vt * 3], pos[vt * 3 + 1], pos[vt * 3 + 2]], (i + 1) * 3); sumTop += pos[vt * 3 + 1]; }
    }
    const vt = NY * (NA + 1) + NA; cpos.set([pos[vt * 3], pos[vt * 3 + 1], pos[vt * 3 + 2]], (NA + 1) * 3);
    cpos.set([0, sumTop / NA + 4 * R, 0], 0);
    geo.attributes.position.needsUpdate = geo.attributes.uv.needsUpdate = geo.attributes.color.needsUpdate = true;
    geo.computeVertexNormals();
    if (flipped === null) {   // make the normals face out
      const n = geo.attributes.normal; flipped = n.getX(NY / 2 * (NA + 1)) * pos[(NY / 2 * (NA + 1)) * 3] < 0;
      if (flipped) { const ix = geo.index.array; for (let k = 0; k < ix.length; k += 3) { const t2 = ix[k + 1]; ix[k + 1] = ix[k + 2]; ix[k + 2] = t2; } geo.index.needsUpdate = true; geo.computeVertexNormals(); }
    }
    cgeo.attributes.position.needsUpdate = true; cgeo.computeVertexNormals(); cgeo.computeBoundingSphere(); geo.computeBoundingSphere();
  };
  // inside: the concrete core, eight super columns, nine stacked round buildings and their floors
  const inner = new THREE.Group(); tower.add(inner);
  const core = new THREE.Mesh(new T3.CylinderGeometry(12, 15, 540, 24), new T3.MeshStandardMaterial({ color: "#8f8b84", roughness: 0.85 })); core.position.y = 270; inner.add(core);
  const innerMat = new T3.MeshStandardMaterial({ color: "#9ec3d6", roughness: 0.2, metalness: 0.3, transparent: true, opacity: 0.3, side: T3.DoubleSide, depthWrite: false });
  for (let k = 0; k < 8; k++) {
    const y0 = k * TOPS / 9, h = TOPS / 9 - 3, r = lerp(33, 18, k / 8);
    const c = new THREE.Mesh(new T3.CylinderGeometry(r, r, h, 40, 1, true), innerMat); c.position.y = y0 + h / 2 + 3; c.userData.noAO = true; inner.add(c);
    const f = new THREE.Mesh(new T3.CylinderGeometry(r + 4, r + 4, 2.2, 40), mat("#d9d4c9")); f.position.y = y0 + 1.1; inner.add(f);
  }
  const up = new T3.Vector3(0, 1, 0), tmp = new T3.Vector3();
  const place = (mesh, a, b) => { tmp.subVectors(b, a); mesh.position.copy(a).addScaledVector(tmp, 0.5); mesh.scale.set(1, tmp.length(), 1); mesh.quaternion.setFromUnitVectors(up, tmp.normalize()); };
  for (let k = 0; k < 8; k++) {
    const a = k / 8 * Math.PI * 2 + Math.PI / 8, c = new THREE.Mesh(new T3.BoxGeometry(4.5, 1, 4.5), mat("#7d8790"));
    place(c, new T3.Vector3(Math.cos(a) * 30, 0, Math.sin(a) * 30), new T3.Vector3(Math.cos(a) * 18, 540, Math.sin(a) * 18)); inner.add(c);
  }
  // the damper room near the top: a floor, the copper plate, the mass on twelve cables, people for scale
  const DY = 556, room = new THREE.Group(); inner.add(room);
  const floor = new THREE.Mesh(new T3.CylinderGeometry(21, 21, 1.2, 40), mat("#cfc9bd")); floor.position.y = DY; room.add(floor);
  const plate = new THREE.Mesh(new T3.BoxGeometry(14, 0.3, 14), new T3.MeshStandardMaterial({ color: "#c46a34", metalness: 0.9, roughness: 0.28 })); plate.position.y = DY + 0.75; room.add(plate);
  const massG = new THREE.Group(); massG.position.y = DY + 4.2; room.add(massG);
  const mass = new THREE.Mesh(new T3.BoxGeometry(8.5, 4.6, 8.5), new T3.MeshStandardMaterial({ color: "#3d4550", metalness: 0.75, roughness: 0.35 })); massG.add(mass);
  const glow = new THREE.Mesh(new T3.BoxGeometry(8.2, 0.25, 8.2), new T3.MeshBasicMaterial({ color: "#58a8ff", toneMapped: false, transparent: true, opacity: 0.0 })); glow.position.y = -2.4; massG.add(glow);
  const eye = new THREE.Mesh(new T3.SphereGeometry(2.6, 32, 20), new T3.MeshStandardMaterial({ color: "#2f6fb0", metalness: 0.4, roughness: 0.25 })); eye.scale.set(1, 1.3, 1); eye.position.y = 5.6; massG.add(eye);
  const cables = [];
  for (let k = 0; k < 12; k++) {
    const a = k / 12 * Math.PI * 2, c = new THREE.Mesh(new T3.CylinderGeometry(0.1, 0.1, 1, 6), mat("#3a3f45")); room.add(c);
    cables.push({ c, top: new T3.Vector3(Math.cos(a) * 7.5, DY + 26, Math.sin(a) * 7.5), a });
  }
  for (let k = 0; k < 6; k++) { const a = 0.5 + k * 0.42, p = KIT.person({ cloth: ["#2f6fd6", "#d8332f", "#f2b01e", "#2e9d4c", "#e8e2d4"][k % 5], turban: false, scale: 1 }); p.position.set(Math.cos(a) * 15, DY + 0.6, Math.sin(a) * 15); p.rotation.y = -a - Math.PI / 2; room.add(p); }
  root.userData.tick = (t) => {
    const R = clamp(kr(t)), T = clamp(kt(t)), Wt = kw(t);
    shape(R, T, Wt);
    const b = clamp(build(t));
    geo.setDrawRange(0, Math.round(b * NY) * NA * 6); skin.visible = b > 0.005; roof.visible = b > 0.995;
    const lean = sway(t) * Math.sin(t * 2 * Math.PI / per);
    tower.rotation.x = lean * Math.PI / 180;
    const cv = clamp(cut(t));
    const tr = cv > 0.01; if (skinMat.transparent !== tr) { skinMat.transparent = tr; skinMat.needsUpdate = true; }
    skinMat.opacity = 1 - cv * 0.8; skinMat.depthWrite = cv < 0.5; roof.visible = roof.visible && cv < 0.5;
    inner.visible = cv > 0.01 && b > 0.99;
    const sw = swing(t), mx = sw * Math.sin(t * 2 * Math.PI / 4.5), mz = sw * 0.35 * Math.sin(t * 2 * Math.PI / 6.1);
    massG.position.x = mx; massG.position.z = mz;
    glow.material.opacity = clamp(Math.abs(sw) / 1.2) * (0.35 + 0.5 * Math.abs(Math.cos(t * 2 * Math.PI / 4.5)));
    for (const c of cables) place(c.c, c.top, new T3.Vector3(mx + Math.cos(c.a) * 3.6, DY + 6.5, mz + Math.sin(c.a) * 3.6));
  };
  return root;
};

// windwake: wind along +x past a tower at the origin (plan radius o.r), drawn as glowing streaks on o.levels heights
// between o.y0 and o.y1. Near the tower the streaks bend round it; behind it they swing side to side by o.wake
// [{at, v}] metres. o.mix [{at, v}]: 0 = every height swings together (a square tower), 1 = each height on its own
// (a twisted one). o.op [{at, v}] fades it.
KIT.windwake = (o) => {
  const R = num(o.r, 42), X0 = num(o.x0, -300), X1 = num(o.x1, 620), Y0 = num(o.y0, 330), Y1 = num(o.y1, 560);
  const NL = num(o.levels, 5), NZ = num(o.lanes, 12), PER = num(o.per, 3), W = num(o.width, 1.8), SEG = 16, LEN = num(o.len, 110), SPD = num(o.speed, 120);
  const LAM = num(o.lambda, 5.2 * R), r = rng(num(o.seed, 3));
  const streaks = [];
  for (let l = 0; l < NL; l++) for (let m = 0; m < NZ; m++) for (let s = 0; s < num(o.per_lane, 1); s++) {
    const z0 = (m - (NZ - 1) / 2) * (5.2 * R / NZ) + (r() - 0.5) * 4;
    streaks.push({ y: lerp(Y0, Y1, NL > 1 ? l / (NL - 1) : 0.5) + (r() - 0.5) * 10, z0, ph: r(), lp: l * 2.17 + r() * 0.8, sp: SPD * (0.9 + r() * 0.2) });
  }
  const NVS = (SEG + 1) * 2, n = streaks.length;
  const pos = new Float32Array(n * NVS * 3), col = new Float32Array(n * NVS * 3), idx = [];
  for (let k = 0; k < n; k++) for (let q = 0; q < SEG; q++) { const a = k * NVS + q * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3)); geo.setAttribute("color", new THREE.BufferAttribute(col, 3)); geo.setIndex(idx);
  const m = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, m); mesh.frustumCulled = false; mesh.userData.noAO = true;
  const g = new THREE.Group(); g.add(mesh); g.userData.abs = true;
  const wake = keyed(o.wake || [{ at: 0, v: 30 }], "v", 30), mix = keyed(o.mix || [], "v", 0), op = keyed(o.op || [{ at: 0, v: 1 }], "v", 1);
  const base = new THREE.Color(o.color || "#9fd8ff").multiplyScalar(num(o.gain, 0.5));
  const P = (x, z0, y, t, A, mx, lp) => {
    const az = Math.abs(z0), sz = Math.sign(z0) || 1, near = Math.exp(-Math.pow(x / (1.4 * R), 2));
    let z = z0;
    if (az < 1.2 * R) z = z0 + sz * (1.2 * R - az) * near; else z = z0 + sz * 0.45 * R * near * Math.exp(-(az - 1.2 * R) / (1.6 * R));
    if (x > 0) {
      const env = smooth(clamp(x / (1.6 * R))) * Math.exp(-Math.max(0, az - R) / (3.2 * R));
      z += A * env * Math.sin(2 * Math.PI * (x / LAM - t / PER) + mx * lp) * (1 - 0.55 * mx);
    }
    return z;
  };
  const span = X1 - X0, view = new THREE.Vector3(), tg = new THREE.Vector3(), sd = new THREE.Vector3();
  POST.push((t, cp) => {
    const O = op(t); mesh.visible = O > 0.01; if (!mesh.visible) return;
    const A = wake(t), mx = clamp(mix(t));
    for (let k = 0; k < n; k++) {
      const s = streaks[k], head = X0 + ((((s.ph * span + t * s.sp) % span) + span) % span);
      for (let q = 0; q <= SEG; q++) {
        const x = head - LEN * q / SEG, z = P(x, s.z0, s.y, t, A, mx, s.lp), x2 = x + 2, z2 = P(x2, s.z0, s.y, t, A, mx, s.lp);
        tg.set(x2 - x, 0, z2 - z).normalize(); view.set(cp.x - x, cp.y - s.y, cp.z - z).normalize(); sd.crossVectors(tg, view).normalize();
        const w = W * (1 - 0.7 * q / SEG);
        const fade = O * (1 - q / SEG) * smooth(clamp((x - X0) / 80)) * smooth(clamp((X1 - x) / 120)) * (Math.abs(z) < R * 0.98 && Math.abs(x) < R ? 0 : 1);
        const v = k * NVS + q * 2;
        pos.set([x + sd.x * w, s.y + sd.y * w, z + sd.z * w, x - sd.x * w, s.y - sd.y * w, z - sd.z * w], v * 3);
        col.set([base.r * fade, base.g * fade, base.b * fade, base.r * fade, base.g * fade, base.b * fade], v * 3);
      }
    }
    geo.attributes.position.needsUpdate = geo.attributes.color.needsUpdate = true;
  });
  return g;
};

// lujiazui: the Shanghai World Financial Center (the "bottle opener", 492 m) at o.swfc, Jin Mao Tower (420 m, stepped
// octagon) at o.jinmao, the Oriental Pearl Tower (468 m) at o.pearl, and the Huangpu river (o.river [x, z, angle deg]).
KIT.lujiazui = (o) => {
  const g = new THREE.Group();
  const fac = (glass, rx, ry) => { const t = facadeTex(glass, shade(glass, 1.3), shade(glass, 0.7)); t.repeat.set(rx, ry); return t; };
  // SWFC: a square that narrows to a blade, with the open top
  const [sx, sz] = vec(o.swfc, [170, -60]);
  const sw = new THREE.Group(); sw.position.set(sx, 0, sz); sw.rotation.y = num(o.swfc_rot, 0.6); g.add(sw);
  const bg = new T3.BoxGeometry(58, 440, 58, 1, 8, 1); bg.translate(0, 220, 0);
  const p = bg.attributes.position; for (let k = 0; k < p.count; k++) { const y = p.getY(k), f = lerp(1, 0.3, Math.pow(y / 440, 1.2)); p.setZ(k, p.getZ(k) * f); }
  bg.computeVertexNormals();
  const swm = new T3.MeshStandardMaterial({ map: fac("#6f8796", 14, 100), roughness: 0.22, metalness: 0.5 });
  sw.add(new THREE.Mesh(bg, swm));
  for (const s of [-1, 1]) { const pr = new THREE.Mesh(new T3.BoxGeometry(14, 52, 15), swm); pr.position.set(s * 22, 466, 0); sw.add(pr); }
  const bridge = new THREE.Mesh(new T3.BoxGeometry(58, 8, 15), swm); bridge.position.y = 488; sw.add(bridge);
  // Jin Mao: a stepped octagonal pagoda with a spire
  const [jx, jz] = vec(o.jinmao, [-60, 180]);
  const jm = new THREE.Group(); jm.position.set(jx, 0, jz); g.add(jm);
  const jmm = new T3.MeshStandardMaterial({ map: fac("#7d8a8f", 16, 40), roughness: 0.35, metalness: 0.55 });
  let y = 0, r0 = 27;
  for (let k = 0; k < 14; k++) {
    const h = lerp(50, 10, k / 13), rb = r0, rt = r0 * 0.975;
    const s = new THREE.Mesh(new T3.CylinderGeometry(rt, rb, h, 8), jmm); s.position.y = y + h / 2; jm.add(s);
    const lip = new THREE.Mesh(new T3.CylinderGeometry(rt * 1.06, rt * 1.06, 1.4, 8), mat("#c9ced1")); lip.position.y = y + h; jm.add(lip);
    y += h; r0 = rt * 0.985;
  }
  const crown = new THREE.Mesh(new T3.CylinderGeometry(3, r0, 28, 8), jmm); crown.position.y = y + 14; jm.add(crown);
  const jsp = new THREE.Mesh(new T3.CylinderGeometry(0.4, 2, 40, 8), mat("#c8cfd4")); jsp.position.y = y + 28 + 20; jm.add(jsp);
  // Oriental Pearl: three legs, three columns, two big pink spheres, a small one and the spire
  const [px, pz] = vec(o.pearl, [-320, -200]);
  const pe = new THREE.Group(); pe.position.set(px, 0, pz); g.add(pe);
  const pink = new T3.MeshStandardMaterial({ color: "#c8487c", metalness: 0.6, roughness: 0.3 }), pc = mat("#d8d2c8");
  for (let k = 0; k < 3; k++) {
    const a = k / 3 * Math.PI * 2, c = new THREE.Mesh(new T3.CylinderGeometry(4.5, 5, 350, 12), pc); c.position.set(Math.cos(a) * 9, 175, Math.sin(a) * 9); pe.add(c);
    const leg = new THREE.Mesh(new T3.CylinderGeometry(3, 3.5, 110, 10), pc); leg.position.set(Math.cos(a + 1.05) * 30, 45, Math.sin(a + 1.05) * 30); leg.rotation.set(Math.sin(a + 1.05) * 0.45, 0, -Math.cos(a + 1.05) * 0.45); pe.add(leg);
  }
  for (const [yy, rr] of [[93, 25], [263, 25], [350, 8]]) { const s = new THREE.Mesh(new T3.SphereGeometry(rr, 40, 24), pink); s.position.y = yy; pe.add(s); }
  for (let k = 0; k < 5; k++) { const s = new THREE.Mesh(new T3.SphereGeometry(5, 20, 12), pink); s.position.y = 140 + k * 24; s.position.x = 0; pe.add(s); }
  const ps = new THREE.Mesh(new T3.CylinderGeometry(0.8, 4, 118, 10), mat("#c8cfd4")); ps.position.y = 350 + 59; pe.add(ps);
  // the river
  const [rx, rz, ra] = vec(o.river, [-700, 0, 25]);
  const river = new THREE.Mesh(new T3.PlaneGeometry(420, 6000), new T3.MeshStandardMaterial({ color: "#3f6878", roughness: 0.12, metalness: 0.2 }));
  river.rotation.x = -Math.PI / 2; river.rotation.z = ra * Math.PI / 180; river.position.set(rx, 0.6, rz); g.add(river);
  const away = (o.away || []).map((w) => [num(w.from, -1e9), num(w.to, 1e9)]);   // windows when the three towers step out
  g.userData.tick = (t) => { const off = away.some(([f, e]) => t >= f && t < e); sw.visible = jm.visible = pe.visible = !off; };
  return g;
};


// walkietalkie: 20 Fenchurch Street, London, 160 m. Wider at the top; the south face (-z) curves out as it rises and
// is concave in plan, so it works like a giant concave mirror. With it, the street in front: a road along x, pavements
// and a row of low stone buildings across the road. Keys (0..1): o.build raises it floor by floor; o.curve [{at, v}]
// draws glowing lines along the south face to show the curve; o.rays_in / o.rays_out draw the sunlight coming in
// (parallel, from o.sun) and bouncing off the south face into one spot (o.focus); o.hot [{at, v}] lights that spot;
// o.fins [{at, v}] adds the aluminium sunshade fins from the bottom up; o.glare [{at, v}] makes the face shine.
KIT.walkietalkie = (o) => {
  const H = 160, W = 62, root = new THREE.Group();
  const zs = (x, y) => -(18 + 16 * Math.pow(y / H, 1.5)) - 5 * Math.pow(2 * x / W, 2);   // south face
  const zn = (x, y) => 18 + 8 * Math.pow(y / H, 1.5) + 2 * Math.pow(2 * x / W, 2);       // north face
  const hw = (y) => (W / 2) * (1 + 0.04 * y / H);
  const topY = (z, zS, zN) => H - 12 * (z - zS) / (zN - zS);
  const gridGeo = (fn, na, nb, uS, vS) => {     // a grid na x nb, rows of b (height) outermost, so drawRange reveals rows
    const pos = [], uv = [], idx = [];
    for (let b = 0; b <= nb; b++) for (let a = 0; a <= na; a++) { const [x, y, z, u, v] = fn(a / na, b / nb); pos.push(x, y, z); uv.push(u / uS, v / vS); }
    for (let b = 0; b < nb; b++) for (let a = 0; a < na; a++) { const p = b * (na + 1) + a, q = p + na + 1; idx.push(p, p + 1, q, p + 1, q + 1, q); }
    const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals();
    return g;
  };
  const glassTex = facadeTex(o.glass || "#8aa1ae", "#dfe5e8", "#6d7f8a");
  const faceMat = new T3.MeshStandardMaterial({ map: glassTex, roughness: num(o.rough, 0.3), metalness: 0.6, side: T3.DoubleSide, emissive: new T3.Color("#fff1c4"), emissiveIntensity: 0 });
  const sideMat = new T3.MeshStandardMaterial({ map: glassTex, roughness: 0.15, metalness: 0.6, side: T3.DoubleSide });
  const NY = 40, faces = [];
  const addFace = (fn, na, m) => { const g = gridGeo(fn, na, NY, 3.5, 4.0); const me = new THREE.Mesh(g, m); root.add(me); faces.push({ me, na }); return me; };
  const sx = (a, y) => -hw(y) + 2 * hw(y) * a;
  const yAt = (b, x, z, zS, zN) => b * topY(z, zS, zN);
  addFace((a, b) => { const y0 = b * H, x = sx(a, y0), zS = zs(x, y0), zN = zn(x, y0), y = yAt(b, x, zS, zS, zN); return [x, y, zs(x, y), a * 2 * hw(y), y]; }, 40, faceMat);
  addFace((a, b) => { const y0 = b * H, x = -sx(a, y0), zS = zs(x, y0), zN = zn(x, y0), y = yAt(b, x, zN, zS, zN); return [x, y, zn(x, y), a * 2 * hw(y), y]; }, 40, sideMat);
  for (const s of [-1, 1]) addFace((a, b) => { const y0 = b * H, x = s * hw(y0), zS = zs(x, y0), zN = zn(x, y0), z = s > 0 ? lerp(zS, zN, a) : lerp(zN, zS, a), y = yAt(b, x, z, zS, zN); return [s * hw(y), y, s > 0 ? lerp(zs(x, y), zn(x, y), a) : lerp(zn(x, y), zs(x, y), a), a * 40, y]; }, 10, sideMat);
  const roofG = gridGeo((a, b) => { const x = sx(a, H), zS = zs(x, H), zN = zn(x, H), z = lerp(zS, zN, b); return [x, topY(z, zS, zN) + 0.3, z, a * 30, b * 20]; }, 20, 10, 1, 1);
  const roof = new THREE.Mesh(roofG, new T3.MeshStandardMaterial({ color: "#c3d3da", roughness: 0.2, metalness: 0.4, side: T3.DoubleSide })); root.add(roof);
  for (const f of faces) { const n = f.me.geometry.attributes.normal; void n; }
  // the curve lines: one up the middle of the south face, one across it at 2/3 height
  const lineMat = new THREE.MeshBasicMaterial({ color: "#ffd34d", toneMapped: false, transparent: true, opacity: 0 });
  const up = [], across = [];
  for (let k = 0; k <= 30; k++) { const y = 4 + k / 30 * 150; up.push(new T3.Vector3(0, y, zs(0, y) - 0.6)); }
  for (let k = 0; k <= 30; k++) { const y = 105, x = -hw(y) + 1 + k / 30 * (2 * hw(y) - 2); across.push(new T3.Vector3(x, y, zs(x, y) - 0.6)); }
  for (const pts of [up, across]) root.add(new THREE.Mesh(new T3.TubeGeometry(new T3.CatmullRomCurve3(pts), 80, 0.55, 8), lineMat));
  // the fins: one strip every 4 m from about the 3rd to the 34th floor, sticking out 1.6 m
  const FR = [], fpos = [], fidx = [];
  for (let y = 12; y <= 138; y += 4) FR.push(y);
  for (const y of FR) for (let k = 0; k < 30; k++) {
    const xa = -hw(y) + 0.5 + k / 30 * (2 * hw(y) - 1), xb = -hw(y) + 0.5 + (k + 1) / 30 * (2 * hw(y) - 1);
    const za = zs(xa, y), zb = zs(xb, y), o1 = 1.6, base = fpos.length / 3;
    fpos.push(xa, y, za - 0.1, xb, y, zb - 0.1, xa, y - 0.35, za - o1, xb, y - 0.35, zb - o1);
    fidx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
  }
  const fg = new THREE.BufferGeometry(); fg.setAttribute("position", new THREE.Float32BufferAttribute(fpos, 3)); fg.setIndex(fidx); fg.computeVertexNormals();
  const finsMesh = new THREE.Mesh(fg, new T3.MeshStandardMaterial({ color: "#d9dcde", metalness: 0.55, roughness: 0.35, side: T3.DoubleSide })); root.add(finsMesh);
  const perRow = 30 * 6;
  // the street: pavement, road, kerbs, and the low buildings across the road
  const street = new THREE.Group(); root.add(street);
  const slab = (w, d, x, z, y, c) => { const m = new THREE.Mesh(new T3.BoxGeometry(w, 0.3, d), mat(c)); m.position.set(x, y, z); street.add(m); };
  slab(420, 30, 0, -42, 0.15, "#b9b4aa");       // plaza and pavement on the building's side
  slab(420, 12, 0, -63, 0.05, "#3c3e42");       // the road (Eastcheap)
  slab(420, 5, 0, -71.5, 0.2, "#b4afa5");       // the far pavement
  for (let k = -20; k <= 20; k++) { const m = new THREE.Mesh(new T3.BoxGeometry(3, 0.02, 0.18), mat("#e8e4d8")); m.position.set(k * 9, 0.22, -63); street.add(m); }
  const r = rng(num(o.seed, 7)), stones = ["#d8cdb6", "#c9b79a", "#b8a58a", "#d5c7ae", "#a98a6e", "#cfc3ad"];
  let x = -200;
  while (x < 200) {
    const w = 12 + r() * 12, h = 16 + r() * 14, c = stones[Math.floor(r() * stones.length)];
    const t = facadeTex(shade(c, 0.45), c, shade(c, 0.85)); t.repeat.set(Math.max(2, Math.round(w / 3.4)), Math.max(3, Math.round(h / 3.6)));
    const b = new THREE.Mesh(new T3.BoxGeometry(w - 0.4, h, 20), new THREE.MeshLambertMaterial({ map: t, noDetail: true })); b.position.set(x + w / 2, h / 2, -84); street.add(b);
    const shop = new THREE.Mesh(new T3.BoxGeometry(w - 1.2, 3.6, 0.3), mat(["#1f4d3a", "#6a1f24", "#20304f", "#2c2c2c"][Math.floor(r() * 4)])); shop.position.set(x + w / 2, 2.2, -73.9); street.add(shop);
    const sign = new THREE.Mesh(new T3.BoxGeometry(w - 1.6, 0.8, 0.2), mat("#e9e2cf")); sign.position.set(x + w / 2, 4.3, -73.95); street.add(sign);
    x += w;
  }
  for (let k = -6; k <= 6; k++) { const p = new THREE.Mesh(new T3.CylinderGeometry(0.09, 0.12, 6, 8), mat("#2b2f33")); p.position.set(k * 30 + 8, 3, -70); street.add(p); }
  // sunlight in and out
  const sun = new T3.Vector3(...vec(o.sun, [0.15, 0.62, -0.77])).normalize(), F = new T3.Vector3(...vec(o.focus, [4, 0.9, -61]));
  const pts = [];
  for (let i = 0; i < 7; i++) for (let j = 0; j < 6; j++) { const y = 40 + j * 20, xx = (-0.8 + 1.6 * i / 6) * hw(y); pts.push(new T3.Vector3(xx, y, zs(xx, y) - 0.3)); }
  const NS = pts.length * 2, SEG = 2, pos = new Float32Array(NS * 4 * 3), col = new Float32Array(NS * 4 * 3), idx = [];
  for (let k = 0; k < NS; k++) { const a = k * 4; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const rg = new THREE.BufferGeometry(); rg.setAttribute("position", new THREE.BufferAttribute(pos, 3)); rg.setAttribute("color", new THREE.BufferAttribute(col, 3)); rg.setIndex(idx);
  const rays = new THREE.Mesh(rg, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false, side: THREE.DoubleSide }));
  rays.frustumCulled = false; rays.userData.noAO = true; root.add(rays);
  const spot = new THREE.Mesh(new T3.CircleGeometry(1, 48), new THREE.MeshBasicMaterial({ color: "#fff0b0", transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
  spot.rotation.x = -Math.PI / 2; spot.position.set(F.x, 0.203, F.z); spot.userData.noAO = true; root.add(spot);
  const spot2 = spot.clone(); spot2.material = spot.material.clone(); spot2.position.y = 0.205; root.add(spot2);
  const kb = keyed(o.build || [{ at: 0, v: 1 }], "v", 1), kc = keyed(o.curve || [], "v", 0), ki = keyed(o.rays_in || [], "v", 0), ko = keyed(o.rays_out || [], "v", 0);
  const kh = keyed(o.hot || [], "v", 0), kf = keyed(o.fins || [], "v", 0), kg = keyed(o.glare || [], "v", 0);
  const warm = new THREE.Color("#ffd27a"), v1 = new T3.Vector3(), v2 = new T3.Vector3(), d = new T3.Vector3(), vw = new T3.Vector3(), sd = new T3.Vector3();
  const sd2 = new T3.Vector3();
  const ribbon = (k, A, B, w, c, cp, w2 = w) => {
    d.subVectors(B, A); vw.set(cp.x - (A.x + B.x) / 2, cp.y - (A.y + B.y) / 2, cp.z - (A.z + B.z) / 2); sd.crossVectors(d, vw).normalize(); sd2.copy(sd).multiplyScalar(w2); sd.multiplyScalar(w);
    pos.set([A.x + sd.x, A.y + sd.y, A.z + sd.z, A.x - sd.x, A.y - sd.y, A.z - sd.z, B.x + sd2.x, B.y + sd2.y, B.z + sd2.z, B.x - sd2.x, B.y - sd2.y, B.z - sd2.z], k * 12);
    col.set([c[0] * warm.r, c[0] * warm.g, c[0] * warm.b, c[0] * warm.r, c[0] * warm.g, c[0] * warm.b, c[1] * warm.r, c[1] * warm.g, c[1] * warm.b, c[1] * warm.r, c[1] * warm.g, c[1] * warm.b], k * 12);
  };
  POST.push((t, cp) => {
    const pi = clamp(ki(t)), po = clamp(ko(t)), fins = clamp(kf(t));
    rays.visible = pi > 0.005 || po > 0.005;
    if (rays.visible) pts.forEach((P, n) => {
      const L = 260; v1.copy(P).addScaledVector(sun, L); v2.copy(v1).lerp(P, pi);
      ribbon(n * 2, v1, v2, 0.45, [0.0, 0.16 * pi], cp);
      const blocked = clamp((fins * 175 - P.y) / 10);   // fins hide the rays row by row as they go up
      const q = po * (1 - blocked); v2.copy(P).lerp(F, q);
      ribbon(n * 2 + 1, P, v2, 0.42, [0.2 * q, 0.2 * q * (1 - 0.85 * q)], cp, lerp(0.42, 0.07, q));
    });
    rg.attributes.position.needsUpdate = rg.attributes.color.needsUpdate = true;
  });
  root.userData.tick = (t) => {
    const b = clamp(kb(t));
    for (const f of faces) f.me.geometry.setDrawRange(0, Math.round(b * NY) * f.na * 6);
    roof.visible = b > 0.99; street.visible = true;
    lineMat.opacity = clamp(kc(t));
    const fins = clamp(kf(t)); finsMesh.visible = fins > 0.003; fg.setDrawRange(0, Math.round(fins * FR.length) * perRow);
    const h = clamp(kh(t)) * (1 - fins);
    spot.material.opacity = h * (0.5 + 0.08 * Math.sin(t * 9)); spot.scale.setScalar(3.6 + 0.3 * Math.sin(t * 5));
    spot2.material.opacity = h * 0.14; spot2.scale.setScalar(8);
    faceMat.emissiveIntensity = clamp(kg(t)) * 0.1 * (1 - 0.7 * fins);
  };
  return root;
};

// sedan: a black saloon (a Jaguar XJ-like car), 5.1 m long, nose along +x. o.heat [{at, v}] makes the side facing +z
// glow; o.melt [{at, v}] droops the wing mirror and warps the door panels on that side; o.badge [{at, v}] drips the
// badge on the boot lid; o.smoke [{at, v}] lets wisps rise.
KIT.sedan = (o) => {
  const g = new THREE.Group(), paint = new T3.MeshStandardMaterial({ color: o.color || "#0c0e12", metalness: 0.85, roughness: 0.22 });
  const glassM = new T3.MeshStandardMaterial({ color: "#1b232b", metalness: 0.6, roughness: 0.08 }), chrome = new T3.MeshStandardMaterial({ color: "#d6dade", metalness: 1, roughness: 0.15 });
  const part = (geo, m, x, y, z) => { const me = new THREE.Mesh(geo, m); me.position.set(x, y, z); g.add(me); return me; };
  const bodyG = new T3.BoxGeometry(5.1, 0.72, 1.86, 10, 2, 2), bp = bodyG.attributes.position;
  for (let k = 0; k < bp.count; k++) { const x = bp.getX(k), y = bp.getY(k); if (y > 0) bp.setY(k, y - 0.12 * Math.pow(Math.abs(x) / 2.55, 3)); if (Math.abs(x) > 2.3) bp.setZ(k, bp.getZ(k) * 0.94); }
  bodyG.computeVertexNormals();
  part(bodyG, paint, 0, 0.66, 0);
  const cabG = new T3.BoxGeometry(2.7, 0.56, 1.6, 4, 1, 1), cp2 = cabG.attributes.position;
  for (let k = 0; k < cp2.count; k++) if (cp2.getY(k) > 0) { cp2.setX(k, cp2.getX(k) * 0.72 - 0.1); cp2.setZ(k, cp2.getZ(k) * 0.86); }
  cabG.computeVertexNormals();
  part(cabG, glassM, -0.25, 1.3, 0);
  const roofT = part(new T3.BoxGeometry(1.95, 0.05, 1.38), paint, -0.32, 1.585, 0); void roofT;
  for (const [x, z] of [[1.6, 0.86], [1.6, -0.86], [-1.6, 0.86], [-1.6, -0.86]]) { const w = part(new T3.CylinderGeometry(0.36, 0.36, 0.26, 24), mat("#15171a"), x, 0.36, z); w.rotation.x = Math.PI / 2; const hub = part(new T3.CylinderGeometry(0.2, 0.2, 0.27, 16), chrome, x, 0.36, z); hub.rotation.x = Math.PI / 2; }
  for (const z of [0.6, -0.6]) { part(new T3.BoxGeometry(0.05, 0.14, 0.42), new THREE.MeshBasicMaterial({ color: "#fff6dc" }), 2.56, 0.78, z); part(new T3.BoxGeometry(0.05, 0.12, 0.44), new THREE.MeshBasicMaterial({ color: "#a3121c" }), -2.56, 0.8, z); }
  part(new T3.BoxGeometry(0.06, 0.26, 0.7), chrome, 2.56, 0.6, 0);
  // the +z side: door panels that warp and glow, the wing mirror, the badge
  const panelG = new T3.PlaneGeometry(3.4, 0.62, 30, 6), pp = panelG.attributes.position, base = pp.array.slice();
  const panelM = new T3.MeshStandardMaterial({ color: o.color || "#0c0e12", metalness: 0.85, roughness: 0.22, emissive: new T3.Color("#ff5a14"), emissiveIntensity: 0 });
  const panel = part(panelG, panelM, 0.1, 0.68, 0.94);
  const mirG = new THREE.Group(); mirG.position.set(0.95, 1.1, 0.88); g.add(mirG);
  const mirM = new T3.MeshStandardMaterial({ color: o.color || "#0c0e12", metalness: 0.8, roughness: 0.25, emissive: new T3.Color("#ff6a1a"), emissiveIntensity: 0 });
  const mir = new THREE.Mesh(new T3.BoxGeometry(0.16, 0.16, 0.26), mirM); mir.position.set(0, 0, 0.18); mirG.add(mir);
  const badgeM = new T3.MeshStandardMaterial({ color: "#d8dce0", metalness: 1, roughness: 0.2, emissive: new T3.Color("#ff8a2a"), emissiveIntensity: 0 });
  const badge = new THREE.Mesh(new T3.CylinderGeometry(0.07, 0.07, 0.02, 20), badgeM); badge.rotation.z = Math.PI / 2; badge.position.set(-2.57, 0.92, 0); g.add(badge);
  const drip = new THREE.Mesh(new T3.SphereGeometry(0.035, 10, 8), badgeM); drip.position.set(-2.58, 0.85, 0); g.add(drip);
  const smokeN = 24, sp = new Float32Array(smokeN * 3), sm = new THREE.Points(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(sp, 3)), new THREE.PointsMaterial({ color: "#e8e8e8", size: 0.9, transparent: true, opacity: 0, depthWrite: false, map: (() => { const c = document.createElement("canvas"); c.width = c.height = 64; const x = c.getContext("2d"), gr = x.createRadialGradient(32, 32, 0, 32, 32, 32); gr.addColorStop(0, "rgba(255,255,255,1)"); gr.addColorStop(1, "rgba(255,255,255,0)"); x.fillStyle = gr; x.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c); })() }));
  sm.userData.noAO = true; g.add(sm);
  const heat = keyed(o.heat || [], "v", 0), melt = keyed(o.melt || [], "v", 0), kbadge = keyed(o.badge || [], "v", 0), smoke = keyed(o.smoke || [], "v", 0);
  g.userData.tick = (t) => {
    const h = clamp(heat(t)), m = clamp(melt(t)), bd = clamp(kbadge(t));
    panelM.emissiveIntensity = mirM.emissiveIntensity = h * (0.2 + 0.05 * Math.sin(t * 7));
    for (let k = 0; k < pp.count; k++) { const x = base[k * 3], y = base[k * 3 + 1]; pp.setZ(k, m * 0.09 * Math.sin(x * 3.1 + y * 5) * (0.5 + 0.5 * Math.sin(x * 1.3))); }
    pp.needsUpdate = true; panelG.computeVertexNormals();
    mirG.rotation.x = m * 0.7; mir.scale.set(1, 1 + m * 0.8, 1 - m * 0.3); mir.position.y = -m * 0.08;
    badgeM.emissiveIntensity = bd * 0.25; badge.scale.set(1, 1, 1); drip.scale.set(1, 1 + bd * 3, 1); drip.position.y = 0.85 - bd * 0.12; drip.visible = bd > 0.05;
    const s = clamp(smoke(t)); sm.material.opacity = s * 0.35;
    for (let k = 0; k < smokeN; k++) { const ph = (t * 0.35 + k / smokeN) % 1; sp.set([0.6 + Math.sin(k * 2.3) * 1.4, 1.0 + ph * 3.2, 1.0 + ph * 0.6 + Math.cos(k) * 0.2], k * 3); }
    sm.geometry.attributes.position.needsUpdate = true;
  };
  return g;
};

// egg: a fried egg on the pavement, o.scale times life size (about 12 cm across). o.fry [{at, v}] turns the white
// from clear to cooked with browned edges.
KIT.egg = (o) => {
  const s = num(o.scale, 1), g = new THREE.Group(), r = rng(num(o.seed, 2));
  const shape = new T3.Shape(), N = 40;
  for (let k = 0; k <= N; k++) { const a = k / N * Math.PI * 2, rr = 0.06 * (1 + 0.18 * Math.sin(a * 3 + 1) + 0.1 * Math.sin(a * 5) + (r() - 0.5) * 0.06); const x = Math.cos(a) * rr, y = Math.sin(a) * rr; if (k === 0) shape.moveTo(x, y); else shape.lineTo(x, y); }
  const whiteM = new T3.MeshStandardMaterial({ color: "#ffffff", roughness: 0.35, transparent: true, opacity: 0.35 });
  const white = new THREE.Mesh(new T3.ExtrudeGeometry(shape, { depth: 0.006, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.006, bevelSegments: 2 }), whiteM);
  white.rotation.x = -Math.PI / 2; white.position.y = 0.002; g.add(white);
  const edgeM = new T3.MeshStandardMaterial({ color: "#b57a3a", roughness: 0.6, transparent: true, opacity: 0 });
  const edge = new THREE.Mesh(new T3.ShapeGeometry(shape), edgeM); edge.rotation.x = -Math.PI / 2; edge.position.y = 0.0015; edge.scale.setScalar(1.06); g.add(edge);
  const yolk = new THREE.Mesh(new T3.SphereGeometry(0.022, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), new T3.MeshStandardMaterial({ color: "#ffb21e", roughness: 0.25 }));
  yolk.scale.set(1, 0.7, 1); yolk.position.set(0.008, 0.01, -0.006); g.add(yolk);
  g.scale.setScalar(s);
  const fry = keyed(o.fry || [], "v", 0);
  g.userData.tick = (t) => { const f = clamp(fry(t)); whiteM.opacity = 0.35 + 0.65 * f; edgeM.opacity = f * 0.9; };
  return g;
};

// gherkin: 30 St Mary Axe, 180 m, the bullet with spiral bands. cheesegrater: the Leadenhall Building, 225 m, a wedge
// whose south face slopes. Both for the City skyline.
KIT.gherkin = (o) => {
  const H = num(o.h, 180), pts = [];
  for (let k = 0; k <= 40; k++) { const t = k / 40; pts.push(new T3.Vector2(28 * Math.sqrt(Math.max(0, 1 - Math.pow((t - 0.42) / 0.58, 2))) + 0.01, t * H)); }
  const c = document.createElement("canvas"); c.width = 256; c.height = 256; const x = c.getContext("2d");
  x.fillStyle = "#8fa6b6"; x.fillRect(0, 0, 256, 256);
  x.strokeStyle = "#24364d"; x.lineWidth = 34;
  for (let k = -2; k < 4; k++) { x.beginPath(); x.moveTo(k * 128, 256); x.lineTo(k * 128 + 256, 0); x.stroke(); }
  x.strokeStyle = "rgba(255,255,255,0.35)"; x.lineWidth = 2;
  for (let k = 0; k < 256; k += 16) { x.beginPath(); x.moveTo(0, k); x.lineTo(256, k); x.stroke(); x.beginPath(); x.moveTo(k, 0); x.lineTo(k, 256); x.stroke(); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = T3.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.repeat.set(6, 3);
  return new THREE.Mesh(new T3.LatheGeometry(pts, 64), new T3.MeshStandardMaterial({ map: t, roughness: 0.2, metalness: 0.5 }));
};
KIT.cheesegrater = (o) => {
  const H = num(o.h, 225), geo = new T3.BoxGeometry(48, H, 42, 1, 1, 1); geo.translate(0, H / 2, 0);
  const p = geo.attributes.position; for (let k = 0; k < p.count; k++) if (p.getY(k) > 1 && p.getZ(k) < 0) p.setZ(k, 16);
  geo.computeVertexNormals();
  const tex = facadeTex("#9fb0ba", "#e4e8ea", "#c0682f"); tex.repeat.set(12, 56);
  const m = new THREE.Mesh(geo, new T3.MeshStandardMaterial({ map: tex, roughness: 0.2, metalness: 0.5 }));
  return m;
};

// ---------------- pisa kit. pisatower: the Leaning Tower in metres (about 54 m, 19.6 m wide foundation), leaning towards
// -x, with the ground cut open along z = 0 so the soil layers show. Keys ([{at, v}]): o.storeys 0..8 drops the storeys in
// one by one; o.lean degrees; o.sink metres above its final level (the layers under it sag as it settles); o.cut 1 hides
// everything in front of z = 0; o.squeeze pushes water out of the clay and firms it; o.plumb draws the overhang line;
// o.drill pushes seven tubes in under the high side, o.soil carries earth up them and grows the spoil heap; o.mark shows
// a fixed red line along the low edge at o.mark_lean degrees.
KIT.pisatower = (o) => {
  const root = new THREE.Group(), tower = new THREE.Group(), front = new THREE.Group(), section = new THREE.Group();
  root.add(tower, front, section);
  const marble = mat("#efe9db"), wallM = mat("#bfb49d"), band = mat("#a9a596"), dark = mat("#3b342b"), under = mat("#8d8577");
  const cyl = (R0, R1, h, y, m, seg = 48) => { const me = new THREE.Mesh(new T3.CylinderGeometry(R1, R0, h, seg), m); me.position.y = y + h / 2; return me; };
  const arcade = (g, y0, h, R, n, cr, blind) => {
    const w = 2 * R * Math.sin(Math.PI / n), ch = h * 0.6, ph = h - ch - 0.35, ar = w / 2 - cr * 0.9;
    const sh = new T3.Shape(); sh.moveTo(-w / 2, 0); sh.lineTo(-ar, 0); sh.absarc(0, 0, ar, Math.PI, 0, true); sh.lineTo(w / 2, 0); sh.lineTo(w / 2, ph); sh.lineTo(-w / 2, ph); sh.lineTo(-w / 2, 0);
    const pg = new T3.ExtrudeGeometry(sh, { depth: 0.5, bevelEnabled: false, curveSegments: 10 });
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2, ac = a + Math.PI / n, rc = R * Math.cos(Math.PI / n);
      const p = new THREE.Mesh(pg, marble); p.position.set(Math.sin(a) * rc - Math.sin(a) * 0.5, y0 + ch, Math.cos(a) * rc - Math.cos(a) * 0.5); p.rotation.y = a; g.add(p);
      const c = new THREE.Mesh(new T3.CylinderGeometry(cr * 0.85, cr, ch - 0.5, 8), marble); c.position.set(Math.sin(ac) * (R - 0.25), y0 + (ch - 0.5) / 2, Math.cos(ac) * (R - 0.25)); g.add(c);
      const cap = new THREE.Mesh(new T3.BoxGeometry(cr * 2.9, 0.5, cr * 2.9), marble); cap.position.set(Math.sin(ac) * (R - 0.25), y0 + ch - 0.25, Math.cos(ac) * (R - 0.25)); cap.rotation.y = ac; g.add(cap);
      if (blind && k % 2 === 0) { const d = new THREE.Mesh(new T3.BoxGeometry(0.7, 1.4, 0.3), dark); d.position.set(Math.sin(a) * (R - 0.62), y0 + ch - 1.2, Math.cos(a) * (R - 0.62)); d.rotation.y = a; g.add(d); }
    }
  };
  const storeys = [], LV = [0, 11, 17.2, 23.4, 29.6, 35.8, 42, 48.2, 54.4];
  for (let s = 0; s < 8; s++) {
    const g = new THREE.Group(), y = LV[s], h = LV[s + 1] - y;
    if (s === 0) { g.add(cyl(7.2, 7.2, h - 0.4, y, marble)); arcade(g, y + 0.5, h - 0.9, 7.75, 15, 0.42, true); g.add(cyl(8.0, 8.0, 0.5, y, band)); for (const yy of [3, 5]) g.add(cyl(7.24, 7.24, 0.4, yy, band)); }
    else if (s < 7) {
      g.add(cyl(6.1, 6.1, h - 0.4, y, wallM)); arcade(g, y, h - 0.35, 7.7, 30, 0.2, false);
      for (let k = 0; k < 4; k++) { const a = k * 1.57 + s * 0.8, d = new THREE.Mesh(new T3.BoxGeometry(0.95, 2.5, 0.3), dark); d.position.set(Math.sin(a) * 6.1, y + 1.4, Math.cos(a) * 6.1); d.rotation.y = a; g.add(d); }
    } else {
      g.add(cyl(5.0, 5.0, h - 0.8, y, marble)); arcade(g, y, h - 0.8, 5.7, 12, 0.3, false);
      for (let k = 0; k < 6; k++) { const a = k * Math.PI / 3, d = new THREE.Mesh(new T3.BoxGeometry(1.5, 3.1, 0.3), dark); d.position.set(Math.sin(a) * 5.0, y + 1.7, Math.cos(a) * 5.0); d.rotation.y = a; g.add(d); }
      for (let k = 0; k < 24; k++) { const a = k / 24 * Math.PI * 2, r = new THREE.Mesh(new T3.BoxGeometry(0.12, 1.0, 0.12), dark); r.position.set(Math.sin(a) * 7.6, y + 0.6, Math.cos(a) * 7.6); g.add(r); }
      const rail = new THREE.Mesh(new T3.TorusGeometry(7.6, 0.07, 6, 48), dark); rail.rotation.x = Math.PI / 2; rail.position.y = y + 1.1; g.add(rail);
    }
    const R = s === 7 ? 6.0 : 8.05; g.add(cyl(R - 0.15, R, 0.4, y + h - 0.42, marble)); 
    const m = merged(g, false); shadow(m); tower.add(m); storeys.push({ m, y0: m.position.y });
  }
  tower.add(cyl(9.4, 9.8, 2.6, -5.5, under), cyl(9.8, 9.8, 1.9, -2.9, under), cyl(8.0, 8.0, 1.1, -1.05, band));
  // the ground: grass behind and (hidden when cut) in front; a pale path; the marble ring round the base
  const grassM = mat("#6f9c46"), pathM = mat("#d9d0bd");
  const half = (z0, z1, par) => { const m = new THREE.Mesh(new T3.PlaneGeometry(2400, Math.abs(z1 - z0)), grassM); m.rotation.x = -Math.PI / 2; m.position.set(0, 0, (z0 + z1) / 2); par.add(m); };
  half(-1200, 0, root); half(0, 1200, front);
  const ringB = new THREE.Mesh(new T3.RingGeometry(8, 12.5, 48, 1, 0, Math.PI), pathM), ringF = new THREE.Mesh(new T3.RingGeometry(8, 12.5, 48, 1, Math.PI, Math.PI), pathM);
  for (const [m, par] of [[ringB, root], [ringF, front]]) { m.rotation.x = -Math.PI / 2; m.position.y = 0.05; par.add(m); }
  const strip = (w, d, x, z, par) => { const m = new THREE.Mesh(new T3.PlaneGeometry(w, d), pathM); m.rotation.x = -Math.PI / 2; m.position.set(x, 0.04, z); par.add(m); };
  strip(5, 240, -24, -121, root); strip(5, 300, -24, 150, front); strip(60, 5, 3, 20, front);
  // the cut face: grass edge, 10 m of silt, 30 m of soft clay, then sand; it sags under the tower
  const c = document.createElement("canvas"); c.width = 2048; c.height = 1024; const x = c.getContext("2d"), r = rng(5), DP = 66, py = (d) => d / DP * 1024;
  const lay = (a, b, col) => { x.fillStyle = col; x.fillRect(0, py(a), 2048, py(b) - py(a) + 1); };
  lay(0, 10, "#c39a63"); lay(10, 40, "#6f8796"); lay(40, 66, "#d8b874"); lay(0, 0.7, "#5c7f38"); lay(0.7, 1.6, "#6e4f31");
  for (let k = 0; k < 9000; k++) { const d = 1.6 + r() * 64, clay = d > 10 && d < 40; x.fillStyle = clay ? `rgba(${r() < 0.5 ? "40,60,75" : "190,210,220"},0.16)` : `rgba(${r() < 0.5 ? "90,60,25" : "255,235,190"},0.28)`; x.fillRect(r() * 2048, py(d), clay ? 14 + r() * 40 : 2 + r() * 4, clay ? 1.5 : 3); }
  for (let d = 4; d < 66; d += 3) { x.strokeStyle = d > 10 && d < 40 ? "rgba(225,238,245,0.5)" : "rgba(80,52,20,0.4)"; x.lineWidth = 3; x.beginPath(); x.moveTo(0, py(d)); x.lineTo(2048, py(d)); x.stroke(); }
  x.fillStyle = "#39474f"; x.fillRect(0, py(10) - 3, 2048, 6); x.fillRect(0, py(40) - 3, 2048, 6);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const fg = new T3.PlaneGeometry(150, DP, 150, 44); fg.translate(0, -DP / 2, 0);
  const fp = fg.attributes.position, fy = Float32Array.from({ length: fp.count }, (_, k) => fp.getY(k));
  section.add(new THREE.Mesh(fg, new T3.MeshStandardMaterial({ map: tex, roughness: 0.95, emissive: new T3.Color("#ffffff"), emissiveMap: tex, emissiveIntensity: 0.22 })));
  for (const s of [-1, 1]) { const m = new THREE.Mesh(new T3.PlaneGeometry(600, DP), mat("#8d7a5c")); m.position.set(s * 375, -DP / 2, 0); section.add(m); }
  // firmer clay under the base, and the water leaving it
  const gc = document.createElement("canvas"); gc.width = gc.height = 128; const gx = gc.getContext("2d"), gr = gx.createRadialGradient(64, 64, 4, 64, 64, 63);
  gr.addColorStop(0, "rgba(24,38,52,1)"); gr.addColorStop(0.6, "rgba(24,38,52,0.75)"); gr.addColorStop(1, "rgba(24,38,52,0)"); gx.fillStyle = gr; gx.fillRect(0, 0, 128, 128);
  const firm = new THREE.Mesh(new T3.PlaneGeometry(40, 36), new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(gc), transparent: true, opacity: 0, depthWrite: false })); firm.position.set(0, -20, 0.15); section.add(firm);
  const ND = 110, drops = new T3.InstancedMesh(new T3.SphereGeometry(0.34, 10, 8), new T3.MeshStandardMaterial({ color: "#5cc8ff", roughness: 0.1, emissive: new T3.Color("#1e90d8"), emissiveIntensity: 0.6 }), ND); drops.frustumCulled = false; section.add(drops);
  const dd = []; for (let k = 0; k < ND; k++) dd.push({ x: (r() * 2 - 1) * 8, y: -11 - r() * 20, p: r(), z: 0.3 + r() * 1.2, s: 0.7 + r() * 0.6 });
  // overhang line
  const red = new THREE.MeshBasicMaterial({ color: "#ff3b30", toneMapped: false }), pl = new THREE.Group(); root.add(pl);
  const vline = new THREE.Mesh(new T3.CylinderGeometry(0.13, 0.13, 1, 8), red), hline = new THREE.Mesh(new T3.BoxGeometry(1, 0.35, 0.35), red), bob = new THREE.Mesh(new T3.ConeGeometry(0.5, 1.3, 16), red), endA = new THREE.Mesh(new T3.BoxGeometry(0.2, 1.4, 0.2), red), endB = endA.clone(); bob.rotation.x = Math.PI; pl.add(vline, hline, bob, endA, endB);
  const mark = new THREE.Group(), ml = new THREE.Mesh(new T3.CylinderGeometry(0.14, 0.14, 60, 8), red); ml.position.set(-8.3, 30, 0); mark.add(ml); mark.rotation.z = num(o.mark_lean, 8.5) * Math.PI / 180; root.add(mark);
  // drills: tubes from the surface on the high side (+x) to just under the foundation edge
  const A = new T3.Vector3(25, 1.0, 0), B = new T3.Vector3(5.5, -8.2, 0), dir = B.clone().sub(A), L = dir.length(), tubeG = new T3.CylinderGeometry(0.42, 0.42, L, 14, 1, true); tubeG.translate(0, -L / 2, 0);
  const q = new T3.Quaternion().setFromUnitVectors(new T3.Vector3(0, -1, 0), dir.clone().normalize()), drills = [], rig = new THREE.Group(); root.add(rig);
  const steel = new T3.MeshStandardMaterial({ color: "#dfe7ee", metalness: 0.3, roughness: 0.3, transparent: true, opacity: 0.5, side: T3.DoubleSide, depthWrite: false }), yellow = mat("#f2b31b"), iron = mat("#3a3f45"), clod = mat("#7a5230");
  for (let k = 0; k < 7; k++) {
    const z = -6.5 + k * 1.95 + (k > 3 ? -0.6 : 0), g = new THREE.Group(); g.position.set(0, 0, z); rig.add(g);
    const tb = new THREE.Mesh(tubeG, steel); tb.position.copy(A); tb.quaternion.copy(q); g.add(tb);
    const mc = new THREE.Group(); mc.position.copy(A); g.add(mc); mc.add(box(1.1, 2.6, 1.1, yellow, 0, 1.2, 0), box(0.5, 5, 0.3, iron, 0.8, 1.4, 0));
    g.add(box(2.6, 0.7, 1.3, iron, 26.5, 0.35, 0));
    const cl = []; for (let j = 0; j < 9; j++) { const m = new THREE.Mesh(new T3.IcosahedronGeometry(0.34, 0), clod); g.add(m); cl.push(m); }
    drills.push({ tb, cl, k });
  }
  const heap = new THREE.Mesh(new T3.ConeGeometry(4.2, 3, 20), clod); heap.position.set(34, 1.5, -3); root.add(heap);
  for (const g of [front, rig]) shadow(g);
  const crowd = new THREE.Group(), kw = keyed(o.people || [], "v", 1); (o.front_people || []).forEach((p) => { const m = pisaTourist(p); m.position.set(...vec(p.pos)); m.rotation.y = num(p.rot, 0); crowd.add(m); }); front.add(crowd);
  const kb = keyed(o.storeys || [], "v", 8), kl = keyed(o.lean || [], "v", 5.5), ks = keyed(o.sink || [], "v", 0), kc = keyed(o.cut || [], "v", 0), kq = keyed(o.squeeze || [], "v", 0), kp = keyed(o.plumb || [], "v", 0), kd = keyed(o.drill || [], "v", 0), ke = keyed(o.soil || [], "v", 0), km = keyed(o.mark || [], "v", 0), kr = keyed(o.sag || [], "v", 2);
  const M = new T3.Matrix4(), Z = new T3.Vector3(); let last = "";
  root.userData.tick = (t) => {
    const b = kb(t), lean = kl(t) * Math.PI / 180, cut = kc(t) > 0.5;
    storeys.forEach((s, k) => { const u = clamp(b - k); s.m.visible = u > 0.01; s.m.position.y = s.y0 + (1 - easeInOut(u)) * 14; });
    tower.rotation.z = lean; tower.position.y = ks(t);
    front.visible = !cut; crowd.visible = kw(t) > 0.5; section.visible = cut;
    const sag = kr(t);
    if (cut && sag.toFixed(3) !== last) {
      last = sag.toFixed(3);
      for (let k = 0; k < fp.count; k++) { const X = fp.getX(k), d = -fy[k]; fp.setY(k, fy[k] - sag * Math.exp(-Math.pow(X / 13, 4)) * clamp(d / 5) * Math.exp(-Math.max(0, d - 6) / 22)); }
      fp.needsUpdate = true; fg.computeVertexNormals();
    }
    const sq = clamp(kq(t)); firm.material.opacity = 0.62 * sq;
    drops.visible = cut && sq > 0.02 && sq < 0.985;
    if (drops.visible) { dd.forEach((p, k) => { const u = (p.p + t * 0.55) % 1, s = Math.sign(p.x) || 1, w = Math.sin(u * Math.PI) * p.s; Z.set(p.x + s * u * 17, p.y + u * u * 5, p.z); M.makeScale(w, w, w); M.setPosition(Z); drops.setMatrixAt(k, M); }); drops.instanceMatrix.needsUpdate = true; }
    const p = clamp(kp(t)); pl.visible = p > 0.01;
    if (pl.visible) {
      const tx = -8.1 * Math.cos(lean) - 48.2 * Math.sin(lean), ty = 48.2 * Math.cos(lean) - 8.1 * Math.sin(lean), hl = ty * clamp(p * 1.6);
      vline.scale.y = hl; vline.position.set(tx, ty - hl / 2, 0); bob.position.set(tx, ty - hl + 0.6, 0);
      const x0 = -8.1, w = (x0 - tx) * clamp((p - 0.6) / 0.4); hline.visible = endA.visible = endB.visible = w > 0.05; hline.scale.x = Math.max(0.01, w); hline.position.set(tx + w / 2, 0.9, 0.0); endA.position.set(tx, 0.9, 0); endB.position.set(tx + w, 0.9, 0);
    }
    mark.visible = km(t) > 0.5;
    const d = clamp(kd(t)), e = clamp(ke(t)); rig.visible = d > 0.005; heap.visible = e > 0.01; heap.scale.setScalar(Math.max(0.01, Math.cbrt(e))); heap.position.y = 1.5 * Math.cbrt(e);
    if (rig.visible) for (const D of drills) {
      const dk = clamp(d * 1.5 - D.k * 0.07); D.tb.scale.y = Math.max(0.001, dk);
      D.cl.forEach((m, j) => { const u = (j / D.cl.length + t * 0.45 + D.k * 0.13) % 1; m.visible = e > 0.01 && e < 0.99; m.position.copy(B).lerp(A, u); m.position.z = 0; m.rotation.set(t * 2 + j, j, t); });
    }
  };
  return root;
};
// a tourist in everyday clothes; p.pose "push" holds both arms out and up towards local +x, as if propping up the tower
function pisaTourist(p) {
  const g = new THREE.Group(), skin = mat(p.skin || "#c98f6a"), top = mat(p.top || "#e2574c"), pants = mat(p.pants || "#33435c"), hair = mat(p.hair || "#2c2018");
  const cap = (R, A, B, m) => { const a = new T3.Vector3(...A), b = new T3.Vector3(...B), d = b.clone().sub(a), me = new THREE.Mesh(new T3.CapsuleGeometry(R, d.length(), 4, 12), m); me.position.copy(a).add(b).multiplyScalar(0.5); me.quaternion.setFromUnitVectors(new T3.Vector3(0, 1, 0), d.normalize()); g.add(me); };
  const push = p.pose === "push", lx = push ? 0.12 : 0;
  cap(0.085, [-0.12 - lx, 0.1, 0.1], [-0.02, 0.82, 0.07], pants); cap(0.085, [0.08 + lx, 0.1, -0.1], [0.02, 0.82, -0.07], pants);
  g.add(box(0.28, 0.1, 0.12, mat("#f4f4f4"), -0.08 - lx, 0.05, 0.1), box(0.28, 0.1, 0.12, mat("#f4f4f4"), 0.12 + lx, 0.05, -0.1));
  cap(0.165, [0, 0.95, 0], [push ? 0.05 : 0, 1.28, 0], top);
  if (push) { for (const z of [0.2, -0.2]) { cap(0.055, [0.05, 1.36, z], [0.32, 1.46, z * 0.9], top); cap(0.045, [0.32, 1.46, z * 0.9], [0.56, 1.66, z * 0.7], skin); g.add(box(0.05, 0.17, 0.1, skin, 0.62, 1.77, z * 0.65)); } }
  else for (const z of [0.22, -0.22]) { cap(0.055, [0, 1.34, z], [0.02, 1.08, z * 1.2], top); cap(0.045, [0.02, 1.08, z * 1.2], [0.1, 0.86, z * 1.15], skin); }
  const hx = push ? 0.07 : 0; cap(0.06, [hx, 1.42, 0], [hx, 1.5, 0], skin);
  const hd = new THREE.Mesh(new T3.SphereGeometry(0.125, 20, 16), skin); hd.scale.set(1, 1.18, 0.95); hd.position.set(hx, 1.64, 0); g.add(hd);
  const hr = new THREE.Mesh(new T3.SphereGeometry(0.137, 20, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), hair); hr.position.set(hx - 0.02, 1.67, 0); hr.rotation.z = 0.35; g.add(hr);
  g.scale.setScalar(num(p.scale, 1)); return g;
}

// pisasquare: what stands around the tower: the striped cathedral with its dome, the round baptistery, low ochre houses
// with red roofs, all behind z = -25 (so the cut face stays clear).
KIT.pisasquare = (o) => {
  const g = new THREE.Group(), r = rng(num(o.seed, 12));
  const arcTex = (rows, u, v) => {
    const c = document.createElement("canvas"); c.width = 256; c.height = 256 * 2; const x = c.getContext("2d"); x.fillStyle = "#ece6d8"; x.fillRect(0, 0, 256, 512);
    x.fillStyle = "#b9b6ab"; for (let y = 0; y < 512; y += 64) x.fillRect(0, y, 256, 12);
    const n = 4, h = 512 / rows; for (let j = 0; j < rows; j++) for (let k = 0; k < n; k++) { const X = k * 64 + 32, Y = j * h + h * 0.42; x.fillStyle = "#8d8371"; x.beginPath(); x.arc(X, Y, 20, Math.PI, 0); x.lineTo(X + 20, j * h + h * 0.9); x.lineTo(X - 20, j * h + h * 0.9); x.fill(); x.fillStyle = "#f4efe3"; x.fillRect(X - 35, j * h, 6, h); }
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = T3.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.repeat.set(u, v); return t;
  };
  const wall = (rows, u, v) => new THREE.MeshLambertMaterial({ map: arcTex(rows, u, v), noDetail: true }), lead = mat("#8f9aa0"), red = mat("#b5573a");
  const gable = (w, h, d, m) => { const s = new T3.Shape(); s.moveTo(-w / 2, 0); s.lineTo(w / 2, 0); s.lineTo(0, h); s.lineTo(-w / 2, 0); const ge = new T3.ExtrudeGeometry(s, { depth: d, bevelEnabled: false }); ge.translate(0, 0, -d / 2); return new THREE.Mesh(ge, m); };
  const put = (m, x, y, z, ry = 0) => { m.position.set(x, y, z); m.rotation.y = ry; g.add(m); return m; };
  const CX = num(o.cathedral_x, 34);
  put(new THREE.Mesh(new T3.BoxGeometry(32, 15, 92), wall(2, 6, 1)), CX, 7.5, -82); put(gable(33, 4, 93, lead), CX, 15, -82);
  put(new THREE.Mesh(new T3.BoxGeometry(14, 26, 92), wall(3, 6, 1)), CX, 13, -82); put(gable(15.5, 5, 93, lead), CX, 26, -82);
  put(new THREE.Mesh(new T3.BoxGeometry(70, 20, 17), wall(2, 5, 1)), CX, 10, -80); put(gable(18, 5, 71, lead), CX, 20, -80, Math.PI / 2);
  const apse = put(new THREE.Mesh(new T3.CylinderGeometry(7, 7, 22, 32), wall(3, 4, 1)), CX, 11, -36); void apse; put(new THREE.Mesh(new T3.ConeGeometry(7.6, 4, 32), lead), CX, 24, -36);
  put(new THREE.Mesh(new T3.CylinderGeometry(9, 9, 8, 32), wall(1, 6, 1)), CX, 33, -80); const dm = put(new THREE.Mesh(new T3.SphereGeometry(9, 32, 16, 0, Math.PI * 2, 0, Math.PI / 2), lead), CX, 37, -80); dm.scale.y = 1.25;
  put(new THREE.Mesh(new T3.CylinderGeometry(17.5, 17.5, 30, 48), wall(3, 8, 1)), CX - 8, 15, -205); const bd = put(new THREE.Mesh(new T3.SphereGeometry(17, 40, 16, 0, Math.PI * 2, 0, Math.PI / 2), red), CX - 8, 30, -205); bd.scale.y = 1.2;
  const ochre = ["#e3c08a", "#d9a871", "#ecd3a6", "#d88f63", "#e9d9bd"], win = mat("#5a5148"), houses = new THREE.Group();
  for (let k = 0; k < 150; k++) {
    const z = -60 - r() * 700, side = r() < 0.5 ? -1 : 1, X = z > -300 ? side * (85 + r() * 420) : (r() * 2 - 1) * 520, w = 12 + r() * 14, d = 12 + r() * 12, h = 8 + r() * 9, ry = r() * 0.3;
    const h1 = new THREE.Group(); h1.position.set(X, 0, z); h1.rotation.y = ry; h1.add(box(w, h, d, mat(ochre[Math.floor(r() * 5)]), 0, h / 2, 0)); const rf = gable(d + 1, 3, w + 1, red); rf.position.y = h; rf.rotation.y = Math.PI / 2; h1.add(rf);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) h1.add(box(1.2, 1.8, 0.1, win, -w / 2 + (i + 0.5) * w / 4, 3 + j * 4, d / 2 + 0.04)); houses.add(h1);
  }
  g.add(merged(houses, false)); shadow(g); return g;
};

// marinabay: three leaning-legged hotel towers under a long boat-shaped deck (Marina Bay Sands, simplified)
KIT.marinabay = (o) => {
  const g = new THREE.Group(), tx = facadeTex("#7f9db0", "#e6ecef", "#5d7a8c"); tx.repeat.set(10, 46);
  const gm = new THREE.MeshLambertMaterial({ map: tx, noDetail: true });
  for (const x of [-92, 0, 92]) for (const s of [-1, 1]) { const ge = new T3.BoxGeometry(56, 190, 11, 1, 12, 1), p = ge.attributes.position; for (let k = 0; k < p.count; k++) { const y = (p.getY(k) + 95) / 190; p.setZ(k, p.getZ(k) + s * (6 + (s > 0 ? 20 : 4) * Math.pow(1 - y, 2))); } ge.computeVertexNormals(); const m = new THREE.Mesh(ge, gm); m.position.set(x, 95, 0); g.add(m); }
  const sh = new T3.Shape(); sh.moveTo(-150, -17); sh.quadraticCurveTo(20, -24, 150, -15); sh.quadraticCurveTo(185, -8, 196, 0); sh.quadraticCurveTo(185, 8, 150, 15); sh.quadraticCurveTo(20, 24, -150, 17); sh.quadraticCurveTo(-160, 0, -150, -17);
  const dg = new T3.ExtrudeGeometry(sh, { depth: 9, bevelEnabled: true, bevelSize: 3, bevelThickness: 3, curveSegments: 20 }); dg.rotateX(-Math.PI / 2); const dk = new THREE.Mesh(dg, mat("#f1f3f2")); dk.position.y = 193; g.add(dk);
  const pool = new THREE.Mesh(new T3.BoxGeometry(150, 0.6, 6), mat("#38b6e8")); pool.position.set(-30, 205.5, 16); g.add(pool);
  const r = rng(4); for (let k = 0; k < 46; k++) { const m = new THREE.Mesh(new T3.IcosahedronGeometry(3 + r() * 2, 1), mat(k % 2 ? "#3f7d3a" : "#5a9a48")); m.position.set(-140 + r() * 310, 208, -8 + r() * 16); g.add(m); }
  shadow(g); return g;
};
for (const k of ["pisatower", "pisasquare", "marinabay"]) FLIGHT_KIT.add(k);


// walkingschool: Shanghai's Lagena Primary School (1935, five storeys, T-shaped, 7,600 t) standing on 198 hydraulic legs
// that step in two alternating groups. The whole object moves: o.walk [{at, v}] (0..1) carries it along a curve from
// o.p0 through o.ctrl to o.p1 ([x, z]) while it turns o.turn degrees from o.rot0. o.steps full steps over the whole
// walk. o.build [{at, v}] raises the five floors and the roof one by one. o.highlight [{at, v}] tints the lifting group
// orange. o.tglow [{at, v}] lights a glowing T outline round the roof. o.lift: height of the underside (m).
KIT.walkingschool = (o) => {
  const LIFT = num(o.lift, 2.2), FH = 3.8, NF = 5, g = new THREE.Group();
  const P0 = vec(o.p0, [0, 0]), P1 = vec(o.p1, [-55, 28]), C = vec(o.ctrl, [-32, -6]);
  const R0 = num(o.rot0, 0) * Math.PI / 180, TURN = num(o.turn, 21) * Math.PI / 180, N = num(o.steps, 25), M = 2 * N;
  const RECTS = [[-30, 30, -7, 7], [-7, 7, 7, 33]];       // the bar and the stem of the T (x0, x1, z0, z1)
  // facade textures, one per wall length so the windows keep their size
  const wallCanvas = (() => {   // 1930s render: cream wall, a smallish window with a light frame, a string course
    const c = document.createElement("canvas"); c.width = c.height = 64; const x = c.getContext("2d");
    x.fillStyle = "#e8dcc2"; x.fillRect(0, 0, 64, 64);
    x.fillStyle = "#d6c8aa"; x.fillRect(0, 58, 64, 6);
    x.fillStyle = "#f7f2e6"; x.fillRect(17, 13, 30, 38);
    x.fillStyle = "#33404b"; x.fillRect(20, 16, 24, 32);
    x.fillStyle = "#f7f2e6"; x.fillRect(31, 16, 2, 32); x.fillRect(20, 30, 24, 2);
    return c;
  })();
  const wallT = (bays) => { const t = new THREE.CanvasTexture(wallCanvas); t.wrapS = t.wrapT = T3.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.repeat.set(bays, 1); return t; };
  const wallM = (bays) => new THREE.MeshLambertMaterial({ map: wallT(bays), noDetail: true });
  const plain = mat("#e6dece"), dark = mat("#4a4f55");
  const floors = [];
  const under = new THREE.Group(); g.add(under);
  for (const [x0, x1, z0, z1] of RECTS) {
    const w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const fr = new THREE.Mesh(new T3.BoxGeometry(w + 0.6, 0.6, d + 0.6), dark); fr.position.set(cx, LIFT + 0.3, cz); under.add(fr);
  }
  for (let k = 0; k <= NF; k++) {
    const fl = new THREE.Group(); g.add(fl); floors.push(fl);
    for (const [x0, x1, z0, z1] of RECTS) {
      const w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, y0 = LIFT + 0.6 + k * FH;
      if (k < NF) {
        const mats = [wallM(Math.round(d / 4)), wallM(Math.round(d / 4)), plain, plain, wallM(Math.round(w / 4)), wallM(Math.round(w / 4))];
        const b = new THREE.Mesh(new T3.BoxGeometry(w, FH, d), mats); b.position.set(cx, y0 + FH / 2, cz); fl.add(b);
        const band = new THREE.Mesh(new T3.BoxGeometry(w + 0.25, 0.28, d + 0.25), mat(k === 0 ? "#b9ad95" : "#d8ccb2")); band.position.set(cx, y0 + 0.14, cz); fl.add(band);
      } else {
        const p = new THREE.Mesh(new T3.BoxGeometry(w + 0.5, 0.9, d + 0.5), mat("#d3c7ae")); p.position.set(cx, y0 + 0.45, cz); fl.add(p);
        const r = new THREE.Mesh(new T3.BoxGeometry(w - 0.4, 0.3, d - 0.4), mat("#8c8f8f")); r.position.set(cx, y0 + 0.5, cz); fl.add(r);
      }
    }
  }
  const stair = new THREE.Mesh(new T3.BoxGeometry(6, 3.2, 6), plain); stair.position.set(0, LIFT + 0.6 + NF * FH + 1.6, 3); floors[NF].add(stair);
  // the glowing T round the roof
  const ty = LIFT + 0.6 + NF * FH + 1.0, tpts = [[-30, -7], [30, -7], [30, 7], [7, 7], [7, 33], [-7, 33], [-7, 7], [-30, 7], [-30, -7]];
  const tglowM = new THREE.MeshBasicMaterial({ color: "#ffd34d", toneMapped: false, transparent: true, opacity: 0 });
  for (let i = 0; i < tpts.length - 1; i++) {
    const a = new T3.Vector3(tpts[i][0], ty, tpts[i][1]), b = new T3.Vector3(tpts[i + 1][0], ty, tpts[i + 1][1]);
    const m = new THREE.Mesh(new T3.BoxGeometry(1, 0.7, 0.7), tglowM); m.position.copy(a).lerp(b, 0.5); m.scale.x = a.distanceTo(b) + 0.7;
    m.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x); m.userData.noAO = true; g.add(m);
  }
  // 198 legs on a grid inside the T
  let pts = [];
  for (let s = 2.7; s > 1.5 && pts.length < 198; s -= 0.02) {
    pts = [];
    for (const [x0, x1, z0, z1] of RECTS) for (let x = x0 + s / 2; x < x1; x += s) for (let z = z0 + s / 2; z < z1; z += s) {
      if (z1 === 7 || z > 7.2) pts.push([x, z, Math.round((x - x0) / s) + Math.round((z - z0) / s)]);
    }
  }
  if (pts.length > 198) { const k = pts.length / 198; pts = Array.from({ length: 198 }, (_, i) => pts[Math.floor(i * k)]); }
  const L = pts.length, HOUS = 1.0;
  const housing = new THREE.InstancedMesh(new T3.CylinderGeometry(0.24, 0.24, 1, 12), new T3.MeshStandardMaterial({ color: "#ffffff", roughness: 0.45, metalness: 0.3 }), L);
  const rod = new THREE.InstancedMesh(new T3.CylinderGeometry(0.1, 0.1, 1, 10), new T3.MeshStandardMaterial({ color: "#d9dde1", roughness: 0.2, metalness: 0.95 }), L);
  const foot = new THREE.InstancedMesh(new T3.BoxGeometry(0.8, 0.16, 0.8), mat("#2d3136"), L);
  for (const im of [housing, rod, foot]) { im.frustumCulled = false; g.add(im); }
  const cA = new T3.Color("#f2b01e"), cB = new T3.Color("#ff6a12");
  for (let i = 0; i < L; i++) housing.setColorAt(i, cA);
  const kw = keyed(o.walk || [{ at: 0, v: 0 }], "v", 0), kb = keyed(o.build || [{ at: 0, v: 1 }], "v", 1);
  const kh = keyed(o.highlight || [], "v", 0), kt = keyed(o.tglow || [], "v", 0);
  const pose = (u) => {
    u = clamp(u); const a = (1 - u) * (1 - u), b = 2 * (1 - u) * u, c = u * u;
    return [a * P0[0] + b * C[0] + c * P1[0], a * P0[1] + b * C[1] + c * P1[1], R0 + TURN * u];
  };
  const toWorld = (lx, lz, p) => { const cs = Math.cos(p[2]), sn = Math.sin(p[2]); return [p[0] + lx * cs + lz * sn, p[1] - lx * sn + lz * cs]; };
  const M4 = new T3.Matrix4(), Q = new T3.Quaternion(), S = new T3.Vector3(), V = new T3.Vector3(), UP = new T3.Vector3(0, 1, 0), D = new T3.Vector3();
  const seg = (im, i, a, b, r) => { D.subVectors(b, a); const len = Math.max(0.01, D.length()); Q.setFromUnitVectors(UP, D.normalize()); V.copy(a).lerp(b, 0.5); S.set(1, len, 1); M4.compose(V, Q, S); im.setMatrixAt(i, M4); };
  const top = new T3.Vector3(), mid = new T3.Vector3(), ft = new T3.Vector3();
  g.userData.tick = (t) => {
    const u = clamp(kw(t)), p = pose(u), h = g.parent;
    if (h) { h.userData.base.set(p[0], 0, p[1]); h.position.set(p[0], 0, p[1]); h.rotation.y = p[2]; h.updateMatrixWorld(true); }
    const b = clamp(kb(t)), nvis = Math.ceil(b * (NF + 1) - 1e-6);
    floors.forEach((f, k) => { f.visible = k < nvis; });
    tglowM.opacity = clamp(kt(t)) * (0.75 + 0.25 * Math.sin(t * 6));
    const hl = clamp(kh(t)), q = u * M, c = Math.min(M - 1, Math.floor(q)), hh = q - c;
    for (let i = 0; i < L; i++) {
      const [lx, lz, par] = pts[i], grp = par % 2;
      let wx, wz, lift = 0;
      if (c % 2 === grp) {
        const s = smooth(clamp(hh)), pa = toWorld(lx, lz, pose((c - 0.5) / M)), pb = toWorld(lx, lz, pose((c + 1.5) / M));
        wx = lerp(pa[0], pb[0], s); wz = lerp(pa[1], pb[1], s); lift = 0.55 * Math.sin(Math.PI * clamp(hh)) * (u > 0 && u < 1 ? 1 : 0);
        housing.setColorAt(i, cA.clone().lerp(cB, hl));
      } else {
        const pa = toWorld(lx, lz, pose((c + 0.5) / M)); wx = pa[0]; wz = pa[1];
        housing.setColorAt(i, cA);
      }
      // world foot to local
      ft.set(wx, 0.08 + lift, wz); g.worldToLocal(ft);
      top.set(lx, LIFT, lz); mid.set(lx, LIFT - HOUS, lz);
      seg(housing, i, mid, top); seg(rod, i, ft.clone().setY(ft.y + 0.08), mid);
      M4.compose(ft, Q.identity(), S.set(1, 1, 1)); foot.setMatrixAt(i, M4);
    }
    housing.instanceMatrix.needsUpdate = rod.instanceMatrix.needsUpdate = foot.instanceMatrix.needsUpdate = true;
    if (housing.instanceColor) housing.instanceColor.needsUpdate = true;
  };
  return g;
};

// schoolsite: the building site around the walk. The ground, a hoarding fence, a tower crane, workers; the T outline
// where the school started (o.from_op) and where it ends (o.to_op); the curved route as a glowing arrow (o.route,
// 0..1 drawn); a see-through tower where the new office complex will stand (o.ghost, 0..1). Same o.p0, o.ctrl, o.p1,
// o.rot0, o.turn as the school.
KIT.schoolsite = (o) => {
  const g = new THREE.Group(); g.userData.abs = true;
  const P0 = vec(o.p0, [0, 0]), P1 = vec(o.p1, [-55, 28]), C = vec(o.ctrl, [-32, -6]);
  const R0 = num(o.rot0, 0) * Math.PI / 180, TURN = num(o.turn, 21) * Math.PI / 180;
  const pose = (u) => { const a = (1 - u) * (1 - u), b = 2 * (1 - u) * u, c = u * u; return [a * P0[0] + b * C[0] + c * P1[0], a * P0[1] + b * C[1] + c * P1[1], R0 + TURN * u]; };
  const toWorld = (lx, lz, p) => { const cs = Math.cos(p[2]), sn = Math.sin(p[2]); return [p[0] + lx * cs + lz * sn, p[1] - lx * sn + lz * cs]; };
  const box = (w, h, d, x, y, z, c, ry = 0) => { const m = new THREE.Mesh(new T3.BoxGeometry(w, h, d), mat(c)); m.position.set(x, y, z); m.rotation.y = ry; g.add(m); return m; };
  box(260, 0.2, 200, -30, 0.02, 20, "#9a8468");                                    // packed dirt
  for (const [x, z, w, d] of [[-30, -80, 260, 0.3], [-30, 120, 260, 0.3], [-160, 20, 0.3, 200], [100, 20, 0.3, 200]]) box(w, 2.4, d, x, 1.2, z, "#2f6f9f");
  // tower crane
  box(2.2, 64, 2.2, 62, 32, 62, "#e3a51c"); box(56, 1.6, 1.6, 48, 64.5, 62, "#e3a51c"); box(16, 1.4, 1.4, 76, 64.5, 62, "#e3a51c");
  box(4, 3, 3, 76, 63, 62, "#7d8287"); box(2.6, 2.4, 2.6, 62, 66.2, 62, "#e3a51c");
  const r = rng(5);
  for (let k = 0; k < 9; k++) { const p = KIT.person({ cloth: "#ff7a1a", top: "#ff7a1a", turban: false, scale: 1 }); const a = r() * 6.28; p.position.set(20 + r() * 40 * Math.cos(a), 0.1, -25 + r() * 12); p.rotation.y = r() * 6.28; g.add(p); }
  for (let k = 0; k < 6; k++) { const p = KIT.person({ cloth: "#ff7a1a", top: "#ff7a1a", turban: false, scale: 1 }); p.position.set(-70 + k * 4, 0.1, 50 + (k % 2) * 3); p.rotation.y = 2.5; g.add(p); }
  // T outlines
  const T = [[-30, -7], [30, -7], [30, 7], [7, 7], [7, 33], [-7, 33], [-7, 7], [-30, 7], [-30, -7]];
  const outline = (p, color) => {
    const m = new THREE.MeshBasicMaterial({ color, toneMapped: false, transparent: true, opacity: 0, depthWrite: false });
    for (let i = 0; i < T.length - 1; i++) {
      const a = toWorld(T[i][0], T[i][1], p), b = toWorld(T[i + 1][0], T[i + 1][1], p);
      const s = new THREE.Mesh(new T3.BoxGeometry(1, 0.12, 0.9), m); s.position.set((a[0] + b[0]) / 2, 0.2, (a[1] + b[1]) / 2);
      s.scale.x = Math.hypot(b[0] - a[0], b[1] - a[1]) + 0.9; s.rotation.y = -Math.atan2(b[1] - a[1], b[0] - a[0]); s.userData.noAO = true; g.add(s);
    }
    return m;
  };
  const fromM = outline(pose(0), "#ffffff"), toM = outline(pose(1), "#7dff9a");
  // the route: a ribbon along the centre path with an arrow head
  const NR = 60, rpos = [], ridx = [];
  for (let i = 0; i <= NR; i++) {
    const u = i / NR, p = pose(u), q = pose(Math.min(1, u + 0.01)), dx = q[0] - p[0], dz = q[1] - p[1], l = Math.hypot(dx, dz) || 1, nx = -dz / l * 1.6, nz = dx / l * 1.6;
    rpos.push(p[0] + nx, 0.25, p[1] + nz, p[0] - nx, 0.25, p[1] - nz);
    if (i < NR) { const a = i * 2; ridx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  }
  const rg = new THREE.BufferGeometry(); rg.setAttribute("position", new THREE.Float32BufferAttribute(rpos, 3)); rg.setIndex(ridx);
  const routeM = new THREE.MeshBasicMaterial({ color: "#ffd34d", toneMapped: false, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide });
  const route = new THREE.Mesh(rg, routeM); route.userData.noAO = true; g.add(route);
  const pe = pose(1), pq = pose(0.97), ang = Math.atan2(pe[1] - pq[1], pe[0] - pq[0]);
  const head = new THREE.Mesh(new T3.ConeGeometry(4.5, 9, 3), routeM); head.rotation.set(0, 0, -Math.PI / 2); const hg = new THREE.Group(); hg.add(head);
  hg.position.set(pe[0], 0.3, pe[1]); hg.rotation.y = -ang; hg.scale.set(1, 0.05, 1); hg.rotation.x = 0; g.add(hg); head.userData.noAO = true;
  // the planned office tower, see-through
  const ghostM = new THREE.MeshBasicMaterial({ color: "#7fc4ff", transparent: true, opacity: 0, depthWrite: false, toneMapped: false });
  const edgeM = new THREE.MeshBasicMaterial({ color: "#bfe4ff", transparent: true, opacity: 0, toneMapped: false });
  const GW = 70, GD = 46, GH = 118, gx = 4, gz = 10;
  const ghost = new THREE.Mesh(new T3.BoxGeometry(GW, GH, GD), ghostM); ghost.position.set(gx, GH / 2 + 0.3, gz); ghost.userData.noAO = true; g.add(ghost);
  for (let k = 1; k < 28; k++) { const f = new THREE.Mesh(new T3.BoxGeometry(GW + 0.2, 0.25, GD + 0.2), edgeM); f.position.set(gx, k * GH / 28, gz); f.userData.noAO = true; g.add(f); }
  for (const [sx, sz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const e = new THREE.Mesh(new T3.BoxGeometry(0.6, GH, 0.6), edgeM); e.position.set(gx + sx * GW / 2, GH / 2, gz + sz * GD / 2); e.userData.noAO = true; g.add(e); }
  const kr = keyed(o.route || [], "v", 0), kg = keyed(o.ghost || [], "v", 0), kf = keyed(o.from_op || [], "v", 0), kto = keyed(o.to_op || [], "v", 0);
  g.userData.tick = (t) => {
    const rr = clamp(kr(t)); route.visible = rr > 0.01; rg.setDrawRange(0, Math.round(rr * NR) * 6); hg.visible = rr > 0.98;
    routeM.opacity = 0.85; const gg = clamp(kg(t)); ghostM.opacity = 0.16 * gg; edgeM.opacity = 0.7 * gg; ghost.visible = gg > 0.01;
    fromM.opacity = clamp(kf(t)) * 0.9; toM.opacity = clamp(kto(t)) * 0.9;
  };
  return g;
};


// kirunachurch: Kiruna Church (1912, red wood, about 40 m wide, 672 t): low walls under very steep roofs, a cross gable
// and a small central tower. o.rig [{at, v}] (0..1) rolls two rows of trailers (224 wheels) and steel beams in under it
// and lifts it; o.move [{at, v}] (0..1) carries the whole object along a curve from o.p0 through o.ctrl to o.p1
// ([x, z]), nose first; o.build [{at, v}] grows it from the ground.
KIT.kirunachurch = (o) => {
  const g = new THREE.Group(), ch = new THREE.Group(); g.add(ch);
  const P0 = vec(o.p0, [0, 0]), P1 = vec(o.p1, [1250, -220]), C = vec(o.ctrl, [600, 160]);
  const red = new THREE.MeshLambertMaterial({ color: "#8f2c22" }), roofM = new THREE.MeshLambertMaterial({ color: "#6e231c" });
  const trim = mat("#e9dcc0"), darkM = mat("#2b2f34"), steel = mat("#e3a51c");
  const prism = (w, h, len, m) => { const s = new T3.Shape(); s.moveTo(-w / 2, 0); s.lineTo(w / 2, 0); s.lineTo(0, h); s.lineTo(-w / 2, 0); const ge = new T3.ExtrudeGeometry(s, { depth: len, bevelEnabled: false }); ge.translate(0, 0, -len / 2); return new THREE.Mesh(ge, m); };
  const box = (w, h, d, x, y, z, m, par = ch) => { const b = new THREE.Mesh(new T3.BoxGeometry(w, h, d), m); b.position.set(x, y, z); par.add(b); return b; };
  box(38, 6, 26, 0, 3, 0, red); box(22, 6, 34, 0, 3, 0, red);
  const r1 = prism(28, 19, 40, roofM); r1.rotation.y = Math.PI / 2; r1.position.y = 6; ch.add(r1);
  const r2 = prism(24, 17, 36, roofM); r2.position.y = 6; ch.add(r2);
  box(7, 9, 7, 0, 25, 0, red); const sp = new THREE.Mesh(new T3.ConeGeometry(6, 10, 4), roofM); sp.position.y = 34.5; sp.rotation.y = Math.PI / 4; ch.add(sp);
  const cross = box(0.35, 3, 0.35, 0, 41, 0, mat("#d9b23a")); void cross; box(1.6, 0.35, 0.35, 0, 41.4, 0, mat("#d9b23a"));
  for (const sx of [-1, 1]) { box(0.3, 7, 5, sx * 20.05, 10.5, 0, trim); box(0.32, 6.2, 4.2, sx * 20.1, 10.5, 0, darkM); }
  for (const sz of [-1, 1]) { box(5, 7, 0.3, 0, 10.5, sz * 18.05, trim); box(4.2, 6.2, 0.32, 0, 10.5, sz * 18.1, darkM); }
  for (let k = -3; k <= 3; k++) for (const sz of [-1, 1]) if (Math.abs(k) > 1) { box(2.2, 2.6, 0.3, k * 4.6, 3.4, sz * 13.05, trim); box(1.7, 2.1, 0.32, k * 4.6, 3.4, sz * 13.1, darkM); }
  box(6, 4.5, 4, 21, 2.25, 0, red); const pr = prism(7, 3, 4.6, roofM); pr.rotation.y = Math.PI / 2; pr.position.set(21, 4.5, 0); ch.add(pr);
  // the rig: beams and two rows of trailers, 2 x 28 axle lines x 4 wheels = 224 wheels
  const rig = new THREE.Group(); g.add(rig);
  for (let k = -5; k <= 5; k++) box(0.8, 0.9, 32, k * 3.9, 2.05, 0, steel, rig);
  for (const sz of [-1, 1]) { box(44, 0.7, 0.8, 0, 2.85, sz * 12.6, steel, rig); box(43, 0.7, 4.4, 0, 1.25, sz * 7, mat("#b9241b"), rig); box(3.4, 1.6, 2.6, 23.4, 1.7, sz * 7, mat("#8a8f94"), rig); }
  const wheels = new THREE.InstancedMesh(new T3.CylinderGeometry(0.55, 0.55, 0.5, 14), mat("#16181b"), 224); rig.add(wheels);
  const M4 = new T3.Matrix4(), Q = new T3.Quaternion().setFromEuler(new T3.Euler(Math.PI / 2, 0, 0)), V = new T3.Vector3(), S1 = new T3.Vector3(1, 1, 1); let wi = 0;
  for (const sz of [-1, 1]) for (let a = 0; a < 28; a++) for (const dz of [-1.75, -0.65, 0.65, 1.75]) { V.set(-20.25 + a * 1.5, 0.55, sz * 7 + dz); M4.compose(V, Q, S1); wheels.setMatrixAt(wi++, M4); }
  const km = keyed(o.move || [{ at: 0, v: 0 }], "v", 0), kr = keyed(o.rig || [{ at: 0, v: 1 }], "v", 1), kb = keyed(o.build || [{ at: 0, v: 1 }], "v", 1);
  const pose = (u) => { u = clamp(u); const a = (1 - u) * (1 - u), b = 2 * (1 - u) * u, c = u * u, dx = 2 * (1 - u) * (C[0] - P0[0]) + 2 * u * (P1[0] - C[0]), dz = 2 * (1 - u) * (C[1] - P0[1]) + 2 * u * (P1[1] - C[1]); return [a * P0[0] + b * C[0] + c * P1[0], a * P0[1] + b * C[1] + c * P1[1], -Math.atan2(dz, dx)]; };
  g.userData.tick = (t) => {
    const p = pose(km(t)), h = g.parent;
    if (h) { h.userData.base.set(p[0], 0, p[1]); h.position.set(p[0], 0, p[1]); h.rotation.y = p[2]; }
    const r = clamp(kr(t)); rig.visible = r > 0.02; rig.position.x = -(1 - smooth(clamp(r * 1.6))) * 80;
    ch.position.y = 2.5 * smooth(clamp((r - 0.6) / 0.4)) + 0.01; rig.position.y = 0;
    const b = clamp(kb(t)); ch.scale.y = Math.max(0.001, smooth(b)); ch.visible = b > 0.005;
  };
  return g;
};

// kirunasite: the town around the church. The Kiirunavaara mine hill to the west, old-town houses, the zone where the
// ground is cracking (o.zone [{at, v}] 0..1 grows it from the mine towards the church, with cracks), the road along
// the route (o.widen [{at, v}] 0..1 takes it from 9 m to 24 m wide), a crowd, and the new town centre at the end with
// the church's new plot outlined (o.plot [{at, v}]). Same o.p0, o.ctrl, o.p1 as the church.
KIT.kirunasite = (o) => {
  const g = new THREE.Group(); g.userData.abs = true;
  const P0 = vec(o.p0, [0, 0]), P1 = vec(o.p1, [1250, -220]), C = vec(o.ctrl, [600, 160]), r = rng(num(o.seed, 4));
  const pt = (u) => { const a = (1 - u) * (1 - u), b = 2 * (1 - u) * u, c = u * u; return [a * P0[0] + b * C[0] + c * P1[0], a * P0[1] + b * C[1] + c * P1[1]]; };
  const distRoute = (x, z) => { let d = 1e9; for (let i = 0; i <= 40; i++) { const p = pt(i / 40 * 1.15 - 0.08); d = Math.min(d, Math.hypot(p[0] - x, p[1] - z)); } return d; };
  const box = (w, h, d, x, y, z, c, ry = 0) => { const m = new THREE.Mesh(new T3.BoxGeometry(w, h, d), mat(c)); m.position.set(x, y, z); m.rotation.y = ry; g.add(m); return m; };
  // the mine: a terraced hill and the headframe
  const MX = -820, MZ = 120;
  for (let k = 0; k < 7; k++) { const m = new THREE.Mesh(new T3.CylinderGeometry(330 - k * 40, 370 - k * 40, 34, 28), mat(shade("#5a5d60", 1 - k * 0.04))); m.position.set(MX - 150, 17 + k * 34, MZ); m.scale.z = 1.5; g.add(m); }
  box(40, 90, 40, MX + 250, 45, MZ - 60, "#6f7780"); box(70, 30, 110, MX + 250, 15, MZ + 40, "#8a4a32"); box(16, 24, 16, MX + 250, 102, MZ - 60, "#59616a");
  // houses of the old town and the blocks of the new one
  const cols = ["#b7402f", "#d8b24a", "#e7e0cf", "#6e8a9a", "#9c3a2b", "#c98b3d", "#dfd5bd"];
  for (let k = 0; k < 150; k++) {
    const x = -520 + r() * 900, z = -420 + r() * 840; if (distRoute(x, z) < 34 || Math.hypot(x, z) < 62) continue;
    const w = 9 + r() * 8, d = 8 + r() * 6, h = 4 + r() * 5, ry = r() * 0.6, c = cols[Math.floor(r() * cols.length)];
    box(w, h, d, x, h / 2, z, c, ry); const rf = new THREE.Mesh(new T3.ConeGeometry(Math.max(w, d) * 0.75, 3.4, 4), mat("#3b3f44")); rf.position.set(x, h + 1.7, z); rf.rotation.y = ry + Math.PI / 4; g.add(rf);
  }
  for (let k = 0; k < 46; k++) {
    const x = P1[0] - 260 + r() * 620, z = P1[1] - 330 + r() * 600; if (distRoute(x, z) < 40 || Math.hypot(x - P1[0], z - P1[1]) < 75) continue;
    const w = 22 + r() * 22, d = 18 + r() * 16, h = 12 + r() * 26; box(w, h, d, x, h / 2, z, ["#d9d4c7", "#c9b79a", "#b9c2c8", "#e2c38a"][Math.floor(r() * 4)], r() * 0.3);
  }
  // the cracking zone
  const zoneM = new THREE.MeshBasicMaterial({ color: "#ff3b2a", transparent: true, opacity: 0, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
  const zone = new THREE.Mesh(new T3.CircleGeometry(1, 64), zoneM); zone.rotation.x = -Math.PI / 2; zone.position.set(MX + 120, 0.8, MZ); zone.frustumCulled = false; zone.renderOrder = 5; zone.userData.noAO = true; g.add(zone);
  const crackM = new THREE.MeshBasicMaterial({ color: "#1a0d0a", transparent: true, opacity: 0 }), cracks = [];
  for (let k = 0; k < 16; k++) {
    const a = -0.9 + k / 15 * 1.8 + (r() - 0.5) * 0.1; let x = MX + 120 + Math.cos(a) * 150, z = MZ + Math.sin(a) * 150, dir = a;
    for (let s = 0; s < 9; s++) { const len = 45 + r() * 30; dir = a + (r() - 0.5) * 0.9; const nx = x + Math.cos(dir) * len, nz = z + Math.sin(dir) * len; const m = new THREE.Mesh(new T3.BoxGeometry(len, 0.1, 1.6 + r() * 1.6), crackM); m.position.set((x + nx) / 2, 1.0, (z + nz) / 2); m.rotation.y = -dir; m.scale.z = 2.2; m.userData.noAO = true; m.userData.rad = Math.hypot(nx - MX - 120, nz - MZ); g.add(m); cracks.push(m); x = nx; z = nz; }
  }
  // the road
  const NR = 70, rpos = new Float32Array((NR + 1) * 6), ridx = []; for (let i = 0; i < NR; i++) { const a = i * 2; ridx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
  const rg = new THREE.BufferGeometry(); rg.setAttribute("position", new THREE.BufferAttribute(rpos, 3)); rg.setIndex(ridx);
  const road = new THREE.Mesh(rg, new THREE.MeshLambertMaterial({ color: "#484b50", side: THREE.DoubleSide })); road.frustumCulled = false; g.add(road);
  const NE = (NR + 1) * 6, epos = new Float32Array(NE * 2), eg = new THREE.BufferGeometry(); eg.setAttribute("position", new THREE.BufferAttribute(epos, 3));
  const eidx = []; for (let s = 0; s < 2; s++) for (let i = 0; i < NR; i++) { const a = s * (NR + 1) * 2 + i * 2; eidx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); } eg.setIndex(eidx);
  const edgeM = new THREE.MeshBasicMaterial({ color: "#ffd34d", toneMapped: false, transparent: true, opacity: 0, side: THREE.DoubleSide }); const edges = new THREE.Mesh(eg, edgeM); edges.frustumCulled = false; edges.userData.noAO = true; g.add(edges);
  let lastW = -1;
  const layRoad = (hw) => {
    if (Math.abs(hw - lastW) < 0.01) return; lastW = hw;
    for (let i = 0; i <= NR; i++) {
      const u = i / NR * 1.12 - 0.06, p = pt(u), q = pt(u + 0.01), dx = q[0] - p[0], dz = q[1] - p[1], l = Math.hypot(dx, dz) || 1, nx = -dz / l, nz = dx / l;
      rpos.set([p[0] + nx * hw, 0.3, p[1] + nz * hw, p[0] - nx * hw, 0.3, p[1] - nz * hw], i * 6);
      for (let s = 0; s < 2; s++) { const sg = s ? -1 : 1; epos.set([p[0] + sg * nx * (hw + 0.2), 0.36, p[1] + sg * nz * (hw + 0.2), p[0] + sg * nx * (hw + 1.5), 0.36, p[1] + sg * nz * (hw + 1.5)], (s * (NR + 1) + i) * 6); }
    }
    rg.attributes.position.needsUpdate = eg.attributes.position.needsUpdate = true; rg.computeVertexNormals();
  };
  // people along the first part of the route
  for (let k = 0; k < 44; k++) { const u = 0.02 + r() * 0.5, p = pt(u), q = pt(u + 0.01), dx = q[0] - p[0], dz = q[1] - p[1], l = Math.hypot(dx, dz), sd = r() < 0.5 ? -1 : 1, off = 17 + r() * 9; const pe = KIT.person({ cloth: cols[Math.floor(r() * cols.length)], turban: false, scale: 1 }); pe.position.set(p[0] - dz / l * sd * off, 0.3, p[1] + dx / l * sd * off); pe.rotation.y = r() * 6.28; g.add(pe); }
  // the new plot
  const plotM = new THREE.MeshBasicMaterial({ color: "#7dff9a", toneMapped: false, transparent: true, opacity: 0, depthWrite: false });
  for (const [w, d, x, z] of [[52, 1.4, 0, -22], [52, 1.4, 0, 22], [1.4, 44, -26, 0], [1.4, 44, 26, 0]]) { const m = new THREE.Mesh(new T3.BoxGeometry(w, 0.12, d), plotM); m.position.set(P1[0] + x, 0.4, P1[1] + z); m.userData.noAO = true; g.add(m); }
  const kz = keyed(o.crack || [], "v", 0), kw = keyed(o.widen || [{ at: 0, v: 1 }], "v", 1), kp = keyed(o.plot || [], "v", 0), ke = keyed(o.edges || [], "v", 0);
  g.userData.tick = (t) => {
    const z = clamp(kz(t)), R = lerp(150, 800, z); zone.scale.set(R, R, 1); zoneM.opacity = 0.34 * clamp(z * 6) * (0.85 + 0.15 * Math.sin(t * 4));
    crackM.opacity = clamp(z * 6) * 0.9; for (const c of cracks) c.visible = c.userData.rad < R;
    layRoad(lerp(4.5, 12, smooth(clamp(kw(t))))); edgeM.opacity = clamp(ke(t)) * 0.9; plotM.opacity = clamp(kp(t)) * 0.9;
  };
  return g;
};

// danjiang: Taiwan's Danjiang Bridge (opened 2026). A 920 m deck along x at 22 m above the water, hung from one 200 m
// mast at the origin: a 450 m main span to the west (-x), a 175 m span to the east, then approach spans on piers.
// o.build [{at, v}] (0..1) raises the mast, then lays the deck and strings the cables outwards. o.twin [{at, v}] shows
// a see-through two-tower version; o.piers [{at, v}] shows the extra piers in the water that version would need.
// o.sun [{at, v}] lights a low sun beyond the bridge (down the river, -z). With it: the water and both banks.
KIT.danjiang = (o) => {
  const g = new THREE.Group(), DY = 22, HW = 18;
  const conc = new T3.MeshStandardMaterial({ color: "#eef0ee", roughness: 0.55 }), deckM = new T3.MeshStandardMaterial({ color: "#dfe3e4", roughness: 0.6 });
  const water = new THREE.Mesh(new T3.PlaneGeometry(9000, 9000), new T3.MeshStandardMaterial({ color: "#2f6f8c", roughness: 0.55, metalness: 0.0 })); water.rotation.x = -Math.PI / 2; water.position.y = 0; g.add(water);
  const box = (w, h, d, x, y, z, m, par = g) => { const b = new THREE.Mesh(new T3.BoxGeometry(w, h, d), typeof m === "string" ? mat(m) : m); b.position.set(x, y, z); par.add(b); return b; };
  box(1800, 6, 5000, -1380, 3, 0, "#6f8a5c"); box(2200, 6, 5000, 1500, 3, 0, "#788f63");       // the two banks
  box(700, 3.4, 1400, 470, 1.7, 500, "#8aa56a");                                                // wetland on the east side
  for (const [x, z, s, hh] of [[-1500, -700, 520, 240], [-1900, 300, 600, 300], [-1300, 900, 380, 170], [1700, -900, 560, 230], [2100, 500, 640, 280]]) { const m = new THREE.Mesh(new T3.ConeGeometry(s, hh, 9), mat("#5d7a52")); m.position.set(x, hh / 2 + 4, z); g.add(m); }
  // the mast: two legs that lean in and join, then one spine
  const mast = new THREE.Group(); g.add(mast);
  const tube = (pts, r0, r1) => { const c = new T3.CatmullRomCurve3(pts.map((p) => new T3.Vector3(...p))), ge = new T3.TubeGeometry(c, 40, 1, 14), p = ge.attributes.position, n = 41, per = 15; for (let i = 0; i < n; i++) { const ctr = c.getPointAt(i / 40), rr = lerp(r0, r1, i / 40); for (let j = 0; j < per; j++) { const k = i * per + j; V.set(p.getX(k), p.getY(k), p.getZ(k)).sub(ctr).multiplyScalar(rr).add(ctr); p.setXYZ(k, V.x, V.y, V.z); } } ge.computeVertexNormals(); return new THREE.Mesh(ge, conc); };
  const V = new T3.Vector3();
  for (const s of [-1, 1]) mast.add(tube([[0, 0, s * 27], [0, 30, s * 24], [0, 70, s * 15], [0, 105, s * 5.5], [0, 125, s * 1.5]], 6.2, 4.2));
  mast.add(tube([[0, 118, 0], [0, 150, 0], [0, 180, 0], [0, 200, 0]], 5.2, 1.6));
  for (const s of [-1, 1]) box(16, 5, 16, 0, 1.5, s * 27, conc, mast);
  // deck segments from the mast outwards, with their cables
  const segs = [], cables = [], SL = 25;
  const cab = (x, y, z) => { const a = new T3.Vector3(0, y, 0), b = new T3.Vector3(x, DY + 1.2, z), d = b.clone().sub(a), m = new THREE.Mesh(new T3.CylinderGeometry(0.32, 0.32, 1, 6), conc); m.position.copy(a).lerp(b, 0.5); m.scale.y = d.length(); m.quaternion.setFromUnitVectors(new T3.Vector3(0, 1, 0), d.normalize()); g.add(m); return m; };
  for (let i = 0; i < 18; i++) { const x = -(i + 0.5) * SL, s = box(SL + 0.2, 2.6, HW * 2, x, DY, 0, deckM); box(SL + 0.2, 1.1, 0.5, x, DY + 1.8, HW, "#f7f7f5"); box(SL + 0.2, 1.1, 0.5, x, DY + 1.8, -HW, "#f7f7f5"); segs.push({ m: s, d: i }); if (i > 0) for (const sz of [-1, 1]) cables.push({ m: cab(x, 122 + i * 4.3, sz * (HW - 2)), d: i }); }
  for (let i = 0; i < 7; i++) { const x = (i + 0.5) * SL, s = box(SL + 0.2, 2.6, HW * 2, x, DY, 0, deckM); box(SL + 0.2, 1.1, 0.5, x, DY + 1.8, HW, "#f7f7f5"); box(SL + 0.2, 1.1, 0.5, x, DY + 1.8, -HW, "#f7f7f5"); segs.push({ m: s, d: i * 2.5 }); if (i > 0) for (const sz of [-1, 1]) cables.push({ m: cab(x, 126 + i * 10.5, sz * (HW - 2)), d: i * 2.5 }); }
  for (let i = 0; i < 6; i++) { const x = 175 + (i + 0.5) * 49.2, s = box(49.4, 2.6, HW * 2, x, DY, 0, deckM); segs.push({ m: s, d: 17 }); const p1 = box(5, DY - 1, 9, 175 + i * 49.2, (DY - 1) / 2, 0, conc); segs.push({ m: p1, d: 17 }); }
  box(60, DY + 1.3, 60, -480, (DY + 1.3) / 2, 0, "#b9b6ad"); box(60, DY + 1.3, 60, 500, (DY + 1.3) / 2, 0, "#b9b6ad");
  // the two-tower version and its piers, see-through
  const ghostM = new THREE.MeshBasicMaterial({ color: "#ff5a3c", transparent: true, opacity: 0, depthWrite: false, toneMapped: false }), ghost = new THREE.Group(); g.add(ghost);
  for (const x of [-345, -105]) { for (const s of [-1, 1]) box(9, 150, 9, x, 75, s * 21, ghostM, ghost); box(9, 9, 46, x, 148, 0, ghostM, ghost); box(9, 7, 46, x, 95, 0, ghostM, ghost); }
  const pierM = ghostM.clone(), pg = new THREE.Group(); g.add(pg);
  for (const x of [-400, -345, -290, -225, -160, -105, -50]) box(14, DY + 8, 44, x, (DY + 8) / 2 - 6, 0, pierM, pg);
  ghost.traverse((m) => { m.userData.noAO = true; }); pg.traverse((m) => { m.userData.noAO = true; });
  // the sun
  const sunM = new THREE.MeshBasicMaterial({ color: "#ffd28a", toneMapped: false, transparent: true, opacity: 0, fog: false }), haloM = new THREE.MeshBasicMaterial({ color: "#ff9a4a", toneMapped: false, transparent: true, opacity: 0, depthWrite: false, fog: false });
  const sx = num(o.sun_x, -210), sun = new THREE.Mesh(new T3.SphereGeometry(150, 32, 20), sunM), halo = new THREE.Mesh(new T3.SphereGeometry(330, 32, 20), haloM);
  sun.position.set(sx, 330, -4300); halo.position.copy(sun.position); sun.userData.noAO = halo.userData.noAO = true; g.add(halo); g.add(sun);
  const barW = new THREE.MeshBasicMaterial({ color: "#58b8ff", toneMapped: false, transparent: true, opacity: 0 }), barE = new THREE.MeshBasicMaterial({ color: "#ffd34d", toneMapped: false, transparent: true, opacity: 0 });
  for (const sz of [-1, 1]) { box(448, 3, 3, -226, DY + 5, sz * (HW + 4), barW).userData.noAO = true; box(173, 3, 3, 88.5, DY + 5, sz * (HW + 4), barE).userData.noAO = true; }
  const kspan = keyed(o.spans || [], "v", 0);
  const kb = keyed(o.build || [{ at: 0, v: 1 }], "v", 1), kt = keyed(o.twin || [], "v", 0), kp = keyed(o.piers || [], "v", 0), ks = keyed(o.sun || [], "v", 0);
  g.userData.tick = (t) => {
    const b = clamp(kb(t)), mb = clamp(b / 0.3), sb = clamp((b - 0.3) / 0.7) * 18.5;
    mast.scale.y = Math.max(0.001, smooth(mb)); mast.visible = b > 0.003;
    for (const s of segs) s.m.visible = sb > s.d + 0.2; for (const c of cables) c.m.visible = sb > c.d + 0.7;
    const tw = clamp(kt(t)); ghostM.opacity = 0.42 * tw; ghost.visible = tw > 0.01; const pp = clamp(kp(t)); pierM.opacity = 0.5 * pp; pg.visible = pp > 0.01;
    const sp = clamp(kspan(t)); barW.opacity = clamp(sp * 2); barE.opacity = clamp(sp * 2 - 1);
    const s = clamp(ks(t)); sunM.opacity = s; haloM.opacity = 0.28 * s; sun.visible = halo.visible = s > 0.01;
  };
  return g;
};


// ---- ancient humans ----
const furTex = (base, dark, n = 2600) => {
  const c = document.createElement("canvas"); c.width = c.height = 256; const x = c.getContext("2d"), r = rng(9);
  x.fillStyle = base; x.fillRect(0, 0, 256, 256);
  for (let k = 0; k < n; k++) { const a = r() * 256, b = r() * 256, l = 8 + r() * 14; x.strokeStyle = r() < 0.5 ? dark : shade(base, 1.25); x.globalAlpha = 0.35 + r() * 0.4; x.lineWidth = 1 + r(); x.beginPath(); x.moveTo(a, b); x.lineTo(a + (r() - 0.5) * 6, b + l); x.stroke(); }
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = T3.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.repeat.set(2, 2); return t;
};
const HPOSE = {
  stand: { sl: 0.05, sr: 0.05, al: 0.12, ar: 0.12, el: 0.15, er: 0.15 },
  spear: { sl: 0.05, sr: 0.75, al: 0.14, ar: 0.22, el: 0.2, er: 1.15 },
  shade: { sl: 0.05, sr: 1.9, al: 0.12, ar: 0.25, el: 0.15, er: 1.75, head: -0.12 },
  sit: { y: -0.7, lean: 0.38, sl: 0.95, sr: 0.95, al: 0.05, ar: 0.05, el: 0.75, er: 0.75, hl: 2.05, hr: 2.05, kl: 2.15, kr: 2.15, head: -0.2 },
  warm: { y: -0.7, lean: 0.25, sl: 1.15, sr: 1.15, al: 0.1, ar: 0.1, el: 0.2, er: 0.2, hl: 2.05, hr: 2.05, kl: 2.15, kr: 2.15, head: -0.1 },
  kiss: { lean: 0.09, sl: 0.75, sr: 0.55, al: 0.3, ar: 0.32, el: 0.85, er: 1.0, head: 0.02, cu: 1.05, lid: 1 },
  near: { lean: -0.03, sl: 0.6, sr: 0.45, al: 0.26, ar: 0.28, el: 0.9, er: 0.9, head: 0.06, cu: 0.9 },
  squat: { y: -0.5, lean: 0.5, sl: 0.5, sr: 0.5, al: 0.25, ar: 0.25, el: 0.3, er: 0.3, hl: 1.9, hr: 1.9, kl: 2.2, kr: 2.2, head: -0.4 },
  squatkiss: { y: -0.5, lean: 0.55, sl: 0.6, sr: 0.6, al: 0.4, ar: 0.4, el: 0.4, er: 0.4, hl: 1.9, hr: 1.9, kl: 2.2, kr: 2.2, head: -0.45, lid: 1 },
};
// hominin: a stylised adult, 1.72 m, facing +z. o.skin, o.hair, o.long (long hair), o.beard, o.brow (heavy Neanderthal
// brow), o.ape (long arms, muzzle, o.fur coat colour), o.pose (a name or [{at, pose}]), o.walk (steps a second),
// o.tilt (head roll), o.spear. Keys 0..1: o.wear (hide clothing), o.fuzz (body fur), o.tone (o.skin to o.skin2), o.sweat.
KIT.hominin = (o) => {
  const g = new THREE.Group(), A = !!o.ape, sm = (c, r = 0.72) => new T3.MeshStandardMaterial({ color: c, roughness: r });
  const skinM = sm(o.skin || "#7a4a2e"), bodyM = A ? new T3.MeshStandardMaterial({ map: furTex(o.fur || "#9a4a22", "#4a200e"), roughness: 0.95 }) : skinM;
  const hairM = sm(o.hair || "#1d1410", 0.9), shell = new T3.MeshStandardMaterial({ map: furTex("#4a3222", "#1c110a"), roughness: 1, transparent: true, opacity: 0 }), shells = [];
  const armL = A ? 1.35 : 1, legL = A ? 0.72 : 1;
  const add = (geo, m, par, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1, fuzzy = true) => {
    const me = new THREE.Mesh(geo, m); me.position.set(x, y, z); me.scale.set(sx, sy, sz); me.castShadow = true; par.add(me);
    if (o.fuzz && fuzzy) { const s = new THREE.Mesh(geo, shell); s.position.copy(me.position); s.scale.set(sx * 1.13, sy * 1.03, sz * 1.13); par.add(s); shells.push(s); }
    return me;
  };
  const cap = (r0, r1, l) => { const p = []; for (let k = 0; k <= 6; k++) { const a = -Math.PI / 2 + k / 6 * Math.PI / 2; p.push(new T3.Vector2(Math.max(0.0005, Math.cos(a) * r1), -l + Math.sin(a) * r1)); } for (let k = 1; k < 6; k++) { const u = k / 6; p.push(new T3.Vector2(lerp(r1, r0, u) * (1 + 0.14 * Math.sin(u * Math.PI)), -l + l * u)); } for (let k = 0; k <= 6; k++) { const a = k / 6 * Math.PI / 2; p.push(new T3.Vector2(Math.max(0.0005, Math.cos(a) * r0), Math.sin(a) * r0)); } return new T3.LatheGeometry(p, 20); };
  const HY = 0.92 * (A ? 0.76 : 1), pel = new THREE.Group(); g.add(pel); pel.position.y = HY;
  const torso = new THREE.Group(); pel.add(torso);
  const tp = [[0.0005, -0.12], [0.1, -0.1], [0.155, -0.03], [0.16, 0.04], [0.138, 0.16], [0.15, 0.28], [0.178, 0.4], [0.17, 0.49], [0.11, 0.55], [0.055, 0.58], [0.0005, 0.6]].map(([a, b]) => new T3.Vector2(a * (A ? 1.5 : 1), b));
  add(new T3.LatheGeometry(tp, 28), bodyM, torso, 0, 0, 0, 1.06, 1, 0.68);
  add(cap(0.055, 0.06, 0.1), bodyM, torso, 0, 0.67, 0.0);
  const head = new THREE.Group(); head.position.set(0, 0.7, 0.015); torso.add(head);
  const S = new T3.SphereGeometry(1, 28, 20);
  add(S, A ? bodyM : skinM, head, 0, 0.1, -0.005, 0.092, 0.118, 0.108, false);
  add(S, skinM, head, 0, 0.045, 0.03, 0.068, 0.075, 0.078, false);
  if (A) add(S, skinM, head, 0, 0.035, 0.075, 0.062, 0.05, 0.062, false);
  add(S, skinM, head, 0, 0.075, 0.105, A ? 0.02 : 0.016, A ? 0.012 : 0.025, A ? 0.012 : 0.0155, false);
  add(S, sm("#6b2f28"), head, 0, 0.022, A ? 0.13 : 0.1, 0.027, 0.0085, 0.012, false);
  const lids = [];
  for (const s of [-1, 1]) {
    lids.push(add(S, skinM, head, s * 0.034, 0.105, 0.0895, 0.0185, 0.0135, 0.0165, false)); lids.push(add(S, hairM, head, s * 0.034, 0.0975, 0.1025, 0.0155, 0.0022, 0.005, false));
    add(S, sm("#f3efe6", 0.3), head, s * 0.034, 0.105, 0.088, 0.0145, 0.0105, 0.012, false); add(S, sm("#22140c", 0.2), head, s * 0.034, 0.105, 0.097, 0.0075, 0.0085, 0.006, false);
    add(S, o.brow || A ? skinM : hairM, head, s * 0.034, 0.129, 0.092, 0.028, o.brow || A ? 0.013 : 0.005, o.brow || A ? 0.02 : 0.01, false);
    add(S, skinM, head, s * 0.093, 0.08, -0.005, 0.012, 0.026, 0.018, false);
  }
  if (A) {
    const rr = rng(4), tuft = (par, x, y, z, l, rx, rz, w = 0.026) => { const m = add(cap(w, 0.006, l), bodyM, par, x, y, z, 1, 1, 1, false); m.rotation.set(rx, 0, rz); };
    for (let k = 0; k < 60; k++) { const a = Math.PI * (0.92 + 1.16 * rr()), h = rr(); tuft(head, Math.cos(a) * 0.09, 0.06 + h * 0.13, Math.sin(a) * 0.1 * (1 - h * 0.5), 0.07 + rr() * 0.05, Math.sin(a) * 0.35, Math.cos(a) * 0.35); }
    for (let k = 0; k < 90; k++) { const a = rr() * 6.283, h = 0.1 + rr() * 0.42; tuft(torso, Math.cos(a) * 0.235, h, Math.sin(a) * 0.15, 0.13 + rr() * 0.1, Math.sin(a) * 0.12, Math.cos(a) * 0.12, 0.034); }
    add(S, skinM, head, 0, 0.1, 0.05, 0.074, 0.062, 0.066, false);
  }
  if (!A) {
    const hg = new T3.SphereGeometry(1, 28, 14, 0, Math.PI * 2, 0, Math.PI * 0.56); const h1 = add(hg, hairM, head, 0, 0.115, -0.022, 0.106, 0.122, 0.118, false); h1.rotation.x = -0.3;
    const rr = rng(num(o.seed, 3));
    for (let k = 0; k < (o.long ? 34 : 16); k++) { const a = Math.PI * (0.98 + 1.04 * (k / (o.long ? 33 : 15))), l = o.long ? 0.24 + rr() * 0.1 : 0.07 + rr() * 0.04; const m = add(cap(0.022, 0.008, l), hairM, head, Math.cos(a) * 0.092, 0.115, Math.sin(a) * 0.1 - 0.015, 1, 1, 1, false); m.rotation.set(Math.sin(a) * 0.1, 0, Math.cos(a) * 0.14); }
    if (o.beard) for (let k = 0; k < 15; k++) { const a = Math.PI * (0.08 + 0.84 * k / 14); add(cap(0.018, 0.006, 0.06 + rr() * 0.03), hairM, head, Math.cos(a) * 0.062, 0.015, Math.sin(a) * 0.072 + 0.025, 1, 1, 1, false); }
  }
  const limb = (par, x, y, r, l1, l2, foot) => {
    const a = new THREE.Group(); a.position.set(x, y, 0); par.add(a); add(cap(r[0], r[1], l1), bodyM, a);
    const b = new THREE.Group(); b.position.y = -l1; a.add(b); add(cap(r[1], r[2], l2), bodyM, b);
    if (foot) add(S, skinM, b, 0, -l2 - 0.02, 0.055, 0.045, 0.032, 0.115, false); else { add(S, skinM, b, 0, -l2 - 0.05, 0.005, 0.034, 0.055, 0.02, false); add(S, skinM, b, 0, -l2 - 0.03, 0.028, 0.012, 0.03, 0.012, false); }
    return [a, b];
  };
  const W = A ? 0.25 : 0.19;
  const aL = limb(torso, W, 0.475, (A ? [0.085, 0.07, 0.048] : [0.056, 0.042, 0.029]), 0.28 * armL, 0.25 * armL, false), aR = limb(torso, -W, 0.475, (A ? [0.085, 0.07, 0.048] : [0.056, 0.042, 0.029]), 0.28 * armL, 0.25 * armL, false);
  const lL = limb(pel, 0.085, -0.03, (A ? [0.115, 0.085, 0.055] : [0.085, 0.056, 0.036]), 0.42 * legL, 0.42 * legL, true), lR = limb(pel, -0.085, -0.03, (A ? [0.115, 0.085, 0.055] : [0.085, 0.056, 0.036]), 0.42 * legL, 0.42 * legL, true);
  if (o.spear) { const sp = new THREE.Group(); aR[1].add(sp); sp.position.set(0, -0.3, 0.02); sp.rotation.x = 1.75; add(new T3.CylinderGeometry(0.013, 0.013, 1.9, 8), sm("#6b4a2a"), sp, 0, 0, 0, 1, 1, 1, false); add(new T3.ConeGeometry(0.03, 0.14, 5), sm("#6f7276"), sp, 0, 1.0, 0, 1, 1, 0.4, false); }
  // the hide: a wrap over one shoulder down to mid thigh
  const hide = new THREE.Group(); torso.add(hide);
  if (o.wear) {
    const hm = new T3.MeshStandardMaterial({ map: furTex(o.hide || "#8a6238", "#4a2f17"), roughness: 1, side: T3.DoubleSide });
    const n = 40, m = 14, P = [], I = [], U = [], r2 = rng(5), hem = Array.from({ length: n + 1 }, () => r2() * 0.05); hem[n] = hem[0];
    for (let j = 0; j <= m; j++) for (let i = 0; i <= n; i++) {
      const a = i / n * Math.PI * 2, top = 0.42 + 0.14 * Math.max(0, Math.cos(a)) , v = j / m, y = lerp(-0.42 - hem[i], top, v);
      const rx = y < 0 ? lerp(0.27, 0.185, clamp((y + 0.45) / 0.45)) : lerp(0.18, 0.2, clamp(y / 0.45)), k = 1 + 0.035 * Math.sin(a * 7 + j * 0.4) + (y > 0.47 ? -0.35 * (y - 0.47) / 0.1 : 0);
      P.push(Math.cos(a) * rx * k * 1.03, y, Math.sin(a) * rx * k * (y < 0 ? 0.86 : 0.78)); U.push(i / n * 2, v * 1.6); if (j < m && i < n) { const q = j * (n + 1) + i; I.push(q, q + n + 1, q + 1, q + 1, q + n + 1, q + n + 2); }
    }
    const hg = new THREE.BufferGeometry(); hg.setAttribute("position", new THREE.Float32BufferAttribute(P, 3)); hg.setAttribute("uv", new THREE.Float32BufferAttribute(U, 2)); hg.setIndex(I); hg.computeVertexNormals(); const hh = new THREE.Mesh(hg, hm); hh.castShadow = true; hide.add(hh);
    const belt = new THREE.Mesh(new T3.TorusGeometry(0.198, 0.012, 8, 40), sm("#3a2616")); belt.rotation.x = Math.PI / 2; belt.scale.y = 0.78; belt.position.y = 0.08; hide.add(belt);
  }
  // sweat drops on the chest, face and arms
  const drops = [], dm = new T3.MeshStandardMaterial({ color: "#bfe8ff", roughness: 0.05, metalness: 0.1, emissive: new T3.Color("#4aa8ff"), emissiveIntensity: 0.55, transparent: true, opacity: 0.9 });
  if (o.sweat) { const r3 = rng(8); for (let k = 0; k < 46; k++) { const f = r3() < 0.3, m = new THREE.Mesh(S, dm); (f ? head : torso).add(m); const a = (r3() - 0.5) * 2.4; drops.push({ m, f, a, y: r3(), s: 0.004 + r3() * 0.005, sp: 0.1 + r3() * 0.2 }); } }
  const kw = keyed(typeof o.wear === "object" ? o.wear : [{ at: 0, v: o.wear ? 1 : 0 }], "v", 0), kf = keyed(typeof o.fuzz === "object" ? o.fuzz : [], "v", 0), kt = keyed(o.tone || [], "v", 0), ks = keyed(typeof o.sweat === "object" ? o.sweat : [], "v", 0);
  const c1 = new T3.Color(o.skin || "#7a4a2e"), c2 = new T3.Color(o.skin2 || o.skin || "#4a2a1a"), seq = Array.isArray(o.pose) ? o.pose : [{ at: 0, pose: o.pose || "stand" }];
  const val = (t, k) => { let i = 0; while (i + 1 < seq.length && t >= seq[i + 1].at) i++; const b = (HPOSE[seq[i].pose] || {})[k] || 0; if (i === 0) return b; const a = (HPOSE[seq[i - 1].pose] || {})[k] || 0; return lerp(a, b, smooth(clamp((t - seq[i].at) / num(o.blend, 0.7)))); };
  const wk = num(o.walk, 0), ph = num(o.phase, 0);
  g.userData.tick = (t) => {
    const v = (k) => val(t, k), sw = wk ? Math.sin((t + ph) * wk * Math.PI) : 0, br = Math.sin((t + ph) * 1.9) * 0.012;
    pel.position.y = HY + v("y") * (A ? 0.76 : 1) + (wk ? Math.abs(Math.cos((t + ph) * wk * Math.PI)) * 0.025 : 0);
    torso.rotation.x = v("lean") + br + (wk ? 0.08 : 0); torso.scale.z = 1 + br; head.rotation.set(v("head") + br, Math.sin((t + ph) * 0.6) * 0.07 * (o.still ? 0 : 1), num(o.tilt, 0));
    aL[0].rotation.set(-v("sl") + sw * 0.5, 0, v("al")); aR[0].rotation.set(-v("sr") - sw * (o.spear ? 0.08 : 0.5), 0, -v("ar")); aL[1].rotation.set(-v("el") - (wk ? 0.3 : 0), 0, -v("cu")); aR[1].rotation.set(-v("er") - (wk ? 0.2 : 0), 0, v("cu")); for (const l of lids) l.visible = v("lid") > 0.5;
    lL[0].rotation.set(-v("hl") - sw * 0.5, 0, 0.03); lR[0].rotation.set(-v("hr") + sw * 0.5, 0, -0.03); lL[1].rotation.x = v("kl") + Math.max(0, -sw) * 0.7; lR[1].rotation.x = v("kr") + Math.max(0, sw) * 0.7;
    const w = clamp(kw(t)); hide.visible = w > 0.01; hide.scale.set(1, Math.max(0.01, smooth(w)), 1); hide.position.y = 0.5 * (1 - smooth(w));
    const f = clamp(kf(t)); shell.opacity = f; for (const s of shells) s.visible = f > 0.01;
    skinM.color.copy(c1).lerp(c2, clamp(kt(t)));
    const q = clamp(ks(t)); for (const d of drops) { const y = 1 - ((d.y + t * d.sp) % 1); d.m.visible = q > 0.02; const s = d.s * q; if (d.f) d.m.position.set(Math.sin(d.a) * 0.085, 0.06 + y * 0.1, Math.cos(d.a) * 0.095); else { const yy = 0.02 + y * 0.46, r = lerp(0.142, 0.178, clamp(yy / 0.42)); d.m.position.set(Math.sin(d.a) * r * 1.07, yy, Math.cos(d.a) * r * 0.7 + 0.002); } d.m.scale.set(s, s * 1.7, s); }
  };
  return g;
};

// savanna: warm ground, waving grass (o.clear [[x, z, r]] kept open), acacias, hills.
KIT.savanna = (o) => {
  const g = new THREE.Group(), r = rng(num(o.seed, 6)), clear = o.clear || [];
  const gr = new THREE.Mesh(new T3.CircleGeometry(1200, 48), new THREE.MeshLambertMaterial({ color: o.ground || "#b08c48" })); gr.rotation.x = -Math.PI / 2; gr.receiveShadow = true; g.add(gr);
  const bl = []; const ix = []; for (let b = 0; b < 7; b++) { const a = b * 0.9, dx = Math.cos(a) * 0.12, dz = Math.sin(a) * 0.12, h = 0.6 + (b % 3) * 0.2, w = 0.02, p = bl.length / 3; bl.push(dx - w, 0, dz, dx + w, 0, dz, dx * 2.6, h, dz * 2.6); ix.push(p, p + 1, p + 2); }
  const bg = new THREE.BufferGeometry(); bg.setAttribute("position", new THREE.Float32BufferAttribute(bl, 3)); bg.setIndex(ix); bg.computeVertexNormals();
  const N = num(o.n, 9000), im = new THREE.InstancedMesh(bg, new THREE.MeshLambertMaterial({ color: "#ffffff", side: THREE.DoubleSide }), N), M = new T3.Matrix4(), Q = new T3.Quaternion(), V = new T3.Vector3(), S = new T3.Vector3(), U = new T3.Vector3(0, 1, 0), cc = new T3.Color();
  for (let k = 0; k < N; k++) { let x, z; do { const d = num(o.near, 1.5) + Math.pow(r(), 1.7) * 90, a = r() * 6.283; x = Math.cos(a) * d; z = Math.sin(a) * d; } while (clear.some(([cx, cz, cr]) => Math.hypot(x - cx, z - cz) < cr)); const s = 0.6 + r() * 0.7; Q.setFromAxisAngle(U, r() * 6.283); M.compose(V.set(x, 0, z), Q, S.set(s, s * num(o.tall, 1), s)); im.setMatrixAt(k, M); im.setColorAt(k, cc.set(["#d3b25c", "#c49a45", "#e0c67a", "#a98a3e"][Math.floor(r() * 4)])); }
  im.frustumCulled = false; g.add(im); const wp = new T3.Vector3(); POST.push((t, cp) => { g.getWorldPosition(wp); g.visible = wp.distanceTo(cp) < 1100; });   // far savannas cost nothing
  for (let k = 0; k < 34; k++) { const a = r() * 6.283, d = 28 + r() * 190, x = Math.cos(a) * d, z = Math.sin(a) * d, h = 5 + r() * 4; if (clear.some(([cx, cz]) => Math.hypot(x - cx, z - cz) < 14)) continue; const t = new THREE.Mesh(new T3.CylinderGeometry(0.14, 0.3, h, 8), mat("#5d4530")); t.position.set(x, h / 2, z); t.rotation.z = (r() - 0.5) * 0.25; g.add(t); for (let j = 0; j < 4; j++) { const c = new THREE.Mesh(new T3.SphereGeometry(1, 14, 8), mat(["#66793a", "#5a6c33", "#728542"][j % 3])); c.position.set(x + (r() - 0.5) * 4.5, h + (r() - 0.3) * 0.9, z + (r() - 0.5) * 4.5); c.scale.set(2.6 + r() * 1.6, 0.6 + r() * 0.3, 2.6 + r() * 1.6); c.castShadow = true; g.add(c); } }
  for (let k = 0; k < 12; k++) { const a = k / 12 * 6.283, m = new THREE.Mesh(new T3.SphereGeometry(1, 20, 10), mat("#8a8258")); m.position.set(Math.cos(a) * 900, -30, Math.sin(a) * 900); m.scale.set(260 + r() * 160, 90 + r() * 90, 200); g.add(m); }
  return g;
};

// antelope: runs along o.run [{at, v}] metres of +x from its place; o.tired [{at, v}] stops it, head down, panting.
KIT.antelope = (o) => {
  const g = new THREE.Group(), b = new THREE.Group(); g.add(b); const c = mat("#b0763c"), d = mat("#5a3a20"), w = mat("#efe2c6"), S = new T3.SphereGeometry(1, 20, 14);
  const e = (x, y, z, a, p, q, m, par = b) => { const s = new THREE.Mesh(S, m); s.position.set(x, y, z); s.scale.set(a, p, q); s.castShadow = true; par.add(s); return s; };
  const body = e(0, 1.05, 0, 0.62, 0.27, 0.22, c); e(0, 0.93, 0, 0.5, 0.18, 0.19, w);
  const nk = new THREE.Group(); nk.position.set(0.5, 1.15, 0); b.add(nk); const n1 = new THREE.Mesh(new T3.CylinderGeometry(0.075, 0.14, 0.6, 12), c); n1.position.set(0.12, 0.25, 0); n1.rotation.z = -0.45; nk.add(n1); e(0.34, 0.56, 0, 0.19, 0.095, 0.085, c, nk); e(0.49, 0.52, 0, 0.07, 0.05, 0.05, d, nk);
  for (const s of [-1, 1]) { const h = new THREE.Mesh(new T3.CylinderGeometry(0.008, 0.022, 0.55, 8), d); h.position.set(0.2, 0.88, s * 0.06); h.rotation.set(s * 0.15, 0, 0.3); nk.add(h); e(0.2, 0.62, s * 0.11, 0.03, 0.07, 0.02, c, nk); e(0.38, 0.6, s * 0.075, 0.018, 0.018, 0.012, mat("#100c08"), nk); }
  const L = []; for (const x of [0.42, -0.42]) for (const s of [-1, 1]) { const l = new THREE.Group(); l.position.set(x, 0.98, s * 0.11); b.add(l); const m = new THREE.Mesh(new T3.CylinderGeometry(0.055, 0.022, 0.98, 8), c); m.position.y = -0.49; m.castShadow = true; l.add(m); L.push([l, (x > 0 ? 0 : 2.2) + (s > 0 ? 0 : 0.7)]); }
  const kr = keyed(o.run || [], "v", 0), kt = keyed(o.tired || [], "v", 0);
  g.userData.tick = (t) => { const q = smooth(clamp(kt(t))), f = 1 - q; b.position.x = kr(t); b.position.y = Math.abs(Math.sin(t * 9)) * 0.16 * f - 0.08 * q; for (const [l, p] of L) l.rotation.z = Math.sin(t * 9 + p) * 0.75 * f; nk.rotation.z = -1.0 * q + Math.sin(t * 9) * 0.08 * f; body.scale.y = 0.27 * (1 + q * 0.07 * Math.sin(t * 16)); };
  return g;
};

// firecamp: a rock shelter (open towards -z), ground, stones and a fire at its centre. o.s cave size.
KIT.firecamp = (o) => {
  const g = new THREE.Group(), r = rng(4), R = num(o.s, 7);
  const gr = new THREE.Mesh(new T3.CircleGeometry(400, 40), new THREE.MeshLambertMaterial({ color: "#7d6748" })); gr.rotation.x = -Math.PI / 2; g.add(gr);
  const cg = new T3.SphereGeometry(R, 60, 34, Math.PI * 1.0, Math.PI, 0, Math.PI / 2 + 0.05), p = cg.attributes.position;
  for (let k = 0; k < p.count; k++) { const x = p.getX(k), y = p.getY(k), z = p.getZ(k), n = 1 + 0.09 * Math.sin(x * 1.7 + y * 2.3) + 0.07 * Math.sin(z * 2.9 - y * 1.9) + 0.04 * Math.sin(x * 5 + z * 4); p.setXYZ(k, x * n * 1.1, y * n * 0.72, Math.abs(z) * n); }
  cg.computeVertexNormals(); const cv = new THREE.Mesh(cg, new THREE.MeshLambertMaterial({ color: "#9a7c5c", side: THREE.DoubleSide })); cv.position.z = -0.6; g.add(cv);
  for (let k = 0; k < 11; k++) { const a = k / 11 * 6.283, s = new THREE.Mesh(new T3.DodecahedronGeometry(0.13 + r() * 0.05), mat("#77706a")); s.position.set(Math.cos(a) * 0.5, 0.07, Math.sin(a) * 0.5); g.add(s); }
  for (let k = 0; k < 5; k++) { const l = new THREE.Mesh(new T3.CylinderGeometry(0.045, 0.055, 0.75, 8), mat("#3b2617")); l.position.y = 0.14; l.rotation.set(1.25, k * 1.26, 0, "YXZ"); g.add(l); }
  const fl = []; for (let k = 0; k < 13; k++) { const m = new THREE.Mesh(new T3.SphereGeometry(1, 12, 10), new THREE.MeshBasicMaterial({ color: ["#ff6a12", "#ff9a24", "#ffd35a"][k % 3], transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false })); m.userData.noAO = true; g.add(m); fl.push({ m, a: r() * 6.28, d: r() * 0.17, p: r() * 6, h: 0.3 + r() * 0.3 }); }
  const li = new THREE.PointLight("#ff9a48", 0, 30, 1.3); li.position.set(0, 0.8, 0); g.add(li);
  g.userData.tick = (t) => { for (const f of fl) { const q = 0.75 + 0.3 * Math.sin(t * 7 + f.p); f.m.scale.set(0.09, f.h * q, 0.09); f.m.position.set(Math.cos(f.a) * f.d + Math.sin(t * 5 + f.p) * 0.02, 0.15 + f.h * q * 0.8, Math.sin(f.a) * f.d); } li.intensity = 17 * (1 + 0.12 * Math.sin(t * 11) + 0.08 * Math.sin(t * 17.3)); };
  return g;
};

// sunshield: hot rays falling towards a person at the origin and stopping on a glowing shell. o.op [{at, v}].
KIT.sunshield = (o) => {
  const g = new THREE.Group(), r = rng(3), rays = [], m = new THREE.MeshBasicMaterial({ color: "#ffa21f", transparent: true, opacity: 0, toneMapped: false, depthWrite: false }), D = new T3.Vector3(0.5, 1, 0.45).normalize(), q = new T3.Quaternion().setFromUnitVectors(new T3.Vector3(0, 1, 0), D);
  for (let k = 0; k < 24; k++) { const y = new THREE.Mesh(new T3.CylinderGeometry(0.009, 0.009, 0.55, 6), m); y.quaternion.copy(q); y.userData.noAO = true; g.add(y); const a = r() * 6.28, h = 0.4 + r() * 1.35; rays.push({ y, e: new T3.Vector3(0.05 + 0.26 * Math.cos(a), h, 0.34), p: r() }); }
  const kp = keyed(o.op || [], "v", 0); g.userData.tick = (t) => { const v = clamp(kp(t)); m.opacity = v * 0.85; g.visible = v > 0.01; for (const s of rays) { const u = (s.p + t * 0.9) % 1; s.y.position.copy(s.e).addScaledVector(D, (1 - u) * 2.6 + 0.22); s.y.scale.y = Math.min(1, (1 - u) * 5); } }; return g;
};

// licesplit: one louse becomes two: one stays among hair strands (left), one moves to woven cloth (right). o.split.
KIT.licesplit = (o) => {
  const g = new THREE.Group(), r = rng(2), louse = (c) => { const l = new THREE.Group(), m = new T3.MeshStandardMaterial({ color: c, roughness: 0.35 }), S = new T3.SphereGeometry(1, 26, 18), e = (x, y, z, a, b, d, mm = m) => { const s = new THREE.Mesh(S, mm); s.position.set(x, y, z); s.scale.set(a, b, d); s.castShadow = true; l.add(s); return s; };
    e(0, 0.5, -0.9, 0.62, 0.4, 1.0); for (let k = 0; k < 6; k++) e(0, 0.52, -1.65 + k * 0.3, 0.63 - Math.abs(k - 2.6) * 0.07, 0.4, 0.06, new T3.MeshStandardMaterial({ color: shade(c, 0.62), roughness: 0.4 })); e(0, 0.5, 0.25, 0.44, 0.33, 0.4); e(0, 0.5, 0.82, 0.24, 0.2, 0.3); for (const s of [-1, 1]) { e(s * 0.2, 0.58, 0.85, 0.055, 0.055, 0.055, mat("#0c0806")); const an = e(s * 0.27, 0.52, 1.12, 0.035, 0.035, 0.2); an.rotation.y = s * 0.5; }
    const legs = []; for (let k = 0; k < 3; k++) for (const s of [-1, 1]) { const q = new THREE.Group(); q.position.set(s * 0.34, 0.45, 0.45 - k * 0.3); q.rotation.y = s * (0.45 - k * 0.45); l.add(q); const a = new THREE.Mesh(new T3.CylinderGeometry(0.06, 0.08, 0.6, 10), m); a.rotation.z = Math.PI / 2; a.position.x = s * 0.28; q.add(a); const b = new THREE.Mesh(new T3.CylinderGeometry(0.02, 0.06, 0.55, 10), m); b.position.set(s * 0.6, -0.2, 0); b.rotation.z = s * 0.35; q.add(b); legs.push([q, k + (s > 0 ? 1.5 : 0)]); }
    l.userData.legs = legs; return l; };
  const A = louse("#c69a5e"), B = louse("#d9b98a"); g.add(A); g.add(B);
  const skin = new THREE.Mesh(new T3.PlaneGeometry(40, 40), mat("#a8704a")); skin.rotation.x = -Math.PI / 2; skin.position.set(-20, 0, 0); g.add(skin);
  for (let k = 0; k < 150; k++) { const x = -0.6 - r() * 5, z = -10 + r() * 7.6, a = r() * 0.5 - 0.25;  const h = new THREE.Mesh(new T3.CylinderGeometry(0.045, 0.09, 9, 7), mat("#24170f")); h.position.set(x, 4, z); h.rotation.set(-0.35 + a, 0, 0.15 + a); g.add(h); }
  const c = document.createElement("canvas"); c.width = c.height = 128; const x = c.getContext("2d"); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const v = (i + j) % 2; x.fillStyle = v ? "#c9b48c" : "#b39c72"; x.fillRect(i * 32, j * 32, 32, 32); x.strokeStyle = "rgba(70,50,25,0.45)"; x.lineWidth = 2; for (let q = 4; q < 32; q += 7) { x.beginPath(); if (v) { x.moveTo(i * 32 + q, j * 32); x.lineTo(i * 32 + q, j * 32 + 32); } else { x.moveTo(i * 32, j * 32 + q); x.lineTo(i * 32 + 32, j * 32 + q); } x.stroke(); } x.strokeStyle = "rgba(50,34,14,0.8)"; x.strokeRect(i * 32, j * 32, 32, 32); }
  const tx = new THREE.CanvasTexture(c); tx.wrapS = tx.wrapT = T3.RepeatWrapping; tx.repeat.set(9, 9); tx.colorSpace = THREE.SRGBColorSpace; const cl = new THREE.Mesh(new T3.PlaneGeometry(20, 40), new THREE.MeshLambertMaterial({ map: tx, noDetail: true })); cl.rotation.x = -Math.PI / 2; cl.position.set(10, 0.03, 0); cl.receiveShadow = true; g.add(cl);
  const k = keyed(o.split || [], "v", 0); g.userData.tick = (t) => { const s = smooth(clamp(k(t))); A.position.x = -1.12 * s; B.position.x = 1.12 * s; A.rotation.y = 0.12 * Math.sin(t) + 0.2 * s; B.rotation.y = -0.12 * Math.sin(t * 1.1) - 0.2 * s; B.visible = s > 0.01; for (const l of [A, B]) for (const [q, p] of l.userData.legs) q.rotation.z = 0.12 * Math.sin(t * 6 + p * 2); }; return g;
};

// germs: green microbes drifting from o.a to o.b and back. o.op.
KIT.germs = (o) => {
  const g = new THREE.Group(), r = rng(5), a = vec(o.a), b = vec(o.b), n = num(o.n, 70), s0 = num(o.size, 0.009), m = new T3.MeshStandardMaterial({ color: "#7fe35a", emissive: new T3.Color("#3f9a22"), emissiveIntensity: 0.7, roughness: 0.4 }), ge = new T3.IcosahedronGeometry(1, 1), L = [];
  for (let k = 0; k < n; k++) { const q = new THREE.Mesh(ge, m); g.add(q); L.push({ q, p: r(), d: r() < 0.5, x: (r() - 0.5), y: (r() - 0.5), z: (r() - 0.5), s: s0 * (0.5 + r()), v: 0.12 + r() * 0.16 }); }
  const kp = keyed(o.op || [], "v", 0), sp = num(o.spread, 0.2); g.userData.tick = (t) => { const v = clamp(kp(t)); g.visible = v > 0.01; for (const e of L) { let u = (e.p + t * e.v) % 1; if (e.d) u = 1 - u; const w = Math.sin(u * Math.PI) * sp; e.q.position.set(lerp(a[0], b[0], u) + e.x * w, lerp(a[1], b[1], u) + e.y * w + 0.01 * Math.sin(t * 3 + e.p * 9), lerp(a[2], b[2], u) + e.z * w); e.q.scale.setScalar(e.s * v); e.q.rotation.set(t + e.p * 6, t * 0.7, 0); } }; return g;
};

// kisstree: a glowing family tree, 9 high, growing from one ancestor to four tips. o.grow (0..1).
KIT.kisstree = (o) => {
  const g = new THREE.Group(), wood = new T3.MeshStandardMaterial({ color: "#ffb35a", emissive: new T3.Color("#ff7a2a"), emissiveIntensity: 0.55, roughness: 0.5 }), T = [];
  const br = (pts, r, a, b) => { const c = new T3.CatmullRomCurve3(pts.map((p) => new T3.Vector3(p[0], p[1], 0))), ge = new T3.TubeGeometry(c, 60, r, 10), m = new THREE.Mesh(ge, wood); g.add(m); T.push({ ge, n: ge.index.count, a, b, m }); };
  br([[0, 0], [0, 1.4], [0, 2.2]], 0.13, 0, 0.25); br([[0, 2.2], [-0.9, 3.6], [-1.65, 5.6], [-1.75, 8]], 0.09, 0.25, 0.95); br([[0, 2.2], [0.35, 3.4], [0.45, 4.6]], 0.1, 0.25, 0.55); br([[0.45, 4.6], [-0.3, 5.7], [-0.6, 7], [-0.62, 8]], 0.08, 0.55, 0.95); br([[0.45, 4.6], [0.95, 5.5], [1.1, 6.3]], 0.085, 0.55, 0.78); br([[1.1, 6.3], [0.68, 7.1], [0.58, 8]], 0.07, 0.78, 0.95); br([[1.1, 6.3], [1.6, 7.1], [1.75, 8]], 0.07, 0.78, 0.95);
  const S = new T3.SphereGeometry(1, 24, 16), tips = [[-1.75, 8, "#ff8a3a"], [-0.62, 8, "#9a6a4a"], [0.58, 8, "#e8b48a"], [1.75, 8, "#ffd9b8"]].map(([x, y, c]) => { const m = new THREE.Mesh(S, new T3.MeshStandardMaterial({ color: c, emissive: new T3.Color(c), emissiveIntensity: 0.35 })); m.position.set(x, y, 0); g.add(m); return m; }), base = new THREE.Mesh(S, new T3.MeshStandardMaterial({ color: "#ff4f6a", emissive: new T3.Color("#ff2f55"), emissiveIntensity: 0.9 })); g.add(base);
  const k = keyed(o.grow || [], "v", 0); g.userData.tick = (t) => { const v = clamp(k(t)); for (const e of T) { const u = clamp((v - e.a) / (e.b - e.a)); e.ge.setDrawRange(0, Math.floor(u * 60) * 60); e.m.visible = u > 0; } for (const m of tips) m.scale.setScalar(0.001 + 0.27 * smooth(clamp((v - 0.93) / 0.07))); base.scale.setScalar(0.34 + 0.05 * Math.sin(t * 5)); }; return g;
};

// claytablet: a clay tablet, 1.5 high, with rows of cuneiform wedges, lit up row by row by o.read (0..1).
KIT.claytablet = (o) => {
  const g = new THREE.Group(), r = rng(12), c = document.createElement("canvas"); c.width = 512; c.height = 768; const x = c.getContext("2d"); x.fillStyle = "#b98a5a"; x.fillRect(0, 0, 512, 768);
  for (let k = 0; k < 2500; k++) { x.fillStyle = r() < 0.5 ? "rgba(90,55,25,0.10)" : "rgba(255,225,180,0.10)"; x.fillRect(r() * 512, r() * 768, 3 + r() * 6, 3 + r() * 6); }
  const we = (a, b, s, h) => { x.save(); x.translate(a, b); x.rotate(h ? -Math.PI / 2 : 0); x.fillStyle = "#4a2c14"; x.beginPath(); x.moveTo(-s * 0.35, 0); x.lineTo(s * 0.35, 0); x.lineTo(0, s * 0.5); x.fill(); x.fillRect(-s * 0.05, s * 0.3, s * 0.1, s * 0.9); x.fillStyle = "rgba(255,225,180,0.5)"; x.fillRect(s * 0.06, s * 0.35, s * 0.04, s * 0.8); x.restore(); };
  for (let q = 0; q < 10; q++) { const y = 56 + q * 68; x.strokeStyle = "rgba(74,44,20,0.6)"; x.lineWidth = 3; x.beginPath(); x.moveTo(24, y - 12); x.lineTo(488, y - 12); x.stroke(); let a = 44; while (a < 460) { const n = 1 + Math.floor(r() * 4); for (let k = 0; k < n; k++) we(a + k * 13, y + r() * 12, 26 + r() * 10, r() < 0.4); a += 26 + n * 15; } }
  const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace; const pl = mat("#a87848"), b = new THREE.Mesh(new T3.BoxGeometry(1, 1.5, 0.2), [pl, pl, pl, pl, new THREE.MeshLambertMaterial({ map: tx, noDetail: true }), pl]); b.position.y = 0.95; b.castShadow = true; g.add(b);
  const st = new THREE.Mesh(new T3.BoxGeometry(1.6, 0.2, 0.7), mat("#6d6257")); st.position.y = 0.1; g.add(st); const gr = new THREE.Mesh(new T3.CircleGeometry(300, 32), mat("#c9ab78")); gr.rotation.x = -Math.PI / 2; g.add(gr);
  const hm = new THREE.MeshBasicMaterial({ color: "#ffd34d", transparent: true, opacity: 0, toneMapped: false, depthWrite: false }), h = new THREE.Mesh(new T3.PlaneGeometry(0.94, 0.12), hm); h.position.z = 0.105; h.userData.noAO = true; g.add(h);
  const k = keyed(o.read || [], "v", 0); g.userData.tick = (t) => { const v = clamp(k(t)); hm.opacity = v > 0.01 && v < 0.99 ? 0.35 : 0; h.position.y = 1.62 - v * 1.32; b.rotation.y = 0; }; return g;
};

// ---------------- subduction: a cutaway block of a subduction zone, the way geology diagrams draw it: an ocean plate
// sliding under a continent, the sea on top, a coastal town and forest. Local units (block 120 wide, front face at
// z = +depth); o.scale scales it. o.strain [{at, s}] 0..1: the locked edge is dragged down and the coast bulges;
// o.slip: the time the fault lets go (edge springs up, coast drops, the sea is lifted and a wave runs both ways);
// o.wave_speed (units/s), o.ghost [{at, g}] (coastal trees die back to grey), o.arrows (plate-motion chevrons).
KIT.subduction = (o) => {
  const g = new THREE.Group();
  const X0 = -60, X1 = 60, XT = -14, XC = 14, DZ = num(o.depth, 16), BOT = -40, TH = 6;
  const oceanTop = (x) => (x < XT ? -8 : -8 - 0.2 * (x - XT) - 0.0045 * (x - XT) * (x - XT));
  const contTop = (x) => {
    if (x < XC - 3) return lerp(-8.2, -1.2, smooth(clamp((x - XT) / (XC - 3 - XT))));
    if (x < XC) return lerp(-1.2, 0.35, (x - (XC - 3)) / 3);
    return 0.35 + 2.0 * smooth(clamp((x - XC) / 16)) + 1.8 * smooth(clamp((x - XC - 16) / 26)) + 0.35 * Math.sin(x * 0.42) * clamp((x - XC - 6) / 10);
  };
  const Sx = (x) => { const u = x - XT; return -1.7 * Math.exp(-(((u - 5) / 7) ** 2)) + 1.1 * Math.exp(-(((u - 27) / 9) ** 2)); };
  const Rx = (x) => { const u = x - XT; return 2.4 * Math.exp(-(((u - 7) / 8) ** 2)) - 1.5 * Math.exp(-(((u - 28) / 8) ** 2)); };
  const strainK = (o.strain || [{ at: 0, s: 0 }]).map((k) => ({ at: num(k.at, 0), v: num(k.s, 0) })).sort((a, b) => a.at - b.at);
  const ghostK = (o.ghost || [{ at: 0, g: 0 }]).map((k) => ({ at: num(k.at, 0), v: num(k.g, 0) })).sort((a, b) => a.at - b.at);
  const keyAt = (K, t) => { let i = 0; while (i < K.length - 1 && t > K[i + 1].at) i++; const a = K[i], b = K[Math.min(i + 1, K.length - 1)]; return b === a ? a.v : lerp(a.v, b.v, smooth(clamp((t - a.at) / Math.max(1e-6, b.at - a.at)))); };
  const slip = num(o.slip, 1e9);
  // o.arrive: when the wave should reach the beach (sets the wave speed); otherwise o.wave_speed
  const c = o.arrive !== undefined ? (XC - (XT + 7)) / Math.max(0.5, num(o.arrive, slip + 3) - slip - 0.5) : num(o.wave_speed, 9);
  const SXQ = num(o.sx, 1);   // squash along x (portrait framing); instances are counter-scaled so houses stay square
  let sNow = 0, rNow = 0, tau = -1;
  const D = (x) => (x < XT - 2 ? 0 : (1 - rNow) * sNow * Sx(x) + rNow * Rx(x));
  const H0 = (x) => (x < XC ? 0.95 * Math.max(0, Rx(x)) : 0);
  const shoal = (x) => 1 + 2.4 * smooth(clamp((x - (XC - 16)) / 16));
  const sea = (x, t) => {
    const amb = 0.05 * Math.sin(x * 0.7 + t * 2.1) + 0.03 * Math.sin(x * 1.9 - t * 3.3);
    if (tau < 0) return amb;
    const tp = Math.max(0, tau - 0.5);
    if (tp === 0) return amb + rNow * H0(x);
    return amb + 0.5 * H0(x + c * tp) + 0.5 * H0(x - c * tp) * shoal(x);
  };
  const W = (y) => Math.pow(clamp((y + 25) / 25), 0.8);
  const range = (a, b, step) => { const r = []; for (let x = a; x < b; x += step) r.push(x); r.push(b); return r; };
  const shapeOf = (top, bot) => {
    const sh = new THREE.Shape(); sh.moveTo(top[0][0], top[0][1]);
    for (let k = 1; k < top.length; k++) sh.lineTo(top[k][0], top[k][1]);
    for (let k = bot.length - 1; k >= 0; k--) sh.lineTo(bot[k][0], bot[k][1]);
    return sh;
  };
  const extrude = (sh, z0, z1) => { const ge = new THREE.ExtrudeGeometry(sh, { depth: z1 - z0, bevelEnabled: false, steps: 1 }); ge.translate(0, 0, z0); return ge; };
  const deformables = [];
  const addMesh = (geo, mat, mode) => {
    const m = new THREE.Mesh(geo, mat); g.add(m);
    if (mode) deformables.push({ m, base: Float32Array.from(geo.attributes.position.array), mode });
    return m;
  };
  // mantle below the slab, the ocean plate (crust + lithosphere), the continent, its soil, the sea
  const xsDip = range(XT, X1, 1).filter((x) => oceanTop(x) - TH > BOT + 0.5);
  const xEnd = xsDip[xsDip.length - 1];
  const oTop = range(X0, xEnd, 1).map((x) => [x, oceanTop(x)]);
  const crustBot = oTop.map(([x, y]) => [x, y - 1.4]);
  const lithBot = oTop.map(([x, y]) => [x, y - TH]);
  addMesh(extrude(shapeOf([[X0, -8 - TH], ...lithBot.slice(1), [X1, BOT + 0.1]].map((p) => p), [[X0, BOT], [X1, BOT]]), -DZ, DZ),
    new THREE.MeshLambertMaterial({ color: o.mantle || "#5a3428" }), null);
  addMesh(extrude(shapeOf(oTop, crustBot), -DZ, DZ), new THREE.MeshLambertMaterial({ color: o.crust || "#4d5966" }), null);
  addMesh(extrude(shapeOf(crustBot, lithBot), -DZ, DZ), new THREE.MeshLambertMaterial({ color: o.lith || "#343c47" }), null);
  const cTop = range(XT, X1, 0.5).map((x) => [x, contTop(x)]);
  const cBot = range(XT, X1, 1).map((x) => [x, Math.max(BOT + 0.2, oceanTop(x) + 0.1)]);
  addMesh(extrude(shapeOf(cTop, cBot), -DZ, DZ + 0.06), new THREE.MeshLambertMaterial({ color: o.continent || "#a07c58" }), "solid");
  const soilTop = range(XC, X1, 0.5).map((x) => [x, contTop(x) + 0.02]);
  addMesh(extrude(shapeOf(soilTop, soilTop.map(([x, y]) => [x, y - 0.9])), -DZ, DZ + 0.09), new THREE.MeshLambertMaterial({ color: o.soil || "#5f8a3c" }), "solid");
  const wTop = range(X0, XC - 0.6, 0.4).map((x) => [x, 0]);
  const wBot = range(X0, XC - 0.6, 0.5).map((x) => [x, x < XT ? oceanTop(x) + 0.02 : contTop(x) + 0.02]);
  const waterMat = new T3.MeshStandardMaterial({ color: o.water || "#2a7cc4", transparent: true, opacity: num(o.water_op, 0.62), roughness: 0.12, metalness: 0, envMapIntensity: 0.8 });
  const water = addMesh(extrude(shapeOf(wTop, wBot), -DZ, DZ + 0.12), waterMat, "water");
  water.renderOrder = 2;
  // the run-up over the land after the wave arrives
  const fg = new THREE.PlaneGeometry(26, 2 * DZ, 80, 1); fg.rotateX(-Math.PI / 2); fg.translate(XC + 13, 0, 0.1);
  const flood = new T3.Mesh(fg, new T3.MeshStandardMaterial({ color: o.water || "#2a7cc4", transparent: true, opacity: 0.72, roughness: 0.15, metalness: 0 }));
  flood.renderOrder = 3; g.add(flood);
  const fBase = Float32Array.from(fg.attributes.position.array);
  // town and forest
  const rnd = rng(num(o.seed, 5));
  const houses = [], trees = [];
  const hg = new THREE.BoxGeometry(1.1, 0.9, 1.2), tgeo = new THREE.ConeGeometry(0.55, 2.2, 7);
  const hm = new THREE.InstancedMesh(hg, new THREE.MeshLambertMaterial({ color: "#ffffff" }), num(o.houses, 46));
  const tm = new THREE.InstancedMesh(tgeo, new THREE.MeshLambertMaterial({ color: "#ffffff" }), num(o.trees, 150));
  const houseCols = ["#e8e2d6", "#d9c3a5", "#c97b63", "#9fb7c9", "#f2efe8"];
  for (let k = 0; k < hm.count; k++) { houses.push({ x: XC + 1.5 + rnd() * 10.5, z: -DZ + 1.2 + rnd() * (2 * DZ - 2.4), r: rnd() * Math.PI, s: 0.8 + rnd() * 0.5 }); hm.setColorAt(k, new THREE.Color(houseCols[k % houseCols.length])); }
  for (let k = 0; k < tm.count; k++) trees.push({ x: XC + 11 + rnd() * (X1 - XC - 13), z: -DZ + 0.8 + rnd() * (2 * DZ - 1.6), s: 0.7 + rnd() * 0.6 });
  g.add(hm); g.add(tm);
  const M4 = new THREE.Matrix4(), Q = new THREE.Quaternion(), SV = new THREE.Vector3(), PV = new THREE.Vector3(), E1 = new THREE.Euler(), TC = new THREE.Color();
  const green = new THREE.Color(o.tree || "#2f6a33"), grey = new THREE.Color("#8d8a80");
  // plate-motion chevrons on the ocean plate
  const chev = [];
  if (o.arrows !== false) {
    const cg = new THREE.ConeGeometry(0.8, 1.6, 3); cg.rotateZ(-Math.PI / 2); cg.scale(1, 0.25, 1);
    const cm = new T3.MeshBasicMaterial({ color: o.arrow || "#ffd54a", toneMapped: false });
    for (let k = 0; k < 7; k++) { const m = new T3.Mesh(cg, cm); m.position.z = DZ * 0.55; g.add(m); chev.push(m); }
  }
  g.userData.tick = (t) => {
    sNow = keyAt(strainK, t);
    tau = t >= slip ? t - slip : -1;
    rNow = tau < 0 ? 0 : smooth(clamp(tau / 0.6));
    for (const d of deformables) {
      const pa = d.m.geometry.attributes.position, A = pa.array, B = d.base;
      for (let k = 0; k < pa.count; k++) {
        const x = B[k * 3], y = B[k * 3 + 1];
        if (d.mode === "water") A[k * 3 + 1] = Math.abs(y) < 1e-4 ? sea(x, t) : y + (x > XT ? D(x) : 0);
        else A[k * 3 + 1] = y + D(x) * W(y);
      }
      pa.needsUpdate = true;
      if (d.mode === "water") d.m.geometry.computeVertexNormals();
    }
    // run-up: a wedge of water advancing inland once the wave reaches the beach
    const ta = (XC - (XT + 7)) / c + 0.5, ph = tau - ta;
    const A = ph < 0 ? 0 : 2.4 * smooth(clamp(ph / 0.5)) * (1 - smooth(clamp((ph - 2.4) / 2.0)));
    const reach = 22 * smooth(clamp(ph / 1.6));
    const FA = fg.attributes.position.array;
    for (let k = 0; k < FA.length / 3; k++) {
      const x = fBase[k * 3], f = A * clamp(1 - (x - XC) / Math.max(0.1, reach));
      FA[k * 3 + 1] = contTop(x) + D(x) + (f > 0.03 ? f : -0.4);
    }
    fg.attributes.position.needsUpdate = true; fg.computeVertexNormals();
    flood.visible = A > 0.03;
    for (let k = 0; k < houses.length; k++) {
      const h = houses[k]; PV.set(h.x, contTop(h.x) + D(h.x) + 0.45 * h.s, h.z); Q.setFromEuler(E1.set(0, h.r, 0)); SV.set(h.s / SXQ, h.s, h.s);
      hm.setMatrixAt(k, M4.compose(PV, Q, SV));
    }
    hm.instanceMatrix.needsUpdate = true;
    const gh = keyAt(ghostK, t);
    for (let k = 0; k < trees.length; k++) {
      const tr = trees[k]; PV.set(tr.x, contTop(tr.x) + D(tr.x) + 1.1 * tr.s, tr.z); Q.identity(); SV.set(tr.s / SXQ, tr.s, tr.s);
      tm.setMatrixAt(k, M4.compose(PV, Q, SV));
      tm.setColorAt(k, TC.copy(green).lerp(grey, gh * clamp(1 - (tr.x - XC - 11) / 12)));
    }
    tm.instanceMatrix.needsUpdate = true; if (tm.instanceColor) tm.instanceColor.needsUpdate = true;
    for (let k = 0; k < chev.length; k++) {
      const L = (XT + 16) - (X0 + 4), u = ((t * 2.2 + (k * L) / chev.length) % L), x = X0 + 4 + u;
      const y = oceanTop(x) + 0.32, dy = oceanTop(x + 0.5) - oceanTop(x - 0.5);
      chev[k].position.set(x, y, DZ * 0.55); chev[k].rotation.z = Math.atan2(dy, 1); chev[k].scale.set(1 / SXQ, 1, 1);
    }
  };
  g.scale.set(SXQ, 1, 1);
  return g;
};
FLIGHT_KIT.add("subduction");

// ---------------- tag: a small pill label pinned to a point in the world (or to a moving object), drawn on top at a
// constant screen size. o.text, o.pos | o.follow (object id) + o.offset, o.show [{from, to}], o.size (share of frame
// height), o.bg, o.color, o.dot (draw a small anchor dot), o.lift (how far above the anchor, in label heights)
const TAGV = new T3.Vector3();
KIT.tag = (o) => {
  const c = document.createElement("canvas"), x = c.getContext("2d"), fs = 72, text = String(o.text || "");
  x.font = `600 ${fs}px Poppins, sans-serif`;
  const tw = x.measureText(text).width, padX = fs * 0.55, h = Math.ceil(fs * 1.55), dotH = o.dot ? Math.ceil(fs * 1.25) : 0;
  c.width = Math.ceil(tw + padX * 2); c.height = h + dotH;
  x.font = `600 ${fs}px Poppins, sans-serif`;
  const r = h * 0.28;
  x.fillStyle = o.bg || "rgba(18,22,30,0.88)";
  x.beginPath(); x.roundRect(0, 0, c.width, h, r); x.fill();
  if (o.accent) { x.fillStyle = o.accent; x.beginPath(); x.roundRect(0, 0, fs * 0.16, h, [r, 0, 0, r]); x.fill(); }
  x.fillStyle = o.color || "#ffffff"; x.textBaseline = "middle"; x.textAlign = "center";
  x.fillText(text, c.width / 2 + (o.accent ? fs * 0.06 : 0), h * 0.53);
  if (o.dot) {
    x.strokeStyle = o.bg || "rgba(18,22,30,0.88)"; x.lineWidth = fs * 0.08;
    x.beginPath(); x.moveTo(c.width / 2, h); x.lineTo(c.width / 2, h + dotH - fs * 0.22); x.stroke();
    x.fillStyle = o.dot === true ? "#ffd54a" : o.dot; x.beginPath(); x.arc(c.width / 2, h + dotH - fs * 0.2, fs * 0.17, 0, Math.PI * 2); x.fill();
  }
  const tex = new T3.CanvasTexture(c); tex.colorSpace = T3.SRGBColorSpace; tex.anisotropy = 4;
  const sp = new T3.Sprite(new T3.SpriteMaterial({ map: tex, sizeAttenuation: false, depthTest: false, depthWrite: false, transparent: true, toneMapped: false, fog: false }));
  sp.renderOrder = 999;
  sp.layers.set(OVERLAY);
  sp.center.set(0.5, o.dot ? 0 : -num(o.lift, 0.15));
  const g = new T3.Group(); g.add(sp); g.userData.abs = true;
  const wins = (o.show || [{ from: o.from === undefined ? -1e9 : o.from, to: o.to === undefined ? 1e9 : o.to }]).map((w) => ({ from: num(w.from, -1e9), to: num(w.to, 1e9) }));
  const off = vec(o.offset), aspect = c.width / c.height;
  POST.push((t) => {
    let k = 0;
    for (const w of wins) {
      if (t < w.from || t > w.to + 0.2) continue;
      const a = clamp((t - w.from) / 0.28), b = clamp((w.to - t) / 0.18 + 0.0001);
      k = Math.max(k, Math.min(easeOutBack(a), t > w.to ? 0 : 1) * (t > w.to - 0.18 ? b : 1));
    }
    sp.visible = k > 0.01;
    if (!sp.visible) return;
    if (o.follow !== undefined && FOLLOW.has(String(o.follow))) { FOLLOW.get(String(o.follow)).getWorldPosition(TAGV); sp.position.set(TAGV.x + off[0], TAGV.y + off[1], TAGV.z + off[2]); }
    else { const p = vec(o.pos); sp.position.set(p[0] + off[0], p[1] + off[1], p[2] + off[2]); }
    const hh = num(o.size, 0.026) * (c.height / h) * 2 * Math.tan((CAM.cam.fov * Math.PI) / 360);
    sp.scale.set(hh * aspect * k, hh * k, 1);
    sp.material.opacity = clamp(k * 1.2);
  });
  return g;
};
FLIGHT_KIT.add("tag");

export const VF = { setup, frame, renderOnly, bench, benchSplit, kit: Object.keys(KIT), styles: Object.keys(STYLES), info: () => ({ calls: R ? R.info.render.calls : 0, triangles: R ? R.info.render.triangles : 0 }) };
