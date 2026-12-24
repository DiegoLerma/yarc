import io
import struct
import sys

import numpy
from PIL import Image

from frame import QUALITY, Frame

BLOCK = 16
UNSEEN = 2


def chunk(name, data):
    return name + struct.pack('<I', len(data)) + data + b'\0' * (len(data) % 2)


def three_bytes(*numbers):
    return b''.join(number.to_bytes(3, 'little') for number in numbers)


def per_block(pixels):
    rows, columns = (-(-side // BLOCK) for side in pixels.shape)
    padded = numpy.zeros((rows * BLOCK, columns * BLOCK), pixels.dtype)
    padded[: pixels.shape[0], : pixels.shape[1]] = pixels
    return padded.reshape(rows, BLOCK, columns, BLOCK).max(axis=(1, 3))


def per_pixel(blocks, shape):
    return blocks.repeat(BLOCK, axis=0).repeat(BLOCK, axis=1)[: shape[0], : shape[1]]


def with_neighbours(blocks):
    wide = numpy.pad(blocks, 1)
    return numpy.maximum.reduce([wide[1 + down : wide.shape[0] - 1 + down, 1 + right : wide.shape[1] - 1 + right] for down in (-1, 0, 1) for right in (-1, 0, 1)])


def saved(picture, quality):
    file = io.BytesIO()
    picture.save(file, 'WEBP', quality=quality, method=4)
    data = file.getvalue()[12:]
    return data[18:] if data.startswith(b'VP8X') else data


def encoded(picture, quality):
    # The codec smooths over the edges of blocks, so what can't be seen beside a changed one needs the right colour too.
    # libwebp gives it any colour it likes when it knows, so the colours and what can be seen of them are written apart.
    visible = Image.merge('RGBA', [picture.getchannel('A')] * 4)
    shape = saved(visible, quality)
    return shape[: shape.index(b'VP8 ')] + saved(picture.convert('RGB'), quality)


# libwebp's own animations skip what hardly differs from the frame before, so what changes slowly never arrives and leaves streaks.
def draw_changes(source, width, height, quality):
    frame = Frame(width, height)
    in_window = numpy.array(frame.window) > 0
    for number, raw in enumerate(iter(lambda: source.read(width * height * 3), b'')):
        whole = frame.around(Image.frombytes('RGB', (width, height), raw))
        picture = numpy.array(whole.crop(frame.place))
        if number == 0:
            sent = picture.copy()
            rough = numpy.zeros_like(per_block(in_window))
            yield 0, 0, *whole.size, encoded(whole, QUALITY)
            continue
        differs = numpy.abs(picture[..., :3].astype(numpy.int16) - sent[..., :3]).max(axis=2)
        blocks = per_block(differs) > UNSEEN
        rests = not blocks.any()
        blocks, rough = (rough, blocks) if rests else (blocks, rough | blocks)
        if not blocks.any():
            yield None
            continue
        changed = per_pixel(blocks, differs.shape) & in_window
        sent[changed] = picture[changed]
        picture[..., 3] = changed * 255
        picture[~per_pixel(with_neighbours(blocks), differs.shape)] = 0
        rows, columns = (numpy.flatnonzero(blocks.any(axis=axis)) * BLOCK for axis in (1, 0))
        part = Image.fromarray(picture[rows[0] : rows[-1] + BLOCK, columns[0] : columns[-1] + BLOCK])
        yield frame.place[0] + columns[0], frame.place[1] + rows[0], *part.size, encoded(part, QUALITY if rests else quality)


def animation(source, window_width, window_height, rate, quality):
    parts = []
    for number, part in enumerate(draw_changes(source, window_width, window_height, quality)):
        if part:
            parts.append((number, part))
    if not parts:
        sys.exit('webp.py got no frames, so there is nothing to write')
    starts = [number for number, _ in parts] + [number + 1]
    chunks = b''
    for (start, (left, top, width, height, data)), end in zip(parts, starts[1:]):
        duration = round(end * 1000 / rate) - round(start * 1000 / rate)
        place = three_bytes(int(left) // 2, int(top) // 2, width - 1, height - 1, duration)
        chunks += chunk(b'ANMF', place + b'\0' + data)
    _, (_, _, width, height, _) = parts[0]
    head = chunk(b'VP8X', b'\x12\0\0\0' + three_bytes(width - 1, height - 1)) + chunk(b'ANIM', b'\0' * 6)
    return chunk(b'RIFF', b'WEBP' + head + chunks)


if __name__ == '__main__':
    file, *numbers = sys.argv[1:]
    made = animation(sys.stdin.buffer, *map(int, numbers))
    with open(file, 'wb') as target:
        target.write(made)
