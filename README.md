<div align="center">

<h1>GTA-STYLE MAPS</h1>

<p><strong>Type a city. Get the big-map look. Download the PNG.</strong></p>

[![Play it now](https://img.shields.io/badge/%E2%96%B6%20PLAY%20IT%20NOW-gta--maps.duvalax.com-ff4f9a?style=for-the-badge)](https://gta-maps.duvalax.com/)

![Python 3.10+](https://img.shields.io/badge/python-3.10%2B-ffa14a?style=flat-square&logo=python&logoColor=white)
![Data: OpenStreetMap](https://img.shields.io/badge/data-OpenStreetMap-76bbe0?style=flat-square)
![Runs in the browser](https://img.shields.io/badge/runs%20in-your%20browser-8b5cf6?style=flat-square)

<a href="https://gta-maps.duvalax.com/"><img src="examples/paris.jpg" alt="Paris rendered in the style of the GTA VI map" width="640"></a>

</div>

Blue-grey blocks, light grey streets, beige main roads, sky-blue water and soft green parks. Any city on Earth, rendered from OpenStreetMap data in the style of the GTA VI map.

|  | Play online | Run it yourself |
|---|---|---|
| **How** | Open the site, type a place, press Enter | `python render.py "Lyon, France"` |
| **Best for** | Quick maps, no install | Bigger areas, custom palettes, high resolutions |
| **Max size** | 6400 px, 4.8 km wide | Any resolution. Keep the radius under about 3 km |

## 🎮 Play it in your browser

**[gta-maps.duvalax.com](https://gta-maps.duvalax.com/)**

1. Type a place and press **Enter**. Coordinates like `25.774, -80.188` work too.
2. Watch the map fill in layer by layer.
3. Pick the area (0.4, 0.8, 1.6, 3.2 or 4.8 km wide) and the resolution (2048 to 6400 px).
4. Hit **Download PNG**.

Share a map with a link: `https://gta-maps.duvalax.com/#q=Lyon%2C+France&r=1600`. `r` is the half-width in metres: `200`, `400`, `800`, `1600` or `2400`.

There is no backend. Your browser geocodes the place with Nominatim, downloads a handful of pre-built vector tiles from [OpenFreeMap](https://openfreemap.org) and draws them on a canvas, so a map loads in a few seconds. If the tile server is unreachable, it falls back to the Overpass API (with mirrors and an IndexedDB cache), which can take a minute or more on dense areas. The credit is drawn into the PNG.

> **Be kind to the free servers.** Nominatim, OpenFreeMap and Overpass are free services for the whole community. Avoid generating maps in bulk. The Python version queries Overpass but caches responses in `cache/`, so re-rendering the same area costs the servers nothing.

### Run the site locally

The site is the static folder [`docs/`](docs):

```bash
cd docs && python3 -m http.server 8000   # then open http://localhost:8000
node --test                              # geometry tests, run from the repo root
```

[`.github/workflows/pages.yml`](.github/workflows/pages.yml) runs the tests and deploys `docs/` to GitHub Pages on every push to `main`. To host your own copy, enable it once under Settings → Pages → Source: **GitHub Actions**.

## 🔧 Install the Python version

Requires Python 3.10 or later.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## 🏙️ Render a city

```bash
python render.py "Lyon, France"
```

This writes `lyon-france.png`, a 3200 × 3200 px square 3.2 km wide around the city centre. **Mission passed.**

More missions:

```bash
# Exact coordinates and a bigger area (4 km wide)
python render.py --lat 25.774 --lon -80.188 --radius 2000 -o miami.png

# Higher resolution (6400 px)
python render.py "Manhattan, New York" --dpi 400

# Use your own palette
python render.py "Marseille, France" --palette my-palette.json
```

### 🕹️ Controls

| Option | Default | Effect |
|---|---|---|
| `place` | | Place name, geocoded with Nominatim |
| `--lat`, `--lon` | | Centre coordinates, used instead of `place` |
| `-r`, `--radius` | `1600` | Half-width of the square, in metres |
| `-o`, `--output` | `<place>.png` | Output file |
| `-p`, `--palette` | `palette.json` | Colour file |
| `--size` | `16` | Image size in inches |
| `--dpi` | `200` | Resolution. Size × dpi gives the width in pixels |
| `--overpass-url` | `https://overpass-api.de/api` | Overpass server |
| `--cache` | `cache` | Folder where OSM responses are cached |

### 🚨 Wasted? Rendering is slow or fails

Almost all the time is spent waiting for the Overpass API, not drawing. Buildings are the heaviest request. A dense 3 km area can take several minutes.

If the main server answers `Connection refused` or `502`, switch to a mirror:

```bash
python render.py "Paris, France" --overpass-url https://maps.mail.ru/osm/tools/overpass/api
```

Responses are cached in `cache/`, so a second render of the same area is instant. This is useful for testing palettes.

Keep the radius under about 3000 m. Bigger areas make very large requests that servers may reject.

## ⚙️ How it works

1. **Download.** [osmnx](https://osmnx.readthedocs.io) queries Overpass for five layers around the centre: water, coastline, green spaces, buildings and roads.
2. **Project.** Everything is converted to UTM so distances are in metres.
3. **Sea.** OSM has no sea polygons, only coastlines oriented with land on the left. The script splits the frame along the coastline and fills the pieces on the right side with water.
4. **Draw**, bottom to top:
   1. background in the block colour;
   2. sea, parks and inland water;
   3. roads, thin to wide, with widths set in metres. Footways are 2.5 m, residential streets 9 m, primary roads 15 m and motorways 20 m. Primary roads and wider are drawn in beige;
   4. buildings, shaded by footprint. Footprints over 4000 m² are dark and under 150 m² are light. A quarter of the others are lightened at random, with a fixed seed, to get the mosaic look.

Edit `ROAD_STYLES` in `render.py` to change which roads appear and how wide they are. The web version has the same table in [`docs/js/osm.js`](docs/js/osm.js), [`docs/js/tiles.js`](docs/js/tiles.js) maps the tile road classes onto it, and its palette lives in [`docs/js/draw.js`](docs/js/draw.js).

## 🎨 The palette

`palette.json`:

| Key | Colour | Used for |
|---|---|---|
| `block` | ![#a5b2c3](https://img.shields.io/badge/%23a5b2c3-a5b2c3?style=flat-square) | Background, city blocks |
| `road` | ![#cbcfd4](https://img.shields.io/badge/%23cbcfd4-cbcfd4?style=flat-square) | Streets and paths |
| `major` | ![#cfccb6](https://img.shields.io/badge/%23cfccb6-cfccb6?style=flat-square) | Primary roads, trunks, motorways |
| `water` | ![#76bbe0](https://img.shields.io/badge/%2376bbe0-76bbe0?style=flat-square) | Rivers, lakes, sea |
| `park` | ![#84ac96](https://img.shields.io/badge/%2384ac96-84ac96?style=flat-square) | Parks, gardens, woods, pitches |
| `building_small` | ![#b6c0cc](https://img.shields.io/badge/%23b6c0cc-b6c0cc?style=flat-square) | Small buildings and random light patches |
| `building` | ![#9cabbf](https://img.shields.io/badge/%239cabbf-9cabbf?style=flat-square) | Standard buildings |
| `building_large` | ![#8395b0](https://img.shields.io/badge/%238395b0-8395b0?style=flat-square) | Large buildings |

### Steal a palette from another map

`extract_palette.py` finds the dominant colours of a screenshot with k-means:

```bash
python extract_palette.py screenshot.png --crop 0 0 900 1000 --sample 200 60
```

- `--crop LEFT TOP RIGHT BOTTOM` analyses only part of the image, which helps to skip insets and shadows.
- `--sample X Y` prints the average colour around one pixel. Small areas like parks often get merged into bigger clusters, so pick them this way.

The script does not know what each colour represents. Copy `palette.json`, assign the colours to the keys yourself, then pass the new file with `--palette`.

## 🚧 Limitations

- Building colour depends only on footprint, not on building type.
- No railways, labels or terrain.
- If a coastline enters the frame but does not cross it fully, the sea is not filled. The web version avoids this because the tiles include sea polygons.

## 📜 Licence and credits

The code is released under the [MIT licence](LICENSE).

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the Open Database License. Credit OpenStreetMap whenever you publish a rendered map. The web version uses vector tiles from [OpenFreeMap](https://openfreemap.org), © [OpenMapTiles](https://www.openmaptiles.org/), and draws both credits into its PNGs.

Colours are inspired by the GTA VI map. This project is not affiliated with Rockstar Games.
