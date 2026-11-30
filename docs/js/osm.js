// Network layer: geocoding, Overpass queries (with mirrors, retries and an IndexedDB cache),
// and conversion of OSM elements into projected shapes.
import { assembleRings, makeProjection, seaFromCoastlines, shapeArea } from "./geometry.js";

export const ROAD_STYLES = [
  { types: ["footway", "path", "pedestrian", "cycleway", "steps", "track"], width: 2.5, colour: "road" },
  { types: ["service", "living_street", "unclassified"], width: 5, colour: "road" },
  { types: ["residential", "tertiary", "tertiary_link"], width: 9, colour: "road" },
  { types: ["secondary", "secondary_link"], width: 12, colour: "road" },
  { types: ["primary", "primary_link", "trunk_link", "motorway_link"], width: 15, colour: "major" },
  { types: ["trunk", "motorway"], width: 20, colour: "major" },
];

export const OSM_ATTRIBUTION = "© OpenStreetMap contributors";

/** A chunk holds the shapes of one source area. `clip` is a [minX, minY, maxX, maxY] rectangle in metres, or null. */
export const emptyChunk = (clip = null) => ({
  clip,
  sea: [],
  water: [],
  parks: [],
  roads: ROAD_STYLES.map(() => []),
  buildings: [],
});

export const emptyLayers = () => ({ chunks: [emptyChunk()], attribution: OSM_ATTRIBUTION });

export const MIRRORS = [
  "https://overpass-api.de/api/interpreter",
  "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
  "https://overpass.kumi.systems/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];

const NOMINATIM = "https://nominatim.openstreetmap.org/search";
const CACHE_TTL_MS = 7 * 24 * 3600 * 1000;
const CONCURRENCY = 2;

const roadStyleOf = new Map();
ROAD_STYLES.forEach((s, i) => s.types.forEach((t) => roadStyleOf.set(t, i)));

const sleep = (ms, signal) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new DOMException("Aborted", "AbortError"));
    });
  });

// ---------------------------------------------------------------- geocoding

const COORDS = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/;

export async function geocode(query, signal) {
  const m = COORDS.exec(query);
  if (m) {
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lon) <= 180) {
      return { lat, lon, name: `${lat.toFixed(4)}, ${lon.toFixed(4)}` };
    }
  }
  const url = `${NOMINATIM}?format=jsonv2&limit=1&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { signal, headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Geocoding failed (HTTP ${res.status}). Try again in a moment.`);
  const hits = await res.json();
  if (!hits.length) throw new Error(`No place found for “${query}”. Try a bigger city or add the country.`);
  const h = hits[0];
  return { lat: Number(h.lat), lon: Number(h.lon), name: h.display_name };
}

// ---------------------------------------------------------------- cache

