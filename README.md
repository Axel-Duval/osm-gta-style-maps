# osm-gta-style-maps

Render any city from OpenStreetMap data in the style of the GTA VI map: blue-grey blocks, light grey streets, beige main roads, sky-blue water and soft green parks.

![Paris](examples/paris.jpg)

## Web version

[`docs/`](docs) contains a static site that does the same thing in the browser: type a place, press Enter, download the PNG. It geocodes with Nominatim, fetches data from Overpass (with mirror fallback and an IndexedDB cache) and draws on a canvas. There is no backend.

```bash
cd docs && python3 -m http.server 8000   # then open http://localhost:8000
node --test                              # geometry tests, run from the repo root
```

[`.github/workflows/pages.yml`](.github/workflows/pages.yml) deploys `docs/` to GitHub Pages on every push to `main`. Enable it once under Settings → Pages → Source: **GitHub Actions**.

The Python version below remains the one to use for bigger areas, custom palettes and higher resolutions.

## Install

Requires Python 3.10 or later.

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
```

## Render a city

```bash
python render.py "Lyon, France"
```

This writes `lyon-france.png`, a 3200 × 3200 px square 3.2 km wide around the city centre.

More examples:

```bash
# Exact coordinates and a bigger area (4 km wide)
python render.py --lat 25.774 --lon -80.188 --radius 2000 -o miami.png

# Higher resolution (6400 px)
python render.py "Manhattan, New York" --dpi 400

# Use your own palette
python render.py "Marseille, France" --palette my-palette.json
```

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

### Rendering is slow or fails

Almost all the time is spent waiting for the Overpass API, not drawing. Buildings are the heaviest request. A dense 3 km area can take several minutes.

If the main server answers `Connection refused` or `502`, switch to a mirror:

```bash
python render.py "Paris, France" --overpass-url https://maps.mail.ru/osm/tools/overpass/api
```

Responses are cached in `cache/`, so a second render of the same area is instant. This is useful for testing palettes.

Keep the radius under about 3000 m. Bigger areas make very large requests that servers may reject.

## How it works

1. **Download.** [osmnx](https://osmnx.readthedocs.io) queries Overpass for five layers around the centre: water, coastline, green spaces, buildings and roads.
2. **Project.** Everything is converted to UTM so distances are in metres.
3. **Sea.** OSM has no sea polygons, only coastlines oriented with land on the left. The script splits the frame along the coastline and fills the pieces on the right side with water.
4. **Draw**, bottom to top:
   1. background in the block colour;
   2. sea, parks and inland water;
   3. roads, thin to wide, with widths set in metres. Footways are 2.5 m, residential streets 9 m, primary roads 15 m and motorways 20 m. Primary roads and wider are drawn in beige;
   4. buildings, shaded by footprint. Footprints over 4000 m² are dark and under 150 m² are light. A quarter of the others are lightened at random, with a fixed seed, to get the mosaic look.

Edit `ROAD_STYLES` in `render.py` to change which roads appear and how wide they are.

## Palette

`palette.json`:

| Key | Colour | Used for |
|---|---|---|
| `block` | `#a5b2c3` | Background, city blocks |
| `road` | `#cbcfd4` | Streets and paths |
| `major` | `#cfccb6` | Primary roads, trunks, motorways |
| `water` | `#76bbe0` | Rivers, lakes, sea |
| `park` | `#84ac96` | Parks, gardens, woods, pitches |
| `building_small` | `#b6c0cc` | Small buildings and random light patches |
| `building` | `#9cabbf` | Standard buildings |
| `building_large` | `#8395b0` | Large buildings |

### Make a palette from another map

`extract_palette.py` finds the dominant colours of a screenshot with k-means:

```bash
python extract_palette.py screenshot.png --crop 0 0 900 1000 --sample 200 60
```

- `--crop LEFT TOP RIGHT BOTTOM` analyses only part of the image, which helps to skip insets and shadows.
- `--sample X Y` prints the average colour around one pixel. Small areas like parks often get merged into bigger clusters, so pick them this way.

The script does not know what each colour represents. Copy `palette.json`, assign the colours to the keys yourself, then pass the new file with `--palette`.

## Limitations

- Building colour depends only on footprint, not on building type.
- No railways, labels or terrain.
- If a coastline enters the frame but does not cross it fully, the sea is not filled.

## Licence and credits

Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), available under the Open Database License. Credit OpenStreetMap whenever you publish a rendered map.

Colours are inspired by the GTA VI map. This project is not affiliated with Rockstar Games.
