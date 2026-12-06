#!/usr/bin/env python3
"""One-shot BDS world preparation (run by the `bds-init` compose service before BDS starts).

1. Writes worlds/<LEVEL>/world_behavior_packs.json (and world_resource_packs.json when RESOURCE_PACK_ID is set)
   so the add-on is enabled for the world and offered to clients.
2. Turns on the "Beta APIs" experiment in worlds/<LEVEL>/level.dat. @minecraft/server-net and
   @minecraft/server-admin are still beta modules, and BDS refuses to load a pack that depends
   on them unless the world has that experiment.

Idempotent. If level.dat does not exist yet (first ever boot), step 2 is skipped: BDS creates the
world on first start, and the next `docker compose up` patches it (then BDS restarts once).
"""
import json
import os
import shutil
import struct
import sys

LEVEL = os.environ.get("LEVEL", "throne")
PACK_ID = os.environ["PACK_ID"]
PACK_VERSION = json.loads(os.environ.get("PACK_VERSION", "[0,1,0]"))
RESOURCE_PACK_ID = os.environ.get("RESOURCE_PACK_ID")
WORLD = os.path.join("/data/worlds", LEVEL)

# ---------------------------------------------------------------------------
# Minimal little-endian NBT codec (Bedrock). Values keep their tag type: (tag, value).
# ---------------------------------------------------------------------------
END, BYTE, SHORT, INT, LONG, FLOAT, DOUBLE, BYTE_ARRAY, STRING, LIST, COMPOUND, INT_ARRAY, LONG_ARRAY = range(13)


class Reader:
    def __init__(self, data):
        self.d, self.i = data, 0

    def take(self, n):
        b = self.d[self.i:self.i + n]
        if len(b) != n:
            raise ValueError("truncated NBT")
        self.i += n
        return b

    def unpack(self, fmt):
        return struct.unpack("<" + fmt, self.take(struct.calcsize("<" + fmt)))[0]

    def string(self):
        return self.take(self.unpack("H")).decode("utf-8")

    def payload(self, tag):
        if tag == BYTE: return self.unpack("b")
        if tag == SHORT: return self.unpack("h")
        if tag == INT: return self.unpack("i")
        if tag == LONG: return self.unpack("q")
        if tag == FLOAT: return self.take(4)  # keep raw bytes: exact round-trip
        if tag == DOUBLE: return self.take(8)
        if tag == BYTE_ARRAY: return self.take(self.unpack("i"))
        if tag == STRING: return self.string()
        if tag == LIST:
            et, n = self.unpack("b"), self.unpack("i")
            return (et, [self.payload(et) for _ in range(n)])
        if tag == COMPOUND:
            out = {}
            while True:
                t = self.unpack("b")
                if t == END:
                    return out
                name = self.string()
                out[name] = (t, self.payload(t))
        if tag == INT_ARRAY:
            n = self.unpack("i")
            return list(struct.unpack("<%di" % n, self.take(4 * n)))
        if tag == LONG_ARRAY:
            n = self.unpack("i")
            return list(struct.unpack("<%dq" % n, self.take(8 * n)))
        raise ValueError("unknown tag %d" % tag)


def w_string(s):
    b = s.encode("utf-8")
    return struct.pack("<H", len(b)) + b


def w_payload(tag, v):
    if tag == BYTE: return struct.pack("<b", v)
    if tag == SHORT: return struct.pack("<h", v)
    if tag == INT: return struct.pack("<i", v)
    if tag == LONG: return struct.pack("<q", v)
    if tag in (FLOAT, DOUBLE): return v
    if tag == BYTE_ARRAY: return struct.pack("<i", len(v)) + v
    if tag == STRING: return w_string(v)
    if tag == LIST:
        et, items = v
        return struct.pack("<bi", et, len(items)) + b"".join(w_payload(et, x) for x in items)
    if tag == COMPOUND:
        out = b""
        for name, (t, val) in v.items():
            out += struct.pack("<b", t) + w_string(name) + w_payload(t, val)
        return out + b"\x00"
    if tag == INT_ARRAY: return struct.pack("<i", len(v)) + struct.pack("<%di" % len(v), *v)
    if tag == LONG_ARRAY: return struct.pack("<i", len(v)) + struct.pack("<%dq" % len(v), *v)
    raise ValueError("unknown tag %d" % tag)


def enable_beta_apis(level_dat):
    raw = open(level_dat, "rb").read()
    version, length = struct.unpack("<ii", raw[:8])
    body = raw[8:]
    if length != len(body):
        raise ValueError("level.dat header length mismatch (%d != %d)" % (length, len(body)))
    r = Reader(body)
    root_tag = r.unpack("b")
    if root_tag != COMPOUND:
        raise ValueError("level.dat root is not a compound")
    root_name = r.string()
    root = r.payload(COMPOUND)

    exp_tag, exp = root.get("experiments", (COMPOUND, {}))
    wanted = {"gametest": 1, "experiments_ever_used": 1, "saved_with_toggled_experiments": 1}
    if all(exp.get(k) == (BYTE, v) for k, v in wanted.items()):
        print("Beta APIs experiment already enabled")
        return
    for k, v in wanted.items():
        exp[k] = (BYTE, v)
    root["experiments"] = (COMPOUND, exp)

    new_body = struct.pack("<b", COMPOUND) + w_string(root_name) + w_payload(COMPOUND, root)
    shutil.copy2(level_dat, level_dat + ".bak")
    with open(level_dat, "wb") as f:
        f.write(struct.pack("<ii", version, len(new_body)) + new_body)
    print("Enabled Beta APIs experiment in", level_dat, "(backup: level.dat.bak)")


def main():
    os.makedirs(WORLD, exist_ok=True)
    with open(os.path.join(WORLD, "world_behavior_packs.json"), "w") as f:
        json.dump([{"pack_id": PACK_ID, "version": PACK_VERSION}], f)
    print("Wrote world_behavior_packs.json for", PACK_ID)
    if RESOURCE_PACK_ID:
        with open(os.path.join(WORLD, "world_resource_packs.json"), "w") as f:
            json.dump([{"pack_id": RESOURCE_PACK_ID, "version": PACK_VERSION}], f)
        print("Wrote world_resource_packs.json for", RESOURCE_PACK_ID)

    level_dat = os.path.join(WORLD, "level.dat")
    if os.path.exists(level_dat):
        enable_beta_apis(level_dat)
    else:
        print("level.dat not created yet: Beta APIs will be enabled on the next `docker compose up`")

    for root, dirs, files in os.walk("/data/worlds"):
        for n in dirs + files:
            os.chown(os.path.join(root, n), 1000, 1000)
    os.chown("/data/worlds", 1000, 1000)


if __name__ == "__main__":
    sys.exit(main())