let dbPromise;
function openDb() {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  dbPromise ??= new Promise((resolve) => {
    const req = indexedDB.open("gta-map-cache", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("overpass");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
  return dbPromise;
}

async function cacheGet(k) {
  try {
    const db = await openDb();
    if (!db) return null;
    return await new Promise((resolve) => {
      const req = db.transaction("overpass").objectStore("overpass").get(k);
      req.onsuccess = () => {
        const v = req.result;
        resolve(v && Date.now() - v.t < CACHE_TTL_MS ? v.json : null);
      };
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

async function cachePut(k, json) {
  try {
    const db = await openDb();
    db?.transaction("overpass", "readwrite").objectStore("overpass").put({ t: Date.now(), json }, k);
  } catch {
    // The cache is only an optimisation.
  }
}

// ---------------------------------------------------------------- overpass

const bboxStr = ([s, w, n, e]) => `(${s.toFixed(6)},${w.toFixed(6)},${n.toFixed(6)},${e.toFixed(6)})`;
const HEAD = "[out:json][timeout:120];";

const QUERIES = {
  water: (b) =>
    `${HEAD}(way["natural"~"^(water|bay|strait)$"]${b};way["waterway"~"^(riverbank|dock|canal)$"]${b};` +
    `way["water"]${b};rel["natural"~"^(water|bay|strait)$"]["type"="multipolygon"]${b};` +
    `rel["water"]["type"="multipolygon"]${b};);out skel geom qt;`,
  coast: (b) => `${HEAD}way["natural"="coastline"]${b};out skel geom qt;`,
  parks: (b) =>
    `${HEAD}(way["leisure"~"^(park|garden|pitch|golf_course)$"]${b};` +
    `way["landuse"~"^(grass|recreation_ground|cemetery|forest|meadow|village_green)$"]${b};` +
    `way["natural"~"^(wood|scrub|grassland)$"]${b};` +
    `rel["leisure"~"^(park|garden|pitch|golf_course)$"]["type"="multipolygon"]${b};` +
    `rel["landuse"~"^(grass|recreation_ground|cemetery|forest|meadow|village_green)$"]["type"="multipolygon"]${b};` +
    `rel["natural"~"^(wood|scrub|grassland)$"]["type"="multipolygon"]${b};);out skel geom qt;`,
  roads: (b) =>
    `${HEAD}way["highway"~"^(${[...roadStyleOf.keys()].join("|")})$"]${b};out tags geom qt;`,
  buildings: (b) => `${HEAD}(way["building"]${b};rel["building"]["type"="multipolygon"]${b};);out skel geom qt;`,
};

async function overpass(query, { signal, onStatus }) {
  const cached = await cacheGet(query);
  if (cached) return cached;

  const maxAttempts = MIRRORS.length * 3;
  let lastError;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const url = MIRRORS[attempt % MIRRORS.length];
    try {
      const res = await fetch(url, {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: `data=${encodeURIComponent(query)}`,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.remark && /runtime error/i.test(json.remark)) throw new Error(json.remark);
      cachePut(query, json);
      return json;
    } catch (e) {
      if (signal?.aborted) throw e;
      lastError = e;
      const host = new URL(url).hostname;
      onStatus?.(`${host} is busy (${e.message}). Trying another server…`);
      await sleep(Math.min(1500 * 2 ** Math.floor(attempt / MIRRORS.length), 8000), signal);
    }
  }
  throw new Error(`The OpenStreetMap servers are overloaded right now (${lastError?.message}). Try again in a minute.`);
}

// ---------------------------------------------------------------- parsing

const toPts = (geometry, project) => (geometry || []).filter(Boolean).map((p) => project(p.lat, p.lon));

function toShape(el, project) {
  if (el.type === "way") {
    const pts = toPts(el.geometry, project);
    const [a, b] = [pts[0], pts[pts.length - 1]];
    if (pts.length < 4 || a[0] !== b[0] || a[1] !== b[1]) return null;
    return { id: `w${el.id}`, outer: [pts], inner: [] };
  }
  if (el.type === "relation") {
    const outer = [];
    const inner = [];
    for (const m of el.members || []) {
      if (m.type !== "way" || !m.geometry) continue;
      (m.role === "inner" ? inner : outer).push(toPts(m.geometry, project));
    }
    const rings = assembleRings(outer);
    if (!rings.length) return null;
    return { id: `r${el.id}`, outer: rings, inner: assembleRings(inner) };
  }
  return null;
}

function addShapes(target, elements, project) {
  for (const el of elements) {
    const shape = toShape(el, project);
    if (shape && !target.has(shape.id)) {
      shape.area = shapeArea(shape);
      target.set(shape.id, shape);
    }
  }
}

// ---------------------------------------------------------------- orchestration

/**
 * Download and project every layer around a point.
 * `layers` is filled progressively; `onUpdate(layers, progress)` fires after each finished request.
 */
export async function fetchCity({ lat, lon, radius, signal, onUpdate, onStatus }) {
  const { project, bbox } = makeProjection(lat, lon);
  const [s, w, n, e] = bbox(radius);
  const [midLat, midLon] = [(s + n) / 2, (w + e) / 2];

  const tiles = [
    [s, w, midLat, midLon],
    [s, midLon, midLat, e],
    [midLat, w, n, midLon],
    [midLat, midLon, n, e],
  ];
  const jobs = [
    { layer: "water", query: QUERIES.water(bboxStr([s, w, n, e])) },
    { layer: "coast", query: QUERIES.coast(bboxStr([s, w, n, e])) },
    { layer: "parks", query: QUERIES.parks(bboxStr([s, w, n, e])) },
    { layer: "roads", query: QUERIES.roads(bboxStr([s, w, n, e])) },
    ...tiles.map((t) => ({ layer: "buildings", query: QUERIES.buildings(bboxStr(t)) })),
  ];

  const layers = emptyLayers();
  const chunk = layers.chunks[0];
  const maps = { water: new Map(), parks: new Map(), buildings: new Map() };
  const roadIds = new Set();
  let done = 0;

  const inner = new AbortController();
  signal?.addEventListener("abort", () => inner.abort());

  const apply = ({ layer }, json) => {
    const els = json.elements || [];
    if (layer === "coast") {
      chunk.sea = seaFromCoastlines(
        els.filter((el) => el.type === "way").map((el) => toPts(el.geometry, project)),
        radius,
      );
    } else if (layer === "roads") {
      for (const el of els) {
        const style = roadStyleOf.get(el.tags?.highway);
        if (style === undefined || el.tags.area === "yes" || roadIds.has(el.id)) continue;
        roadIds.add(el.id);
        chunk.roads[style].push(toPts(el.geometry, project));
      }
    } else {
      addShapes(maps[layer], els, project);
      chunk[layer] = [...maps[layer].values()];
    }
  };

  let next = 0;
  const worker = async () => {
    while (next < jobs.length && !inner.signal.aborted) {
      const job = jobs[next++];
      const json = await overpass(job.query, { signal: inner.signal, onStatus });
      apply(job, json);
      done++;
      onUpdate?.(layers, { done, total: jobs.length, layer: job.layer });
    }
  };

  try {
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  } catch (err) {
    inner.abort();
    throw err;
  }
  return layers;
}
