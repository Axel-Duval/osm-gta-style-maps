// Vector-tile source: downloads OpenFreeMap tiles (OpenMapTiles schema) and converts them to the
// same projected shapes the Overpass source produces, one clipped chunk per tile.
import { makeProjection, ringArea } from "./geometry.js";

export const TILEJSON_URL = "https://tiles.openfreemap.org/planet";
export const TILE_ATTRIBUTION = "© OpenStreetMap contributors · OpenFreeMap · © OpenMapTiles";

const CONCURRENCY = 6;
const MAX_TILES = 40;
const utf8 = new TextDecoder();

// ---------------------------------------------------------------- Mapbox Vector Tile decoder

class Reader {
  constructor(buf, pos = 0, end = buf.length) {
    this.buf = buf;
    this.pos = pos;
    this.end = end;
  }

  varint() {
    let result = 0;
    let mult = 1;
    let b;
    do {
      b = this.buf[this.pos++];
      result += (b & 0x7f) * mult;
      mult *= 128;
    } while (b & 0x80);
    return result;
  }

  bytes() {
    const len = this.varint();
    const out = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }

  skip(wireType) {
    if (wireType === 0) this.varint();
    else if (wireType === 1) this.pos += 8;
    else if (wireType === 2) this.pos += this.varint();
    else if (wireType === 5) this.pos += 4;
    else throw new Error(`Unsupported protobuf wire type ${wireType}`);
  }

  packed() {
    const sub = new Reader(this.bytes());
    const out = [];
    while (sub.pos < sub.end) out.push(sub.varint());
    return out;
  }
}

const zigzag = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);

function readValue(bytes) {
  const r = new Reader(bytes);
  while (r.pos < r.end) {
    const tag = r.varint();
    const field = tag >>> 3;
    const wt = tag & 7;
    if (field === 1) return utf8.decode(r.bytes());
    if (field === 2) {
      const v = new DataView(r.buf.buffer, r.buf.byteOffset + r.pos, 4).getFloat32(0, true);
      r.pos += 4;
      return v;
    }
    if (field === 3) {
      const v = new DataView(r.buf.buffer, r.buf.byteOffset + r.pos, 8).getFloat64(0, true);
      r.pos += 8;
      return v;
    }
    if (field === 4 || field === 5) return r.varint();
    if (field === 6) return zigzag(r.varint());
    if (field === 7) return r.varint() !== 0;
    r.skip(wt);
  }
  return null;
}

/** Decode MoveTo/LineTo/ClosePath commands into a list of point lists in tile units. */
function readGeometry(commands) {
  const parts = [];
  let cur = null;
  let x = 0;
  let y = 0;
  for (let i = 0; i < commands.length; ) {
    const cmd = commands[i] & 7;
    const count = commands[i] >>> 3;
    i++;
    if (cmd === 7) continue; // ClosePath: rings are closed when drawn
    for (let k = 0; k < count; k++) {
      x += zigzag(commands[i++]);
      y += zigzag(commands[i++]);
      if (cmd === 1) {
        cur = [];
        parts.push(cur);
      }
      cur.push([x, y]);
    }
  }
  return parts;
}

function readFeature(bytes, keys, values) {
  const r = new Reader(bytes);
  let type = 0;
  let tags = [];
  let geometry = [];
  while (r.pos < r.end) {
    const tag = r.varint();
    const field = tag >>> 3;
    const wt = tag & 7;
    if (field === 2 && wt === 2) tags = r.packed();
    else if (field === 3) type = r.varint();
    else if (field === 4 && wt === 2) geometry = r.packed();
    else r.skip(wt);
  }
  const props = {};
  for (let i = 0; i + 1 < tags.length; i += 2) props[keys[tags[i]]] = values[tags[i + 1]];
  return { type, props, parts: readGeometry(geometry) };
}

