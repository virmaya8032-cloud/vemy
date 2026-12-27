// Colour filters that work on every phone.
// Chrome, Edge, Firefox and Android draw CSS filters straight onto a canvas (ctx.filter). Safari on iPhone and
// iPad does not, so there the same filter is turned into colour matrices (the W3C formulas behind
// brightness/contrast/saturate/hue-rotate/sepia/grayscale) and run on the graphics chip with WebGL; if WebGL
// is not available either, the matrices are applied to the pixels directly. The result looks the same everywhere.

export const nativeFilter = typeof CanvasRenderingContext2D !== 'undefined' && 'filter' in CanvasRenderingContext2D.prototype;

const ID = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]; // 3 rows of [r, g, b, offset]
const diag = (r, g, b, o = 0) => [r, 0, 0, o, 0, g, 0, o, 0, 0, b, o];
const m3 = (a) => [a[0], a[1], a[2], 0, a[3], a[4], a[5], 0, a[6], a[7], a[8], 0];

function saturate(s) {
  return m3([0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s,
    0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s]);
}
function hueRotate(deg) {
  const r = (deg * Math.PI) / 180; const c = Math.cos(r); const s = Math.sin(r);
  return m3([0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.140, 0.072 - c * 0.072 - s * 0.283,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072]);
}
function sepia(a) {
  const k = 1 - Math.min(1, a);
  return m3([0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k,
    0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k,
    0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k]);
}
function grayscale(a) {
  const k = 1 - Math.min(1, a);
  return m3([0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k,
    0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k,
    0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k]);
}

const cache = new Map();
/** Parse a CSS filter string into { steps: [matrix...], blur: px }. Unknown functions are ignored. */
export function parseFilter(css) {
  const key = String(css || '');
  if (cache.has(key)) return cache.get(key);
  const steps = [];
  let blur = 0;
  for (const [, fn, raw] of key.matchAll(/([a-z-]+)\(\s*([-\d.]+)\s*(deg|px|%)?\s*\)/g)) {
    const v = Number(raw);
    if (!Number.isFinite(v)) continue;
    if (fn === 'brightness') steps.push(diag(v, v, v));
    else if (fn === 'contrast') steps.push(diag(v, v, v, 0.5 - 0.5 * v));
    else if (fn === 'saturate') steps.push(saturate(v));
    else if (fn === 'hue-rotate') steps.push(hueRotate(v));
    else if (fn === 'sepia') steps.push(sepia(v));
    else if (fn === 'grayscale') steps.push(grayscale(v));
    else if (fn === 'invert') steps.push(diag(1 - 2 * v, 1 - 2 * v, 1 - 2 * v, v));
    else if (fn === 'blur') blur += v;
  }
  const out = { steps: steps.slice(0, MAX_STEPS), blur };
  if (cache.size > 200) cache.clear();
  cache.set(key, out);
  return out;
}

const MAX_STEPS = 12;
const VS = `attribute vec2 p; varying vec2 uv; uniform vec4 uSrc;
void main(){ uv = uSrc.xy + (p * .5 + .5) * uSrc.zw; gl_Position = vec4(p, 0., 1.); }`;
const FS = `precision mediump float; varying vec2 uv; uniform sampler2D tex; uniform vec4 uM[${MAX_STEPS * 3}];
uniform int uN; uniform vec2 uBlur; uniform float uK;
void main(){
  vec4 c = texture2D(tex, uv);
  if (uBlur.x > 0.) {
    vec4 s = c * .25;
    s += texture2D(tex, uv + vec2(uBlur.x, 0.)) * .125; s += texture2D(tex, uv - vec2(uBlur.x, 0.)) * .125;
    s += texture2D(tex, uv + vec2(0., uBlur.y)) * .125; s += texture2D(tex, uv - vec2(0., uBlur.y)) * .125;
    s += texture2D(tex, uv + uBlur) * .0625; s += texture2D(tex, uv - uBlur) * .0625;
    s += texture2D(tex, uv + vec2(uBlur.x, -uBlur.y)) * .0625; s += texture2D(tex, uv + vec2(-uBlur.x, uBlur.y)) * .0625;
    c = s;
  }
  vec3 o = c.rgb;
  vec3 x = o;
  for (int i = 0; i < ${MAX_STEPS}; i++) {
    if (i >= uN) break;
    vec4 r = uM[i * 3]; vec4 g = uM[i * 3 + 1]; vec4 b = uM[i * 3 + 2];
    x = clamp(vec3(dot(r.xyz, x) + r.w, dot(g.xyz, x) + g.w, dot(b.xyz, x) + b.w), 0., 1.);
  }
  gl_FragColor = vec4(mix(o, x, uK), 1.);
}`;

