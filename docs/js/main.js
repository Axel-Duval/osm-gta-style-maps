import { draw } from "./draw.js";
import { emptyLayers, fetchCity, geocode, ROAD_STYLES } from "./osm.js";
import { fetchCityTiles } from "./tiles.js";

const $ = (id) => document.getElementById(id);
const form = $("search");
const input = $("q");
const result = $("result");
const canvas = $("map");
const ctx = canvas.getContext("2d");
const bar = $("bar");
const statusEl = $("status");
const progressEl = $("progress");
const errorEl = $("error");
const downloadBtn = $("download");
const areaSel = $("area");
const resSel = $("res");

const PREVIEW_SIZE = canvas.width;
let controller = null;
let current = null; // { name, radius, layers }

const slug = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "map";

function showError(msg) {
  errorEl.textContent = msg;
  errorEl.hidden = !msg;
}

function setProgress(fraction, text) {
  bar.style.width = `${Math.max(5, Math.round(fraction * 100))}%`;
  if (text) statusEl.textContent = text;
}

const LAYER_LABELS = {
  tiles: "map tiles",
  water: "water",
  coast: "coastline",
  parks: "parks",
  roads: "roads",
  buildings: "buildings",
};

/** Vector tiles first (fast, light on shared servers); Overpass only if the tile source fails. */
async function loadMap({ lat, lon, radius, signal, onUpdate }) {
  try {
    return await fetchCityTiles({ lat, lon, radius, signal, onUpdate, layers: emptyLayers(), roadStyleCount: ROAD_STYLES.length });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    console.warn("Vector tiles failed, falling back to Overpass", err);
    draw(ctx, PREVIEW_SIZE, radius, emptyLayers());
    setProgress(0.05, "Map tiles unavailable. Falling back to the OpenStreetMap servers, which is slower…");
    return fetchCity({ lat, lon, radius, signal, onUpdate, onStatus: (msg) => (statusEl.textContent = msg) });
  }
}

function updateUrl(query, radius) {
  const params = new URLSearchParams({ q: query });
  if (radius !== 1600) params.set("r", radius);
  history.replaceState(null, "", `#${params}`);
}

async function run(query, { scroll = true } = {}) {
  query = query.trim();
  if (!query) return;
  controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  const radius = Number(areaSel.value);

  input.value = query;
  updateUrl(query, radius);
  showError("");
  current = null;
  downloadBtn.disabled = true;
  result.hidden = false;
  progressEl.classList.remove("done");
  $("place-name").textContent = query;
  $("place-sub").textContent = "";
  draw(ctx, PREVIEW_SIZE, radius, emptyLayers());
  setProgress(0, "Finding the place…");
  if (scroll) result.scrollIntoView({ behavior: "smooth", block: "start" });

  try {
    const place = await geocode(query, signal);
    const short = place.name.split(",").slice(0, 2).join(",").trim();
    $("place-name").textContent = short || query;
    $("place-sub").textContent = place.name;
    setProgress(0.05, "Downloading map data…");

    let raf = 0;
    const layers = await loadMap({
      lat: Number(place.lat.toFixed(4)),
      lon: Number(place.lon.toFixed(4)),
      radius,
      signal,
      onUpdate: (data, p) => {
        setProgress(0.05 + 0.95 * (p.done / p.total), `Loaded ${LAYER_LABELS[p.layer]} (${p.done}/${p.total})…`);
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(() => draw(ctx, PREVIEW_SIZE, radius, data));
      },
    });
    cancelAnimationFrame(raf);
    draw(ctx, PREVIEW_SIZE, radius, layers);
    current = { name: place.name, radius, layers };
    setProgress(1, "Done");
    progressEl.classList.add("done");
    downloadBtn.disabled = false;
  } catch (err) {
    if (err.name === "AbortError") return;
    console.error(err);
    showError(err.message || "Something went wrong.");
    progressEl.classList.add("done");
  }
}

async function download() {
  if (!current) return;
  const size = Number(resSel.value);
  downloadBtn.disabled = true;
  const label = downloadBtn.textContent;
  downloadBtn.textContent = "Rendering…";
  await new Promise((r) => setTimeout(r, 30)); // let the button repaint first
  try {
    const off = document.createElement("canvas");
    off.width = off.height = size;
    draw(off.getContext("2d"), size, current.radius, current.layers);
    const blob = await new Promise((resolve) => off.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("This resolution is too large for your browser. Pick a smaller one.");
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement("a"), { href: url, download: `${slug(current.name)}-gta-map.png` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch (err) {
    showError(err.message);
  } finally {
    downloadBtn.textContent = label;
    downloadBtn.disabled = false;
  }
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  run(input.value);
});
$("chips").addEventListener("click", (e) => {
  const q = e.target.dataset?.q;
  if (q) run(q);
});
areaSel.addEventListener("change", () => input.value.trim() && run(input.value, { scroll: false }));
downloadBtn.addEventListener("click", download);
$("share").addEventListener("click", async (e) => {
  await navigator.clipboard?.writeText(location.href);
  e.target.textContent = "Copied!";
  setTimeout(() => (e.target.textContent = "Copy link"), 1500);
});

// Deep link: #q=Lyon%2C+France&r=1600
const params = new URLSearchParams(location.hash.slice(1));
if (params.get("r") && [...areaSel.options].some((o) => o.value === params.get("r"))) areaSel.value = params.get("r");
if (params.get("q")) run(params.get("q"));