function readLayer(bytes) {
  const r = new Reader(bytes);
  let name = "";
  let extent = 4096;
  const keys = [];
  const values = [];
  const rawFeatures = [];
  while (r.pos < r.end) {
    const tag = r.varint();
    const field = tag >>> 3;
    const wt = tag & 7;
    if (field === 1) name = utf8.decode(r.bytes());
    else if (field === 2) rawFeatures.push(r.bytes());
    else if (field === 3) keys.push(utf8.decode(r.bytes()));
    else if (field === 4) values.push(readValue(r.bytes()));
    else if (field === 5) extent = r.varint();
    else r.skip(wt);
  }
  return { name, extent, features: rawFeatures.map((f) => readFeature(f, keys, values)) };
}

/** Decode a vector tile into `{ layerName: { extent, features: [{ type, props, parts }] } }`. type: 1 point, 2 line, 3 polygon. */
export function decodeTile(arrayBuffer) {
  const buf = arrayBuffer instanceof Uint8Array ? arrayBuffer : new Uint8Array(arrayBuffer);
  const r = new Reader(buf);
  const layers = {};
  while (r.pos < r.end) {
    const tag = r.varint();
    if (tag >>> 3 === 3) {
      const layer = readLayer(r.bytes());
      layers[layer.name] = layer;
    } else r.skip(tag & 7);
  }
  return layers;
}

// ---------------------------------------------------------------- tile maths

const lonToTileX = (lon, z) => ((lon + 180) / 360) * 2 ** z;
const latToTileY = (lat, z) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * 2 ** z;
};

/** Tiles at zoom `z` covering a [south, west, north, east] bounding box. */
export function tilesForBbox([s, w, n, e], z) {
  const max = 2 ** z - 1;
  const clamp = (v) => Math.min(max, Math.max(0, v));
  const x0 = clamp(Math.floor(lonToTileX(w, z)));
  const x1 = clamp(Math.floor(lonToTileX(e, z)));
  const y0 = clamp(Math.floor(latToTileY(n, z)));
  const y1 = clamp(Math.floor(latToTileY(s, z)));
  const tiles = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) tiles.push({ z, x, y });
  return tiles;
}

// ---------------------------------------------------------------- OpenMapTiles -> shapes

// Same buckets as ROAD_STYLES in osm.js: 0 paths, 1 service, 2 residential, 3 secondary, 4 primary, 5 motorway.
export function roadStyleIndex(props) {
  if (props.indoor === 1) return -1;
  const ramp = props.ramp === 1;
  switch (props.class) {
    case "path":
      return props.subclass === "platform" || props.subclass === "corridor" ? -1 : 0;
    case "track":
      return 0;
    case "service":
      return 1;
    case "minor":
    case "tertiary":
      return 2;
    case "secondary":
      return 3;
    case "primary":
      return 4;
    case "trunk":
    case "motorway":
      return ramp ? 4 : 5;
    default:
      return -1;
  }
}

const NOT_GREEN = new Set(["flowerbed", "allotments"]);
const PARK_ACCEPT = {
  landcover: (p) => (p.class === "wood" || p.class === "grass") && !NOT_GREEN.has(p.subclass),
  landuse: (p) => ["cemetery", "pitch", "recreation_ground", "village_green", "garden"].includes(p.class),
};

/** Group polygon rings into shapes: a ring winding like the first one starts a shape, the others are holes. */
function polygonsFromRings(rings) {
  const polys = [];
  let sign = 0;
  for (const ring of rings) {
    if (ring.length < 3) continue;
    let a = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
    if (a === 0) continue;
    if (!sign) sign = Math.sign(a);
    if (Math.sign(a) === sign) polys.push({ outer: [ring], inner: [] });
    else if (polys.length) polys[polys.length - 1].inner.push(ring);
  }
  return polys;
}

