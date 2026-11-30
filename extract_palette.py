"""Extract the dominant colours of a map screenshot with k-means.

Usage:
    python extract_palette.py screenshot.png
    python extract_palette.py screenshot.png -k 12 --crop 0 0 900 1018

Prints each colour with its share of the image. Assign the colours to roles
(water, roads, parks...) yourself and write them into palette.json.
Small areas such as parks often get merged into other clusters: pick them with --sample.
"""
import argparse

import numpy as np
from PIL import Image
from sklearn.cluster import KMeans


def hexa(rgb):
    return "#%02x%02x%02x" % tuple(int(v) for v in rgb)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("image")
    ap.add_argument("-k", type=int, default=10, help="Number of colours (default 10)")
    ap.add_argument("--crop", type=int, nargs=4, metavar=("LEFT", "TOP", "RIGHT", "BOTTOM"),
                    help="Only analyse this rectangle, in pixels")
    ap.add_argument("--sample", type=int, nargs=2, action="append", metavar=("X", "Y"),
                    help="Also print the average colour around this pixel (repeatable)")
    args = ap.parse_args()

    img = Image.open(args.image).convert("RGB")
    full = np.asarray(img).astype(float)
    if args.crop:
        img = img.crop(tuple(args.crop))
    small = img.resize((max(1, img.width // 3), max(1, img.height // 3)))
    pixels = np.asarray(small).reshape(-1, 3).astype(float)

    km = KMeans(n_clusters=args.k, n_init=5, random_state=0).fit(pixels)
    counts = np.bincount(km.labels_)
    print("Dominant colours:")
    for i in np.argsort(-counts):
        print(f"  {hexa(km.cluster_centers_[i])}  {counts[i] / counts.sum() * 100:5.1f}%")

    for x, y in args.sample or []:
        patch = full[max(0, y - 4):y + 4, max(0, x - 4):x + 4].reshape(-1, 3)
        print(f"Sample ({x}, {y}): {hexa(patch.mean(0))}")


if __name__ == "__main__":
    main()
