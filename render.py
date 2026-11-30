"""Render a city map from OpenStreetMap data with a custom colour palette.

Usage:
    python render.py "Paris, France"
    python render.py --lat 25.774 --lon -80.188 --radius 2000 -o miami.png
"""
import argparse
import json
import re
import time
from pathlib import Path

import geopandas as gpd
import matplotlib
import numpy as np
import osmnx as ox
from shapely.geometry import Point, box
from shapely.ops import linemerge, split, unary_union

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

DEFAULT_PALETTE = Path(__file__).with_name("palette.json")
DEFAULT_OVERPASS = "https://overpass-api.de/api"

# Road styles, drawn in this order (thin first): (highway types, width in metres, palette key)
ROAD_STYLES = [
    (["footway", "path", "pedestrian", "cycleway", "steps", "track"], 2.5, "road"),
    (["service", "living_street", "unclassified"], 5, "road"),
    (["residential", "tertiary", "tertiary_link"], 9, "road"),
    (["secondary", "secondary_link"], 12, "road"),
    (["primary", "primary_link", "trunk_link", "motorway_link"], 15, "major"),
    (["trunk", "motorway"], 20, "major"),
]

TAGS = {
    "water": {"natural": ["water", "bay", "strait"], "waterway": ["riverbank", "dock", "canal"], "water": True},
    "coast": {"natural": "coastline"},
    "parks": {
        "leisure": ["park", "garden", "pitch", "golf_course"],
        "landuse": ["grass", "recreation_ground", "cemetery", "forest", "meadow", "village_green"],
        "natural": ["wood", "scrub", "grassland"],
    },
    "buildings": {"building": True},
    "roads": {"highway": True},
}


def fetch(center, tags, dist, retries=5):
    """Download OSM features around `center`, retrying on network errors."""
    for attempt in range(retries):
        try:
            return ox.features_from_point(center, tags, dist=dist).reset_index()
        except ox._errors.InsufficientResponseError:
            return gpd.GeoDataFrame(geometry=[], crs=4326)  # nothing matches here
        except Exception as e:  # network / server errors
            wait = 20 * (attempt + 1)
            print(f"  {type(e).__name__}, retrying in {wait}s...")
            time.sleep(wait)
    raise SystemExit("Overpass unreachable. Try another server with --overpass-url.")


def polygons(gdf):
    return gdf[gdf.geom_type.isin(["Polygon", "MultiPolygon"])] if len(gdf) else gdf