export function chunkFromTile(decoded, { z, x, y }, project, roadStyleCount) {
  const n = 2 ** z;
  const toMetres = (extent) => ([px, py]) => {
    const lon = ((x + px / extent) / n) * 360 - 180;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + py / extent)) / n))) * 180) / Math.PI;
    return project(lat, lon);
  };

  const [west, north] = project(...tileCorner(x, y, z));
  const [east, south] = project(...tileCorner(x + 1, y + 1, z));
  const chunk = {
    clip: [west, south, east, north],
    sea: [],
    water: [],
    parks: [],
    roads: Array.from({ length: roadStyleCount }, () => []),
    buildings: [],
  };

  const shapes = (name, accept, target) => {
    const layer = decoded[name];
    if (!layer) return;
    const conv = toMetres(layer.extent);
    layer.features.forEach((f, i) => {
      if (f.type !== 3 || !accept(f.props)) return;
      polygonsFromRings(f.parts).forEach((poly, k) => {
        const outer = poly.outer.map((ring) => closeRing(ring.map(conv)));
        const inner = poly.inner.map((ring) => closeRing(ring.map(conv)));
        let area = 0;
        for (const r of outer) area += ringArea(r);
        for (const r of inner) area -= ringArea(r);
        target.push({ id: `${z}/${x}/${y}/${name}${i}.${k}`, outer, inner, area: Math.max(area, 0) });
      });
    });
  };

  shapes("water", () => true, chunk.water);
  shapes("landcover", PARK_ACCEPT.landcover, chunk.parks);
  shapes("landuse", PARK_ACCEPT.landuse, chunk.parks);
  shapes("building", () => true, chunk.buildings);

  const roads = decoded.transportation;
  if (roads) {
    const conv = toMetres(roads.extent);
    for (const f of roads.features) {
      if (f.type !== 2) continue;
      const style = roadStyleIndex(f.props);
      if (style < 0) continue;
      for (const line of f.parts) if (line.length >= 2) chunk.roads[style].push(line.map(conv));
    }
  }
  return chunk;
}

function tileCorner(x, y, z) {
  const n = 2 ** z;
  return [(Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI, (x / n) * 360 - 180];
}

function closeRing(pts) {
  const a = pts[0];
  const b = pts[pts.length - 1];
  return a[0] === b[0] && a[1] === b[1] ? pts : [...pts, a];
}

// ---------------------------------------------------------------- download

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new DOMException("Aborted", "AbortError"));
    });
  });

async function fetchTile(template, { z, x, y }, signal) {
  const url = template.replace("{z}", z).replace("{x}", x).replace("{y}", y);
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await fetch(url, { signal });
      if (res.status === 404 || res.status === 204) return {}; // no data here, e.g. open ocean
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return decodeTile(await res.arrayBuffer());
    } catch (e) {
      if (signal?.aborted) throw e;
      lastError = e;
      await sleep(600 * (attempt + 1), signal);
    }
  }
  throw lastError;
}

/**
 * Download the tiles around a point into `layers.chunks`, one chunk per tile.
 * `onUpdate(layers, progress)` fires after each tile.
 */
export async function fetchCityTiles({ lat, lon, radius, layers, signal, onUpdate, roadStyleCount }) {
  const meta = await fetch(TILEJSON_URL, { signal });
  if (!meta.ok) throw new Error(`Tile server answered HTTP ${meta.status}`);
  const tilejson = await meta.json();
  const template = tilejson.tiles?.[0];
  if (!template) throw new Error("Tile server returned no tile URL");

  const { project, bbox } = makeProjection(lat, lon);
  const tiles = tilesForBbox(bbox(radius), Math.min(14, tilejson.maxzoom ?? 14));
  if (tiles.length > MAX_TILES) throw new Error("Area too large for the tile source");

  layers.chunks.length = 0;
  layers.attribution = TILE_ATTRIBUTION;
  const inner = new AbortController();
  signal?.addEventListener("abort", () => inner.abort());
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < tiles.length && !inner.signal.aborted) {
      const tile = tiles[next++];
      const decoded = await fetchTile(template, tile, inner.signal);
      layers.chunks.push(chunkFromTile(decoded, tile, project, roadStyleCount));
      done++;
      onUpdate?.(layers, { done, total: tiles.length, layer: "tiles" });
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, tiles.length) }, worker));
  } catch (err) {
    inner.abort();
    throw err;
  }
  return layers;
}
