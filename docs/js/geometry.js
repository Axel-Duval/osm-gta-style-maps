// Pure geometry helpers: projection, ring assembly and sea polygons from coastlines.
// Points are [x, y] in metres, y pointing north.

const M_PER_DEG_LAT = 111132;
const M_PER_DEG_LON = 111320;

export function makeProjection(lat0, lon0) {
  const kx = M_PER_DEG_LON * Math.cos((lat0 * Math.PI) / 180);
  return {
    project: (lat, lon) => [(lon - lon0) * kx, (lat - lat0) * M_PER_DEG_LAT],
    /** Overpass bbox [south, west, north, east] of the square of half-width `r` metres. */
    bbox: (r) => [lat0 - r / M_PER_DEG_LAT, lon0 - r / kx, lat0 + r / M_PER_DEG_LAT, lon0 + r / kx],
  };
}

const key = (p) => `${p[0]},${p[1]}`;
const sameKey = (a, b) => key(a) === key(b);
const isClosed = (pts) => pts.length >= 4 && sameKey(pts[0], pts[pts.length - 1]);

export function ringArea(pts) {
  let sum = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    sum += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
  }
  return Math.abs(sum / 2);
}

export function shapeArea(shape) {
  let a = 0;
  for (const r of shape.outer) a += ringArea(r);
  for (const r of shape.inner) a -= ringArea(r);
  return Math.max(a, 0);
}

/** Join unordered, possibly reversed way fragments into closed rings. Unclosable pieces are dropped. */
export function assembleRings(ways) {
  const rings = [];
  const open = [];
  for (const w of ways) {
    if (w.length < 2) continue;
    if (isClosed(w)) rings.push(w);
    else open.push(w.slice());
  }
  while (open.length) {
    let chain = open.pop();
    let extended = true;
    while (extended && !isClosed(chain)) {
      extended = false;
      const head = key(chain[0]);
      const tail = key(chain[chain.length - 1]);
      for (let i = 0; i < open.length; i++) {
        const w = open[i];
        const first = key(w[0]);
        const last = key(w[w.length - 1]);
        if (first === tail) chain = chain.concat(w.slice(1));
        else if (last === tail) chain = chain.concat(w.slice(0, -1).reverse());
        else if (last === head) chain = w.concat(chain.slice(1));
        else if (first === head) chain = w.slice().reverse().concat(chain.slice(1));
        else continue;
        open.splice(i, 1);
        extended = true;
        break;
      }
    }
    if (isClosed(chain)) rings.push(chain);
  }
  return rings;
}

/** Join directed fragments head to tail, never reversing them. */
function mergeDirected(ways) {
  const byStart = new Map();
  ways.forEach((w, i) => {
    const k = key(w[0]);
    if (!byStart.has(k)) byStart.set(k, []);
    byStart.get(k).push(i);
  });
  const ends = new Set(ways.map((w) => key(w[w.length - 1])));
  const used = new Array(ways.length).fill(false);
  const chains = [];

  const walk = (i) => {
    const chain = ways[i].slice();
    used[i] = true;
    for (;;) {
      const next = (byStart.get(key(chain[chain.length - 1])) || []).find((j) => !used[j]);
      if (next === undefined) break;
      used[next] = true;
      const w = ways[next];
      for (let k = 1; k < w.length; k++) chain.push(w[k]);
    }
    return chain;
  };

  ways.forEach((w, i) => {
    if (!used[i] && !ends.has(key(w[0]))) chains.push(walk(i));
  });
  ways.forEach((_, i) => {
    if (!used[i]) chains.push(walk(i));
  });
  return chains;
}