def sea_from_coastline(coast, frame):
    """OSM has no sea polygons, only coastlines with land on the left.
    Split the frame with the coastline and keep the pieces on the right side."""
    geoms = [g for g in coast.geometry if g.geom_type in ("LineString", "MultiLineString")]
    if not geoms:
        return []
    lines = linemerge(unary_union([g.intersection(frame.buffer(1)) for g in geoms]))
    if lines.is_empty:
        return []
    segments = list(lines.geoms) if hasattr(lines, "geoms") else [lines]
    sea = []
    for piece in split(frame, lines).geoms:
        votes = 0
        for line in segments:
            c = np.asarray(line.coords)
            for i in range(0, len(c) - 1, max(1, len(c) // 20)):
                a, b = c[i], c[i + 1]
                mid, d = (a + b) / 2, b - a
                normal = np.array([d[1], -d[0]]) / (np.linalg.norm(d) + 1e-9)  # points right
                if piece.contains(Point(*(mid + normal * 3))):
                    votes += 1
                elif piece.contains(Point(*(mid - normal * 3))):
                    votes -= 1
        if votes > 0:
            sea.append(piece)
    return sea


def render(center, radius, out, palette, size_in=16, dpi=200, seed=0):
    lat, lon = center
    p = palette
    print(f"Downloading OSM data around {lat:.4f}, {lon:.4f} (radius {radius} m)...")
    data = {}
    for key, tags in TAGS.items():
        print(f"  {key}")
        data[key] = fetch(center, tags, radius)

    origin = ox.projection.project_gdf(gpd.GeoDataFrame(geometry=[Point(lon, lat)], crs=4326))
    crs, c = origin.crs, origin.geometry.iloc[0]
    data = {k: (v.to_crs(crs) if len(v) else v) for k, v in data.items()}
    frame = box(c.x - radius, c.y - radius, c.x + radius, c.y + radius)

    print("Drawing...")
    scale = size_in * 72 / (2 * radius)  # points per metre
    fig = plt.figure(figsize=(size_in, size_in), dpi=dpi)
    ax = fig.add_axes([0, 0, 1, 1])
    fig.patch.set_facecolor(p["block"])
    ax.set_facecolor(p["block"])

    sea = sea_from_coastline(data["coast"], frame) if len(data["coast"]) else []
    if sea:
        gpd.GeoSeries(sea, crs=crs).plot(ax=ax, color=p["water"], lw=0)
    if len(data["parks"]):
        polygons(data["parks"]).plot(ax=ax, color=p["park"], lw=0)
    if len(data["water"]):
        polygons(data["water"]).plot(ax=ax, color=p["water"], lw=0)

    roads = data["roads"]
    if len(roads):
        roads = roads[roads.geom_type.isin(["LineString", "MultiLineString"])]
        if "area" in roads:
            roads = roads[roads["area"].astype(str) != "yes"]
        kind = roads["highway"].astype(str)
        for types, width, colour in ROAD_STYLES:
            sel = roads[kind.isin(types)]
            if len(sel):
                sel.plot(ax=ax, color=p[colour], linewidth=width * scale,
                         capstyle="round", joinstyle="round", zorder=2)

    blds = polygons(data["buildings"])
    if len(blds):
        blds = blds[~blds.geometry.is_empty]
        area = blds.area.to_numpy()
        colours = np.where(area > 4000, p["building_large"],
                           np.where(area < 150, p["building_small"], p["building"]))
        rng = np.random.default_rng(seed)  # random light patches, like the reference
        colours = np.where((rng.random(len(blds)) < 0.25) & (area <= 4000), p["building_small"], colours)
        blds.plot(ax=ax, color=colours, edgecolor=p["block"], linewidth=0.6 * scale, zorder=3)

    ax.set_xlim(frame.bounds[0], frame.bounds[2])
    ax.set_ylim(frame.bounds[1], frame.bounds[3])
    ax.axis("off")
    fig.savefig(out, dpi=dpi, facecolor=p["block"])
    print(f"Saved {out}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("place", nargs="?", help='Place to geocode, e.g. "Lyon, France"')
    ap.add_argument("--lat", type=float)
    ap.add_argument("--lon", type=float)
    ap.add_argument("-r", "--radius", type=int, default=1600, help="Half-width of the square, in metres (default 1600)")
    ap.add_argument("-o", "--output", help="Output PNG (default: <place>.png)")
    ap.add_argument("-p", "--palette", default=DEFAULT_PALETTE, help="Palette JSON file")
    ap.add_argument("--size", type=float, default=16, help="Image size in inches (default 16)")
    ap.add_argument("--dpi", type=int, default=200, help="Resolution (default 200, i.e. 3200 px)")
    ap.add_argument("--overpass-url", default=DEFAULT_OVERPASS,
                    help="Overpass API base URL. Mirror: https://maps.mail.ru/osm/tools/overpass/api")
    ap.add_argument("--cache", default="cache", help="Cache folder for OSM responses")
    args = ap.parse_args()

    if args.lat is not None and args.lon is not None:
        center = (args.lat, args.lon)
    elif args.place:
        center = ox.geocode(args.place)
    else:
        ap.error("give a place name or --lat and --lon")

    ox.settings.use_cache = True
    ox.settings.cache_folder = args.cache
    ox.settings.requests_timeout = 300
    ox.settings.overpass_url = args.overpass_url

    name = args.place or f"{center[0]:.4f}_{center[1]:.4f}"
    out = args.output or re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-") + ".png"
    palette = json.loads(Path(args.palette).read_text())
    render(center, args.radius, out, palette, args.size, args.dpi)


if __name__ == "__main__":
    main()
