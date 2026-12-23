# Gives PNGs a palette of 256 colors, which makes the icons three times smaller:
#   python3 scripts/day-cycle/shrink.py <png>... (needs Pillow and NumPy)
import sys
import numpy as np
from PIL import Image

ENTRIES = 256
ROUNDS = 30


def premultiplied(rgba):
    colors = np.asarray(rgba, dtype=np.float32).reshape(-1, 4).copy()
    colors[:, :3] *= colors[:, 3:] / 255
    return colors


def straight(colors):
    rgb = colors[:, :3] * 255 / np.maximum(colors[:, 3:], 1)
    return np.hstack([rgb, colors[:, 3:]]).round().clip(0, 255).astype(np.uint8)


def nearest(colors, palette):
    return ((palette**2).sum(axis=1) - 2 * colors @ palette.T).argmin(axis=1)


def best_palette(colors, counts):
    """K-means, started from a sample of the picture's own colors."""
    chance = np.sqrt(counts) / np.sqrt(counts).sum()
    palette = colors[np.random.default_rng(1).choice(len(colors), ENTRIES, replace=False, p=chance)]
    for _ in range(ROUNDS):
        chosen = nearest(colors, palette)
        for entry in np.unique(chosen):
            palette[entry] = np.average(colors[chosen == entry], axis=0, weights=counts[chosen == entry])
    palette[nearest(np.zeros((1, 4)), palette)] = 0
    return palette


def shrink(path):
    image = Image.open(path)
    colors, pixels, counts = np.unique(premultiplied(image.convert('RGBA')).round(), axis=0, return_inverse=True, return_counts=True)
    palette = best_palette(colors, counts)
    small = Image.fromarray(nearest(colors, palette)[pixels].reshape(image.height, image.width).astype(np.uint8), 'P')
    rgba = straight(palette)
    small.putpalette(rgba[:, :3].tobytes())
    small.save(path, optimize=True, transparency=rgba[:, 3].tobytes())


for path in sys.argv[1:]:
    shrink(path)
