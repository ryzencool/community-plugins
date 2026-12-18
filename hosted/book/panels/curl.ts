// The page turn, drawn on the GPU by a `ShaderTransition` over the open book:
// `sample_from` is the spread before, `sample_to` the one after.
//
// The sheet turns about the spine as paper does: a bent surface, not a
// card. Its angle grows less toward its free edge than at the spine
// (`bend`: the edge lags, the sheet arcs) and faster at the top than at
// the bottom (`twist`: the upper corner leads). It is seen in perspective
// (a camera `cam` points in front), so its near edge grows and rises off
// the book. For each point of the screen the shader walks the sheet from
// spine to edge, finds where the projected sheet crosses the point, and
// keeps the nearest crossing: the front (the old right page) while it
// faces the viewer, else the back (the new left page). It is lit by how
// it faces, with a sheen where it bends, and casts a soft shadow on the
// pages beneath.
//
// two = 1: the right page turns onto the left. One page: the page turns
// away to the left, its back plain paper. dir = -1 turns back: the same
// in a mirror (two pages), or played backwards (one page).
export const CURL = /* wgsl */ `
struct Uniforms { dir: f32, two: f32 }

const PI: f32 = 3.14159265;
const STEPS: i32 = 72;

var<private> mirror: bool;
var<private> swap: bool;
var<private> spine: f32;
var<private> pw: f32;
var<private> ph: f32;
var<private> th: f32;
var<private> bend: f32;
var<private> twist: f32;
var<private> cam: f32;

fn before(p: vec2f) -> vec4f {
  var q = p / nsh.size;
  if (mirror) { q.x = 1.0 - q.x; }
  if (swap) { return sample_to(q); }
  return sample_from(q);
}
fn after(p: vec2f) -> vec4f {
  var q = p / nsh.size;
  if (mirror) { q.x = 1.0 - q.x; }
  if (swap) { return sample_from(q); }
  return sample_to(q);
}

fn lit(c: vec4f, k: f32) -> vec4f {
  return vec4f(clamp(c.rgb * k, vec3f(0.0), vec3f(1.0)), c.a);
}

// The sheet at (u, v) (u 0 at the spine, 1 at its edge; v 0 at its top):
// x out from the spine and z toward the viewer, in points, and its angle.
fn sheet(u: f32, v: f32) -> vec3f {
  let t0 = clamp(th + twist * (0.5 - v), 0.0, PI);
  let a = clamp(t0 + bend * u, 0.0, PI);
  let b = (a - t0) / max(u, 1e-4);
  var x: f32;
  var z: f32;
  if (abs(b) < 1e-3) {
    x = u * cos(t0);
    z = u * sin(t0);
  } else {
    x = (sin(t0 + b * u) - sin(t0)) / b;
    z = (cos(t0) - cos(t0 + b * u)) / b;
  }
  return vec3f(x * pw, z * pw, a);
}

fn scale(z: f32) -> f32 { return cam / max(cam - z, cam * 0.2); }

fn shade(uv: vec2f) -> vec4f {
  let size = nsh.size;
  let two = uniforms.two > 0.5;
  mirror = two && uniforms.dir < 0.0;
  swap = !two && uniforms.dir < 0.0;
  var t = clamp(nsh.progress, 0.0, 1.0);
  if (swap) { t = 1.0 - t; }
  // Lifts gently, sweeps, settles.
  let e = 0.5 - 0.5 * cos(PI * t);

  var p = uv * size;
  if (mirror) { p.x = size.x - p.x; }
  spine = select(0.0, size.x * 0.5, two);
  pw = size.x - spine;
  ph = size.y;
  // One page turns at the book's own edge: a farther eye keeps it in frame.
  cam = ph * select(7.0, 3.2, two);
  th = PI * e;
  let air = sin(PI * e);
  bend = -1.05 * air;
  twist = 0.38 * air;

  // Walk the sheet; keep the nearest crossing of this point.
  var found = false;
  var bu = 0.0;
  var bv = 0.0;
  var bz = -1e9;
  var ba = 0.0;
  var pu = 0.0;
  var pv = p.y / ph;
  var pd = 0.0;
  var pz = 0.0;
  var v = pv;
  for (var i = 0; i <= STEPS; i++) {
    let u = f32(i) / f32(STEPS);
    // The row of the sheet this point's height falls on, there.
    var g = sheet(u, v);
    v = 0.5 + (p.y - ph * 0.5) / (ph * scale(g.y));
    g = sheet(u, v);
    let d = spine + g.x * scale(g.y) - p.x;
    if (i > 0 && pd * d <= 0.0 && pd != d) {
      let f = pd / (pd - d);
      let cu = mix(pu, u, f);
      let cv = mix(pv, v, f);
      let cz = mix(pz, g.y, f);
      if (cv >= 0.0 && cv <= 1.0 && cz > bz) {
        found = true;
        bu = cu;
        bv = cv;
        bz = cz;
        ba = sheet(cu, cv).z;
      }
    }
    pu = u;
    pv = v;
    pd = d;
    pz = g.y;
  }

  // One page: once past its edge it has left the book.
  if (!two && p.x < spine) { found = false; }
  if (found) {
    let facing = cos(ba);
    // A sheen where the paper turns toward the light, up and to the left.
    let sheen = 0.10 * pow(max(0.0, cos(ba - 0.85)), 24.0);
    if (facing >= 0.0) {
      let c = before(vec2f(spine + bu * pw, bv * ph));
      return lit(c, 0.70 + 0.30 * facing + sheen);
    }
    var c: vec4f;
    if (two) {
      c = after(vec2f(spine - bu * pw, bv * ph));
    } else {
      let paper = before(vec2f(size.x - 16.0, 16.0));
      let ink = before(vec2f(size.x - bu * pw, bv * ph));
      c = vec4f(mix(paper.rgb, ink.rgb, 0.08), 1.0);
    }
    return lit(c, 0.74 + 0.26 * (-facing) + sheen * 0.6);
  }

  // Beneath: the old left page and the new right one, in the sheet's
  // shadow, which falls toward the side the sheet is over.
  var base: vec4f;
  if (p.x < spine) { base = before(p); } else { base = after(p); }
  let rv = clamp(p.y / ph, 0.0, 1.0);
  let edge = sheet(1.0, rv);
  let ex = spine + edge.x * scale(edge.y);
  // Past the sheet's edge, on its side, a tight shadow that softens as the
  // sheet lifts; on the other side, the dimness of a sheet standing over it.
  let reach = abs(ex - spine);
  let off = abs(p.x - spine);
  let same = (p.x >= spine) == (ex >= spine);
  let lifted = max(edge.y, 0.0) / pw;
  var shadow: f32;
  if (same) {
    shadow = 0.34 * air * exp(-max(off - reach, 0.0) / (pw * (0.03 + 0.12 * lifted)));
  } else {
    shadow = 0.20 * air * exp(-off / (pw * 0.22));
  }
  return lit(base, 1.0 - shadow);
}
`;

