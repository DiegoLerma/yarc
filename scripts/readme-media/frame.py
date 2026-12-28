import sys

import numpy
from PIL import Image, ImageDraw, ImageFilter

SKY_DOWNWARDS = [(0, '#1a2958'), (0.2, '#2f3f78'), (0.45, '#56508a'), (0.68, '#85628c'), (0.86, '#a97089'), (1, '#c17e85')]
BRASS_DOWNWARDS = [(0, '#ffe0a1'), (0.5, '#d79a5c'), (1, '#a8624a')]
SUN_GLOWS = [
    {'reach_across': 0.62, 'reach_up': 0.55, 'colour': '#ff9f5e', 'strength': 0.8, 'fading': 1.5},
    {'reach_across': 0.34, 'reach_up': 0.26, 'colour': '#ffd890', 'strength': 0.85, 'fading': 1.3},
]
SUN_ACROSS = 0.47
SHADOW = '#12102e'
WINDOW_RIM = '#ffeccb'
# In pixels of the README on GitHub.
SHOWN = 838
MARGIN = 28
CORNER = 10.5
QUALITY = 90


def gradient(stops, down):
    colours = numpy.array([[int(colour[at : at + 2], 16) for at in (1, 3, 5)] for _, colour in stops], float)
    return numpy.stack([numpy.interp(down, [stop for stop, _ in stops], channel) for channel in colours.T], -1)


def rounded(size, inset, corner, finer=4):
    mask = Image.new('L', [side * finer for side in size])
    ImageDraw.Draw(mask).rounded_rectangle([inset * finer] * 2 + [(side - inset) * finer - 1 for side in size], corner * finer, fill=255)
    return mask.reduce(finer)


def tint(picture, colour, mask, strength):
    picture.paste(colour, mask=mask.point(lambda value: round(value * strength)))


class Frame:
    def __init__(self, window_width, window_height):
        margin = round(MARGIN * window_width / (SHOWN - 2 * MARGIN) / 2) * 2
        size = width, height = window_width + 2 * margin, window_height + 2 * margin
        fine = width / SHOWN
        down, across = numpy.mgrid[0:height, 0:width] / numpy.array([height, width]).reshape(2, 1, 1)

        sky = gradient(SKY_DOWNWARDS, down)
        for glow in SUN_GLOWS:
            distance = numpy.hypot((across - SUN_ACROSS) / glow['reach_across'], (down - 1) / glow['reach_up'])
            light = numpy.clip(1 - distance, 0, 1)[..., None] ** glow['fading'] * glow['strength']
            sky += (gradient([(0, glow['colour'])], down) - sky) * light
        picture = Image.fromarray((sky + 0.5).astype(numpy.uint8))

        window = rounded(size, margin, CORNER * fine)
        lower = Image.new('L', size)
        lower.paste(window, (0, round(3 * fine)))
        for blur, strength in ((5, 0.38), (1.2, 0.28)):
            tint(picture, SHADOW, lower.filter(ImageFilter.GaussianBlur(blur * fine)), strength)
        rim = 0.7 * fine
        tint(picture, WINDOW_RIM, rounded(size, margin - rim, CORNER * fine + rim), 0.5)

        outside = rounded(size, 0, CORNER * fine)
        line = 1.1 * fine
        within_line = numpy.array(rounded(size, line, CORNER * fine - line)) / 255
        brass = gradient(BRASS_DOWNWARDS, down)
        coloured = brass + (numpy.array(picture) - brass) * within_line[..., None]

        self.empty = Image.fromarray(numpy.dstack([coloured + 0.5, outside]).astype(numpy.uint8))
        self.place = margin, margin, margin + window_width, margin + window_height
        self.window = window.crop(self.place)

    def around(self, window):
        picture = self.empty.copy()
        picture.paste(window, self.place, self.window)
        return picture


if __name__ == '__main__':
    source, target, width = sys.argv[1:]
    window = Image.open(source).convert('RGB')
    size = int(width), round(int(width) * window.height / window.width / 2) * 2
    Frame(*size).around(window.resize(size, Image.Resampling.LANCZOS)).save(target, quality=QUALITY, method=6)
