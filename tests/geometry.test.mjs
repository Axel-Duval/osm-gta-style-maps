import test from "node:test";
import assert from "node:assert/strict";
import { assembleRings, ringArea, seaFromCoastlines } from "../docs/js/geometry.js";

const R = 100;
const area = (rings) => rings.reduce((s, r) => s + ringArea(r), 0);

test("assembleRings joins shuffled and reversed fragments into one ring", () => {
  const rings = assembleRings([
    [[10, 0], [10, 10]],
    [[0, 10], [10, 10]], // reversed
    [[0, 0], [10, 0]],
    [[0, 10], [0, 0]],
  ]);
  assert.equal(rings.length, 1);
  assert.equal(ringArea(rings[0]), 100);
});

test("assembleRings drops fragments that cannot be closed", () => {
  assert.deepEqual(assembleRings([[[0, 0], [1, 1]]]), []);
});

test("sea lies on the right of the coastline", () => {
  // Heading east: land to the north, sea to the south.
  const south = seaFromCoastlines([[[-150, 0], [150, 0]]], R);
  assert.equal(south.length, 1);
  assert.equal(area(south), 200 * 100);
  assert.ok(south[0].some(([x, y]) => x === 100 && y === -100));

  // Heading west: sea to the north.
  const north = seaFromCoastlines([[[150, 0], [-150, 0]]], R);
  assert.equal(area(north), 200 * 100);
  assert.ok(north[0].some(([x, y]) => x === 100 && y === 100));
});

test("fragmented coastline gives the same sea as a single way", () => {
  const whole = seaFromCoastlines([[[-150, 20], [0, -30], [150, 20]]], R);
  const parts = seaFromCoastlines(
    [[[0, -30], [150, 20]], [[-150, 20], [0, -30]]],
    R,
  );
  assert.ok(Math.abs(area(whole) - area(parts)) < 1e-6);
});

test("coastline cutting a corner fills only that corner", () => {
  // Heading north-east, sea to the south-east: a 50 x 50 triangle in the bottom-right corner.
  const sea = seaFromCoastlines([[[0, -150], [150, 0]]], R);
  assert.equal(sea.length, 1);
  assert.ok(Math.abs(area(sea) - 1250) < 1e-6);
});

test("a strip of land between two coastlines gives two separate seas", () => {
  const sea = seaFromCoastlines(
    [
      [[150, 60], [-150, 60]], // sea north of y=60
      [[-150, -60], [150, -60]], // sea south of y=-60
    ],
    R,
  );
  assert.equal(sea.length, 2);
  assert.ok(Math.abs(area(sea) - 2 * 200 * 40) < 1e-6);
});

test("coastline that does not cross the frame produces no sea", () => {
  assert.deepEqual(seaFromCoastlines([[[0, 0], [50, 0]]], R), []);
  assert.deepEqual(seaFromCoastlines([], R), []);
});