/** How far past the book the turning sheet may reach, in points: its near
 * corner rises above the pages. */
export const OVERFLOW = 80;

/** The bookmark ribbon hanging out from under the book: a band of silk that
 * curls to the left as it falls, cut on the slant, a fold of light along it
 * and dark where it leaves the pages. Drawn in its own box, under the book. */
export const RIBBON = /* wgsl */ `
struct Uniforms { r: f32, g: f32, b: f32 }
fn shade(uv: vec2f) -> vec4f {
  let s = nsh.size;
  let p = uv * s;
  let t = clamp(p.y / s.y, 0.0, 1.0);
  // Its middle: from right of the binding, curling left as it falls.
  let cx = s.x * 0.66 - s.x * 0.42 * t * t;
  let half = 6.5 - 1.5 * t;
  let dx = p.x - cx;
  // The cut: its tip lowest on the left.
  let end = s.y - 1.5 - (dx + half) * 1.15;
  let a = clamp(half - abs(dx) + 0.5, 0.0, 1.0) * clamp(end - p.y + 0.5, 0.0, 1.0);
  if (a <= 0.0) { return vec4f(0.0); }
  // Lit from the left, a soft crease of light, dark under the book.
  let across = dx / half;
  var k = 1.0 - 0.16 * across + 0.10 * exp(-pow((across + 0.35) * 3.0, 2.0));
  k = k * mix(0.55, 1.0, smoothstep(0.0, 14.0, p.y));
  let c = vec3f(uniforms.r, uniforms.g, uniforms.b) * k;
  return vec4f(clamp(c, vec3f(0.0), vec3f(1.0)), a);
}
`;
