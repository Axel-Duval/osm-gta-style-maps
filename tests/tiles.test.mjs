import test from "node:test";
import assert from "node:assert/strict";
import { chunkFromTile, decodeTile, roadStyleIndex, tilesForBbox } from "../docs/js/tiles.js";
import { makeProjection } from "../docs/js/geometry.js";

// Minimal protobuf writer, just enough to build a vector tile by hand.
const varint = (n) => {
  const out = [];
  while (n > 127) {
    out.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
};
const zz = (n) => (n < 0 ? -2 * n - 1 : 2 * n);
const lenField = (num, bytes) => [...varint(num * 8 + 2), ...varint(bytes.length), ...bytes];
const intField = (num, v) => [...varint(num * 8), ...varint(v)];
const str = (s) => [...new TextEncoder().encode(s)];
const packed = (num, values) => lenField(num, values.flatMap(varint));

function geometry(parts, close) {
  const out = [];
  let x = 0;
  let y = 0;
  for (const pts of parts) {
    out.push(1 | (1 << 3), zz(pts[0][0] - x), zz(pts[0][1] - y));
    [x, y] = pts[0];
    out.push(2 | ((pts.length - 1) << 3));
    for (const [px, py] of pts.slice(1)) {
      out.push(zz(px - x), zz(py - y));
      [x, y] = [px, py];
    }
    if (close) out.push(7 | (1 << 3));
  }
  return out;
}

function layer(name, features, keys, values) {
  const body = [
    ...lenField(1, str(name)),
    ...features.flatMap((f) => lenField(2, [...packed(2, f.tags), ...intField(3, f.type), ...packed(4, f.geometry)])),
    ...keys.flatMap((k) => lenField(3, str(k))),
    ...values.flatMap((v) => lenField(4, lenField(1, str(v)))),
    ...intField(5, 4096),
  ];
  return lenField(3, body);
}

const square = [[0, 0], [100, 0], [100, 100], [0, 100]];
const hole = [[20, 20], [20, 80], [80, 80], [80, 20]]; // opposite winding
const other = [[200, 0], [300, 0], [300, 100], [200, 100]];

const tileBytes = new Uint8Array([
  ...layer(
    "building",
    [{ tags: [], type: 3, geometry: geometry([square, hole, other], true) }],
    [],
    [],
  ),
  ...layer(
    "transportation",
    [{ tags: [0, 0], type: 2, geometry: geometry([[[0, 0], [4096, 4096]]], false) }],
    ["class"],
    ["primary"],
  ),
]);

const PARIS = { z: 14, x: 8299, y: 5636 };

test("decodeTile reads layers, properties and geometry", () => {
  const d = decodeTile(tileBytes);
  assert.deepEqual(Object.keys(d), ["building", "transportation"]);
  assert.equal(d.building.extent, 4096);
  assert.equal(d.building.features[0].parts.length, 3);
  assert.deepEqual(d.building.features[0].parts[0], square);
  assert.deepEqual(d.transportation.features[0].props, { class: "primary" });
  assert.deepEqual(d.transportation.features[0].parts[0], [[0, 0], [4096, 4096]]);
});

test("chunkFromTile keeps holes with their polygon and splits separate polygons", () => {
  const { project } = makeProjection(48.8566, 2.3522);
  const chunk = chunkFromTile(decodeTile(tileBytes), PARIS, project, 6);
  assert.equal(chunk.buildings.length, 2);
  const [withHole, plain] = chunk.buildings;
  assert.equal(withHole.inner.length, 1);
  assert.equal(plain.inner.length, 0);
  // Square 100x100 minus hole 60x60 against a plain 100x100: 64 % of the area.
  assert.ok(Math.abs(withHole.area / plain.area - 0.64) < 1e-3);
  assert.equal(chunk.roads[4].length, 1);
});

test("chunk clip is the tile rectangle in metres", () => {
  const { project } = makeProjection(48.8566, 2.3522);
  const [x0, y0, x1, y1] = chunkFromTile({}, PARIS, project, 6).clip;
  assert.ok(x1 > x0 && y1 > y0);
  assert.ok(Math.abs((x1 - x0) / (y1 - y0) - 1) < 0.01); // web-mercator tiles are square in metres
  assert.ok(Math.abs(x1 - x0 - 1609) < 20);
});

test("tilesForBbox covers the box and nothing more", () => {
  const point = tilesForBbox([48.8566, 2.3522, 48.8566, 2.3522], 14);
  assert.deepEqual(point, [PARIS]);
  const { bbox } = makeProjection(48.8566, 2.3522);
  const tiles = tilesForBbox(bbox(1600), 14);
  assert.ok(tiles.length >= 4 && tiles.length <= 9);
  assert.ok(tiles.some((t) => t.x === PARIS.x && t.y === PARIS.y));
});

test("roadStyleIndex buckets OpenMapTiles classes like ROAD_STYLES", () => {
  assert.equal(roadStyleIndex({ class: "path", subclass: "footway" }), 0);
  assert.equal(roadStyleIndex({ class: "service" }), 1);
  assert.equal(roadStyleIndex({ class: "minor" }), 2);
  assert.equal(roadStyleIndex({ class: "secondary" }), 3);
  assert.equal(roadStyleIndex({ class: "primary" }), 4);
  assert.equal(roadStyleIndex({ class: "motorway" }), 5);
  assert.equal(roadStyleIndex({ class: "motorway", ramp: 1 }), 4);
  for (const props of [{ class: "rail" }, { class: "ferry" }, { class: "path", subclass: "platform" }, { class: "path", indoor: 1 }]) {
    assert.equal(roadStyleIndex(props), -1);
  }
});
