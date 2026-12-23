#!/usr/bin/env python3
"""ボタン・松明・雪・レールを置くコマンドと、向きに応じた支えのブロックを数える（#1235）。

Read-only ZIP survey. マップ番号と件数だけを出す。コマンドの文面や座標は出さない。
Usage: python3 -I scripts/count_unsupported_placements.py /path/to/sample-map [--details]

- 絶対座標の行は、保存地形（オーバーワールドだけ）で支えの位置のブロックを見る。空気なら noSupport、上下どちらかだけのハーフブロックなら slab、
  チャンクがなければ unsaved。コマンドの実行時に支えがあるかは、noSupport と slab の行の前後を読んで確かめる
- 相対座標・マクロの行は unresolved に数える
- --details は、支えを保存地形で確かめられない行の文面と、支えのブロック名を出す。公開しないこと
"""
import collections, re, sys, zipfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import extract_command_blocks as ex
from count_block_read_dependencies import packs
from count_door_replacements import AIR, POS, Terrain, worlds

KIND = r"\w+_button|(?:soul_|copper_)?(?:wall_)?torch|redstone_(?:wall_)?torch|snow|(?:powered_|detector_|activator_)?rail"
PLACE = re.compile(rf"(?:^|\s|/|\$)(setblock|fill) {POS} (?:{POS} )?(?:minecraft:)?({KIND})(\[[^\]]*\])?(?=[{{\s]|$)")
BEHIND = {"north": (0, 0, 1), "south": (0, 0, -1), "east": (-1, 0, 0), "west": (1, 0, 0)}


def support(block, states):
    """支えのブロックへの向き。状態を省いたボタンは Java の既定値（壁向き・北）になる。"""
    if block.endswith("_button"):
        face = states.get("face", "wall")
        if face != "wall":
            return face, (0, -1 if face == "floor" else 1, 0)
    elif "wall_torch" not in block:
        return "floor", (0, -1, 0)
    return "wall", BEHIND[states.get("facing", "north")]


def survey(z, base, is_world, details):
    count = collections.Counter()
    functions = {}
    packs(z, base + "datapacks/" if is_world else "", functions, {})
    commands = [(str(name), line) for name, lines in functions.items() for line in lines]
    if is_world:
        commands += [("command block", block["cmd"]) for block in ex.command_blocks(z, base)]
    terrain = Terrain(z, base if is_world else "\0")
    for source, command in commands:
        for m in PLACE.finditer(command):
            verb, start, end, block, raw = m.groups()
            states = dict(p.strip().split("=", 1) for p in (raw or "[]")[1:-1].split(",") if "=" in p)
            kind = "button" if block.endswith("_button") else block
            face, (dx, dy, dz) = support(block, states)
            names = []
            if not re.fullmatch(r"(-?\d+ ?){3}", start) or (end and end != start):
                result = "unresolved"
            else:
                x, y, zz = map(int, start.split())
                name, props = terrain.at(x + dx, y + dy, zz + dz)
                names = [name, terrain.at(x, y, zz)[0]]
                result = "unsaved" if name is None else "noSupport" if name in AIR else "slab" if props.get("type", "double") != "double" and name.endswith("_slab") else "support"
            count[f"{verb}.{kind}.{face}.{result}"] += 1
            if details:
                print(result, names, source, command, sep="\t")
    return count


def main():
    details = "--details" in sys.argv[2:]
    total, maps = collections.Counter(), collections.Counter()
    for number, path in enumerate(sorted(Path(sys.argv[1]).glob("*.zip"))):
        with zipfile.ZipFile(path) as archive:
            count = sum((survey(*w, details) for w in worlds(archive)), collections.Counter())
        total += count
        maps.update(count.keys())
        print(number, dict(sorted(count.items())))
    print("total", {key: f"{n} ({maps[key]} maps)" for key, n in sorted(total.items())})


if __name__ == "__main__":
    main()
