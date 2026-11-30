// Canvas renderer, mirroring render.py: background, sea, parks, water, roads (thin to wide), buildings.
import { OSM_ATTRIBUTION, ROAD_STYLES } from "./osm.js";

export const PALETTE = {
  block: "#a5b2c3",
  road: "#cbcfd4",
  major: "#cfccb6",
  water: "#76bbe0",
  park: "#84ac96",
  building_small: "#b6c0cc",
  building: "#9cabbf",
  building_large: "#8395b0",
};

// Stable pseudo-random value in [0, 1) from a string, so the same building always gets the same shade.
function hash01(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

function tracePath(ctx, rings) {
  for (const ring of rings) {
    ctx.moveTo(ring[0][0], ring[0][1]);
    for (let i = 1; i < ring.length; i++) ctx.lineTo(ring[i][0], ring[i][1]);
    ctx.closePath();
  }
}

/** Run `fn(chunk)` for every chunk, clipped to the chunk's own rectangle when it has one. */
function eachChunk(ctx, layers, scale, fn) {
  const pad = 0.75 / scale; // overlap by under a pixel so neighbouring tiles leave no hairline gap
  for (const chunk of layers.chunks) {
    if (!chunk.clip) {
      fn(chunk);
      continue;
    }
    const [x0, y0, x1, y1] = chunk.clip;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0 - pad, y0 - pad, x1 - x0 + 2 * pad, y1 - y0 + 2 * pad);
    ctx.clip();
    fn(chunk);
    ctx.restore();
  }
}

function fillShapes(ctx, shapes, colour) {
  ctx.fillStyle = colour;
  for (const s of shapes) {
    ctx.beginPath();
    tracePath(ctx, s.outer);
    tracePath(ctx, s.inner);
    ctx.fill("evenodd");
  }
}

/** Draw whatever has been loaded so far onto a square canvas context of `size` px covering ±radius metres. */
export function draw(ctx, size, radius, layers, palette = PALETTE) {
  const scale = size / (2 * radius);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = palette.block;
  ctx.fillRect(0, 0, size, size);

  // From here on, units are metres with y pointing north.
  ctx.setTransform(scale, 0, 0, -scale, size / 2, size / 2);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  eachChunk(ctx, layers, scale, (c) => {
    ctx.fillStyle = palette.water;
    ctx.beginPath();
    tracePath(ctx, c.sea);
    ctx.fill();
  });

  eachChunk(ctx, layers, scale, (c) => fillShapes(ctx, c.parks, palette.park));
  eachChunk(ctx, layers, scale, (c) => fillShapes(ctx, c.water, palette.water));

  ROAD_STYLES.forEach((style, i) => {
    eachChunk(ctx, layers, scale, (c) => {
      const lines = c.roads[i];
      if (!lines.length) return;
      ctx.strokeStyle = palette[style.colour];
      ctx.lineWidth = style.width;
      ctx.beginPath();
      for (const line of lines) {
        ctx.moveTo(line[0][0], line[0][1]);
        for (let k = 1; k < line.length; k++) ctx.lineTo(line[k][0], line[k][1]);
      }
      ctx.stroke();
    });
  });

  ctx.strokeStyle = palette.block;
  ctx.lineWidth = Math.max(0.6, 0.5 / scale); // keep outlines visible on small previews
  eachChunk(ctx, layers, scale, (c) => {
    for (const b of c.buildings) {
      let colour = palette.building;
      if (b.area > 4000) colour = palette.building_large;
      else if (b.area < 150 || hash01(b.id) < 0.25) colour = palette.building_small;
      ctx.fillStyle = colour;
      ctx.beginPath();
      tracePath(ctx, b.outer);
      tracePath(ctx, b.inner);
      ctx.fill("evenodd");
      ctx.stroke();
    }
  });

  drawAttribution(ctx, size, layers.attribution ?? OSM_ATTRIBUTION);
}

function drawAttribution(ctx, size, text) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const fontPx = Math.max(11, Math.round(size * 0.0095));
  ctx.font = `500 ${fontPx}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  const pad = fontPx * 0.6;
  const w = ctx.measureText(text).width + pad * 2;
  const h = fontPx + pad * 1.4;
  const x = size - w - fontPx;
  const y = size - h - fontPx;
  ctx.fillStyle = "rgba(15, 22, 35, 0.55)";
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, h / 2);
  ctx.fill();
  ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + pad, y + h / 2 + 1);
}
