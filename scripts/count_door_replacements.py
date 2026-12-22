#!/usr/bin/env python3
"""ドアを置き換えるコマンドと、ドアの真下のブロックを数える（#997）。

Read-only ZIP survey. マップ番号と件数だけを出す。コマンドの文面や座標は出さない。
Usage: python3 -I scripts/count_door_replacements.py /path/to/sample-map

- setblock・fill：ブロック引数がドアの行。絶対座標なら保存地形で真下のブロックを見る。相対座標は unresolved に数える
- clone：絶対座標で、コピー元の保存地形にドアの下半分がある行。コピー先のドアの真下（コピー後）を見る
- template：ドアの下半分を含む構造テンプレート。テンプレートの最下段にあるドアは outside に数える
- macroBlock：ブロック名の全体か一部がマクロ引数の setblock・fill の行。ドアかどうかは判定しない
"""
import collections, gzip, io, re, sys, zipfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import extract_command_blocks as ex
from count_block_read_dependencies import packs
from scan_command_blocks import NBT

AIR = {"minecraft:air", "minecraft:cave_air", "minecraft:void_air", None}
POS = r"(\S+ \S+ \S+)"
DOOR = re.compile(rf"(?:^|\s|/)(setblock|fill) {POS} (?:{POS} )?(?:minecraft:)?\w+_door(?=[\[{{\s]|$)")
MACRO = re.compile(rf"(?:^|\s|\$)(?:setblock {POS}|fill {POS} {POS}) [\w:]*\$\(")
CLONE = re.compile(r"(?:^|\s|/)clone (?:from \S+ )?" + " ".join([r"(-?\d+)"] * 6) + r" (?:to \S+ )?" + " ".join([r"(-?\d+)"] * 3))


def state(entry):
    # 種類の混ざったリストでは、要素が {"": 値} に包まれる
    return ex.normalize_state(entry[""] if isinstance(entry, dict) and set(entry) == {""} else entry)


def worlds(z):
    levels = [n for n in z.namelist() if n == "level.dat" or n.endswith("/level.dat")]
    for level in levels:
        yield z, level[:-len("level.dat")], True
    if levels:
        return
    if "pack.mcmeta" in z.namelist():
        yield z, "", False
        return
    for name in z.namelist():
        if name.lower().endswith(".zip") and "resource" not in name.lower():
            yield from worlds(zipfile.ZipFile(io.BytesIO(z.read(name))))


class Terrain:
    """保存地形。region とチャンクは必要になったときに読む。オーバーワールドだけを見る。"""
    def __init__(self, z, base):
        self.z, self.chunks, self.raw = z, {}, {}
        self.files = {}
        for name in z.namelist():
            m = re.fullmatch(re.escape(base) + r"(?:dimensions/minecraft/overworld/)?region/r\.(-?\d+)\.(-?\d+)\.mca", name)
            if m:
                self.files[int(m[1]), int(m[2])] = name

    def chunk(self, cx, cz):
        key = (cx >> 5, cz >> 5)
        if key not in self.raw and key in self.files:
            self.raw[key] = self.z.read(self.files[key])
        data = self.raw.get(key)
        if (cx, cz) not in self.chunks:
            i = (cx & 31) + (cz & 31) * 32
            off = int.from_bytes(data[i*4:i*4+3], "big") * 4096 if data else 0
            sections = {}
            if off:
                # 1チャンクだけの region に見せて、既存の読み取りを使う
                size = int.from_bytes(data[off:off+4], "big")
                one = (1).to_bytes(3, "big") + b"\1" + bytes(4092) + data[off:off+4+size]
                for raw in ex.iter_chunks(one):
                    root = NBT(raw).root()
                    root = root.get("Level", root)
                    sections = {s.get("Y"): s for s in root.get("sections", root.get("Sections", []))}
            self.chunks[cx, cz] = sections
        return self.chunks[cx, cz]

    def at(self, x, y, z):
        section = self.chunk(x >> 4, z >> 4).get(y >> 4)
        return state(ex.block_at(section, x & 15, y & 15, z & 15)) if section else (None, {})

    def lower_doors(self, box):
        (x0, x1), (y0, y1), (z0, z1) = box
        for cx in range(x0 >> 4, (x1 >> 4) + 1):
            for cz in range(z0 >> 4, (z1 >> 4) + 1):
                for sy, s in self.chunk(cx, cz).items():
                    if not any((state(p)[0] or "").endswith("_door") for p in s.get("block_states", {}).get("palette", [])):
                        continue
                    for y in range(max(y0, sy*16), min(y1, sy*16+15) + 1):
                        for z in range(max(z0, cz*16), min(z1, cz*16+15) + 1):
                            for x in range(max(x0, cx*16), min(x1, cx*16+15) + 1):
                                name, props = state(ex.block_at(s, x & 15, y & 15, z & 15))
                                if (name or "").endswith("_door") and props.get("half") == "lower":
                                    yield x, y, z


def survey(z, base, is_world):
    count = collections.Counter()
    functions = {}
    packs(z, base + "datapacks/" if is_world else "", functions, {})
    commands = [line for lines in functions.values() for line in lines]
    if is_world:
        commands += [block["cmd"] for block in ex.command_blocks(z, base)]
    terrain = Terrain(z, base if is_world else "\0")
    floor = lambda name: "noFloor" if name in AIR else "floor"
    for command in commands:
        if MACRO.search(command):
            count["macroBlock"] += 1
        m = DOOR.search(command)
        if m:
            count[f"{m[1]}"] += 1
            if "half=upper" in command:
                count[f"{m[1]}.upper"] += 1
            elif re.fullmatch(r"-?\d+ -?\d+ -?\d+", m[2]) and m[1] == "setblock":
                x, y, zz = map(int, m[2].split())
                count["setblock.lower." + floor(terrain.at(x, y - 1, zz)[0])] += 1
            else:
                count[f"{m[1]}.lower.unresolved"] += 1
        m = CLONE.search(command)
        if m:
            v = list(map(int, m.groups()))
            box = [tuple(sorted((v[i], v[i + 3]))) for i in range(3)]
            for door in terrain.lower_doors(box):
                below = (door[0], door[1] - 1, door[2])
                if below[1] < box[1][0]:  # 床はコピーされず、コピー先の地形が残る
                    below = tuple(below[i] - box[i][0] + v[6 + i] for i in range(3))
                count["cloneDoor." + floor(terrain.at(*below)[0])] += 1
    for name in z.namelist():
        if not (name.endswith(".nbt") and "/structure" in name):
            continue
        data = z.read(name)
        data = gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data
        if b"_door" not in data:
            continue
        root = NBT(data).root()
        palette = [state(p) for p in root.get("palette") or root["palettes"][0]]
        blocks = {tuple(b["pos"]): palette[b["state"]] for b in root["blocks"]}
        for (x, y, zz), (block, props) in blocks.items():
            if (block or "").endswith("_door") and props.get("half") == "lower":
                count["templateDoor." + ("outside" if y == 0 else floor(blocks.get((x, y - 1, zz), (None,))[0]))] += 1
    return count


def main():
    total = collections.Counter()
    for number, path in enumerate(sorted(Path(sys.argv[1]).glob("*.zip"))):
        with zipfile.ZipFile(path) as archive:
            count = sum((survey(*w) for w in worlds(archive)), collections.Counter())
        total += count
        print(number, dict(sorted(count.items())))
    print("total", dict(sorted(total.items())))


if __name__ == "__main__":
    main()
