#!/usr/bin/env python3
"""Generates the four 64x64 vassal skins (one per role) into the resource pack. Stdlib only.

Run once (output is committed):  python3 tools/gen-vassal-textures.py
UV layout = standard humanoid, matching models/entity/throne_vassal.geo.json.
"""
import os
import struct
import zlib

OUT = os.path.join(os.path.dirname(__file__), "..", "packages", "addon", "pack", "resource_pack", "textures", "entity")
W = H = 64

SKIN = (0xC9, 0x9A, 0x74)
SKIN_SHADE = (0xB4, 0x85, 0x60)
EYE = (0x2B, 0x2B, 0x2B)
MOUTH = (0x8A, 0x55, 0x48)
ROLES = {
    # role: (hair/hood, robe, robe trim, trousers)
    "civilian": ((0x4A, 0x32, 0x1E), (0x7A, 0x56, 0x34), (0x5E, 0x40, 0x25), (0x3E, 0x30, 0x24)),
    "builder": ((0xD9, 0xA4, 0x1F), (0xC2, 0x7A, 0x1C), (0x8E, 0x56, 0x12), (0x4D, 0x3B, 0x22)),
    "soldier": ((0x55, 0x55, 0x5E), (0x8A, 0x2B, 0x2B), (0x5E, 0x1B, 0x1B), (0x33, 0x33, 0x3A)),
    "guard": ((0x8F, 0x9B, 0xAA), (0x3D, 0x5A, 0x80), (0x28, 0x3E, 0x5C), (0x2A, 0x2F, 0x38)),
}


def png(pixels):
    raw = b"".join(b"\x00" + bytes(c for px in pixels[y * W:(y + 1) * W] for c in px) for y in range(H))

    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw, 9))
        + chunk(b"IEND", b"")
    )


def render(hair, robe, trim, trousers):
    px = [(0, 0, 0, 0)] * (W * H)

    def rect(x, y, w, h, c):
        for yy in range(y, y + h):
            for xx in range(x, x + w):
                px[yy * W + xx] = (*c, 255)

    def box(u, v, w, h, d, side, top, bottom):
        # standard cuboid unwrap: top/bottom (w x d), then right/front/left/back (d, w, d, w) x h
        rect(u + d, v, w, d, top)
        rect(u + d + w, v, w, d, bottom)
        rect(u, v + d, d, h, side)
        rect(u + d, v + d, w, h, side)
        rect(u + d + w, v + d, d, h, side)
        rect(u + 2 * d + w, v + d, w, h, side)

    # head (8x8x8 at 0,0): skin, hair on top/back/sides
    box(0, 0, 8, 8, 8, SKIN, hair, SKIN_SHADE)
    rect(8, 8, 8, 2, hair)  # fringe on the front face
    rect(0, 8, 8, 3, hair)  # right side
    rect(16, 8, 8, 3, hair)  # left side
    rect(24, 8, 8, 8, hair)  # back of the head
    rect(10, 11, 2, 1, EYE)  # eyes (front face is x 8..15, y 8..15)
    rect(13, 11, 2, 1, EYE)
    rect(11, 14, 2, 1, MOUTH)
    # body (8x12x4 at 16,16): robe + a belt
    box(16, 16, 8, 12, 4, robe, trim, trim)
    rect(20, 26, 8, 1, trim)
    rect(32, 26, 8, 1, trim)
    # arms (4x12x4 at 40,16): sleeves with bare hands
    box(40, 16, 4, 12, 4, robe, trim, trim)
    for x in (40, 44, 48, 52):
        rect(x, 29, 4, 3, SKIN)
    # legs (4x12x4 at 0,16)
    box(0, 16, 4, 12, 4, trousers, trousers, trousers)
    for x in (0, 4, 8, 12):
        rect(x, 30, 4, 2, trim)  # boots
    return px


def main():
    os.makedirs(OUT, exist_ok=True)
    for role, colors in ROLES.items():
        path = os.path.join(OUT, f"throne_vassal_{role}.png")
        with open(path, "wb") as f:
            f.write(png(render(*colors)))
        print("wrote", os.path.normpath(path))


if __name__ == "__main__":
    main()