let gl = null; // { canvas, gl, prog, tex, loc }
let glFailed = false;
function getGL() {
  if (gl || glFailed) return gl;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 2; canvas.height = 2;
    const g = canvas.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false })
      || canvas.getContext('experimental-webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true });
    if (!g) throw new Error('no webgl');
    const sh = (type, src) => { const s = g.createShader(type); g.shaderSource(s, src); g.compileShader(s); if (!g.getShaderParameter(s, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(s)); return s; };
    const prog = g.createProgram();
    g.attachShader(prog, sh(g.VERTEX_SHADER, VS)); g.attachShader(prog, sh(g.FRAGMENT_SHADER, FS));
    g.linkProgram(prog);
    if (!g.getProgramParameter(prog, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(prog));
    g.useProgram(prog);
    const buf = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, buf);
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), g.STATIC_DRAW);
    const p = g.getAttribLocation(prog, 'p');
    g.enableVertexAttribArray(p); g.vertexAttribPointer(p, 2, g.FLOAT, false, 0, 0);
    const tex = g.createTexture();
    g.bindTexture(g.TEXTURE_2D, tex);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE);
    g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MIN_FILTER, g.LINEAR); g.texParameteri(g.TEXTURE_2D, g.TEXTURE_MAG_FILTER, g.LINEAR);
    g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, true);
    const loc = Object.fromEntries(['uSrc', 'uM', 'uN', 'uBlur', 'uK', 'tex'].map((n) => [n, g.getUniformLocation(prog, n)]));
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); gl = null; });
    gl = { canvas, gl: g, prog, tex, loc };
  } catch { glFailed = true; gl = null; }
  return gl;
}

function viaGL(ctx, x, y, w, h, f, k) {
  const G = getGL();
  if (!G) return false;
  const g = G.gl;
  const src = ctx.canvas;
  const CW = src.width; const CH = src.height;
  if (G.canvas.width < w || G.canvas.height < h) { G.canvas.width = Math.max(G.canvas.width, w); G.canvas.height = Math.max(G.canvas.height, h); }
  g.viewport(0, 0, w, h);
  g.bindTexture(g.TEXTURE_2D, G.tex);
  g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, src);
  // texture is flipped: canvas row y is texture v = 1 - y / CH
  g.uniform4f(G.loc.uSrc, x / CW, 1 - (y + h) / CH, w / CW, h / CH);
  const flat = new Float32Array(MAX_STEPS * 12);
  f.steps.forEach((m, i) => flat.set(m, i * 12));
  g.uniform4fv(G.loc.uM, flat);
  g.uniform1i(G.loc.uN, f.steps.length);
  g.uniform2f(G.loc.uBlur, f.blur / CW, f.blur / CH);
  g.uniform1f(G.loc.uK, k);
  g.uniform1i(G.loc.tex, 0);
  g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
  // the drawn picture sits at the bottom-left of the GL canvas
  ctx.drawImage(G.canvas, 0, G.canvas.height - h, w, h, x, y, w, h);
  return true;
}

function viaPixels(ctx, x, y, w, h, f, k) {
  let img;
  try { img = ctx.getImageData(x, y, w, h); } catch { return; }
  const d = img.data;
  const S = f.steps;
  for (let i = 0; i < d.length; i += 4) {
    const r0 = d[i] / 255; const g0 = d[i + 1] / 255; const b0 = d[i + 2] / 255;
    let r = r0; let g = g0; let b = b0;
    for (const m of S) {
      const nr = m[0] * r + m[1] * g + m[2] * b + m[3];
      const ng = m[4] * r + m[5] * g + m[6] * b + m[7];
      const nb = m[8] * r + m[9] * g + m[10] * b + m[11];
      r = nr < 0 ? 0 : nr > 1 ? 1 : nr; g = ng < 0 ? 0 : ng > 1 ? 1 : ng; b = nb < 0 ? 0 : nb > 1 ? 1 : nb;
    }
    d[i] = (r0 + (r - r0) * k) * 255; d[i + 1] = (g0 + (g - g0) * k) * 255; d[i + 2] = (b0 + (b - b0) * k) * 255;
  }
  ctx.putImageData(img, x, y);
}

/**
 * Apply a CSS filter string to the part (x, y, w, h) of what is already drawn on ctx, at strength k (0..1).
 * Returns which way it was done ('native', 'webgl', 'pixels' or 'none').
 */
export function applyFilter(ctx, x, y, w, h, css, k = 1) {
  x = Math.round(x); y = Math.round(y); w = Math.round(w); h = Math.round(h);
  if (!css || css === 'none' || k <= 0 || w < 1 || h < 1) return 'none';
  if (nativeFilter && !globalThis.__vemyNoNativeFilter) {
    ctx.save();
    ctx.filter = css;
    ctx.globalAlpha = Math.min(1, k);
    ctx.drawImage(ctx.canvas, x, y, w, h, x, y, w, h);
    ctx.restore();
    return 'native';
  }
  const f = parseFilter(css);
  if (!f.steps.length && !f.blur) return 'none';
  if (viaGL(ctx, x, y, w, h, f, Math.min(1, k))) return 'webgl';
  viaPixels(ctx, x, y, w, h, f, Math.min(1, k));
  return 'pixels';
}

/** For tests: which way filters are drawn in this browser. */
export function filterMode() {
  if (nativeFilter && !globalThis.__vemyNoNativeFilter) return 'native';
  return getGL() ? 'webgl' : 'pixels';
}

/** Give the graphics memory back (after the editor closes): important on phones. */
export function releaseGL() {
  if (!gl) return;
  try { gl.gl.getExtension('WEBGL_lose_context')?.loseContext(); } catch { /* already gone */ }
  gl.canvas.width = 1; gl.canvas.height = 1;
  gl = null;
}