/** Liang-Barsky clip of segment p->q to [-r, r]². Returns [t0, t1] or null. */
function clipSegment(p, q, r) {
  let t0 = 0;
  let t1 = 1;
  const dx = q[0] - p[0];
  const dy = q[1] - p[1];
  const tests = [
    [-dx, p[0] + r],
    [dx, r - p[0]],
    [-dy, p[1] + r],
    [dy, r - p[1]],
  ];
  for (const [pk, qk] of tests) {
    if (pk === 0) {
      if (qk < 0) return null;
    } else {
      const t = qk / pk;
      if (pk < 0) {
        if (t > t1) return null;
        if (t > t0) t0 = t;
      } else {
        if (t < t0) return null;
        if (t < t1) t1 = t;
      }
    }
  }
  return t1 - t0 > 1e-12 ? [t0, t1] : null;
}

/** Cut a polyline into the pieces inside [-r, r]², flagging whether each end sits on the frame. */
function clipChain(chain, r) {
  const pieces = [];
  let cur = null;
  for (let i = 0; i < chain.length - 1; i++) {
    const p = chain[i];
    const q = chain[i + 1];
    const clip = clipSegment(p, q, r);
    if (!clip) {
      if (cur) {
        pieces.push(cur);
        cur = null;
      }
      continue;
    }
    const [t0, t1] = clip;
    const at = (t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    if (cur && t0 > 0) {
      pieces.push(cur);
      cur = null;
    }
    if (!cur) cur = { pts: [at(t0)], startOnEdge: t0 > 0, endOnEdge: false };
    cur.pts.push(at(t1));
    if (t1 < 1) {
      cur.endOnEdge = true;
      pieces.push(cur);
      cur = null;
    }
  }
  if (cur) pieces.push(cur);
  return pieces;
}

/** Clockwise position of a frame-boundary point, starting at the bottom-left corner going up. */
function perimeterT(p, r) {
  const [x, y] = p;
  const d = [Math.abs(x + r), Math.abs(y - r), Math.abs(x - r), Math.abs(y + r)]; // left, top, right, bottom
  const side = d.indexOf(Math.min(...d));
  if (side === 0) return y + r;
  if (side === 1) return 2 * r + (x + r);
  if (side === 2) return 4 * r + (r - y);
  return 6 * r + (r - x);
}

/**
 * OSM has no sea polygons, only coastlines with land on the left.
 * Returns polygons (rings of [x, y]) covering the sea side of every coastline that crosses the frame.
 */
export function seaFromCoastlines(ways, r) {
  const valid = ways.filter((w) => w.length >= 2);
  if (!valid.length) return [];

  const pieces = [];
  for (const chain of mergeDirected(valid)) {
    for (const piece of clipChain(chain, r)) {
      if (piece.startOnEdge && piece.endOnEdge) {
        piece.s = perimeterT(piece.pts[0], r);
        piece.e = perimeterT(piece.pts[piece.pts.length - 1], r);
        pieces.push(piece);
      }
    }
  }

  const P = 8 * r;
  const mod = (v) => ((v % P) + P) % P;
  const corners = [[-r, -r], [-r, r], [r, r], [r, -r]]; // at t = 0, 2r, 4r, 6r
  const used = new Set();
  const sea = [];

  for (const first of pieces) {
    if (used.has(first)) continue;
    const ring = [];
    const loopPieces = [];
    let cur = first;
    let closed = false;
    for (;;) {
      loopPieces.push(cur);
      for (const p of cur.pts) ring.push(p);
      let next = null;
      let best = Infinity;
      for (const cand of pieces) {
        if (used.has(cand) || (cand !== first && loopPieces.includes(cand))) continue;
        const d = mod(cand.s - cur.e);
        if (d < best) {
          best = d;
          next = cand;
        }
      }
      if (!next) break;
      corners
        .map((c, k) => ({ c, d: mod(2 * r * k - cur.e) }))
        .filter(({ d }) => d > 1e-9 && d < best - 1e-9)
        .sort((a, b) => a.d - b.d)
        .forEach(({ c }) => ring.push(c));
      if (next === first) {
        closed = true;
        break;
      }
      cur = next;
    }
    loopPieces.forEach((p) => used.add(p));
    if (closed) {
      ring.push(ring[0]);
      sea.push(ring);
    }
  }
  return sea;
}
