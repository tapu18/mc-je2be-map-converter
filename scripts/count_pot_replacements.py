#!/usr/bin/env python3
"""飾り壺と、それを置き換え得るコマンドブロックを数える（#1217）。

Read-only ZIP survey. マップ番号と件数だけを出す。コマンドの文面や座標は出さない。
Usage: python3 -I scripts/count_pot_replacements.py /path/to/worlds

- pot・pot.item・pot.loot：保存地形の飾り壺と、そのうち item・LootTable を持つもの
- template.pot：飾り壺を含む構造テンプレートの壺の数
- potCommand：飾り壺を名指すコマンドブロックと関数の行
- cb.write：setblock・fill・clone・place template のコマンドブロック（destroy も含む）
- cb.hit：そのうち、絶対座標か、位置を変えない相対座標の範囲（clone は書き込み先と move の元）に保存地形の壺があるもの
- cb.unresolved：範囲を静的に決められないもの（execute の at・positioned などの後の相対座標、^、place template）
- templateCommand・loadBlock：place template を含むコマンドブロックと関数の行、LOAD モードのストラクチャーブロック
- *.hit・*.miss・*.unresolved：その範囲（テンプレートの大きさから求める）に保存地形の壺があるか。回転・反転は向きを問わず
  広めに見る。相対座標、マクロ、見つからないテンプレートは unresolved
"""
import collections, gzip, re, sys, zipfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import extract_command_blocks as ex
from count_block_read_dependencies import packs
from count_door_replacements import worlds
from scan_command_blocks import NBT

WRITE = re.compile(r"(?:^/?|\srun )(setblock|fill|clone|place template) (.*)$")
MOVES = re.compile(r"\b(?:positioned|at|align|in|anchored|rotated|facing) ")


def dimension(rel):
    """region の置き場所から次元の ID を求める。26.x の dimensions/minecraft/overworld にも対応。"""
    folder = rel.rsplit("region/", 1)[0].rstrip("/")
    m = re.fullmatch(r"dimensions/([^/]+)/(.+)", folder)
    return f"{m[1]}:{m[2]}" if m else {"": "minecraft:overworld", "DIM-1": "minecraft:the_nether", "DIM1": "minecraft:the_end"}.get(folder, folder)


def qualified(id):
    return id if ":" in id else "minecraft:" + id


def pots(z, base):
    for name in z.namelist():
        if not name.startswith(base) or not name.endswith(".mca") or "region/" not in name[len(base):]:
            continue
        for raw in ex.iter_chunks(z.read(name)):
            if b"decorated_pot" not in raw:
                continue
            root = NBT(raw).root()
            root = root.get("Level", root)
            for e in root.get("block_entities", root.get("TileEntities", [])):
                if e.get("id") == "minecraft:decorated_pot":
                    yield dimension(name[len(base):]), (e["x"], e["y"], e["z"]), e


def load_blocks(z, base):
    for name in z.namelist():
        if name.startswith(base) and name.endswith(".mca") and "region/" in name[len(base):]:
            for raw in ex.iter_chunks(z.read(name)):
                if b"structure_block" in raw:
                    root = NBT(raw).root()
                    root = root.get("Level", root)
                    for e in root.get("block_entities", root.get("TileEntities", [])):
                        if e.get("id") == "minecraft:structure_block" and e.get("mode") == "LOAD":
                            yield dimension(name[len(base):]), e


def templates(z, base):
    """構造テンプレートの ID と、展開した NBT。"""
    for name in z.namelist():
        m = re.search(r"(?:^|/)(?:data|generated)/([^/]+)/structures?/(.+)\.nbt$", name)
        if name.startswith(base) and m:
            data = z.read(name)
            yield f"{m[1]}:{m[2]}", NBT(gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data).root()


def template_hit(found, dim, origin, size):
    # 回転・反転しても、原点から長い辺の範囲に収まる
    reach = max(size[0], size[2]) - 1
    return any(d == dim and abs(at[0] - origin[0]) <= reach and 0 <= at[1] - origin[1] < size[1] and abs(at[2] - origin[2]) <= reach
               for d, at, _ in found)


def boxes(command, pos):
    """書き込む範囲の一覧。決められなければ None。"""
    m = WRITE.search(command)
    op, rest = m[1], m[2].split()
    if op == "place template":
        return None
    need = {"setblock": 3, "fill": 6, "clone": 9}[op]
    before = command[:m.start(1)]
    if re.search(r"\bin ", before) or MOVES.search(before) and any(token[0] in "~^" for token in rest[:need]):
        return None
    values = []
    for i, token in enumerate(rest[:need]):
        t = re.fullmatch(r"(~?)(-?\d*\.?\d*)", token)
        if not t or not token:
            return None
        values.append(int((pos[i % 3] if t[1] else 0) + float(t[2] or 0) // 1))
    if len(values) < need:
        return None
    a, b = values[:3], values[3:6] if need > 3 else values[:3]
    box = [tuple(sorted(p)) for p in zip(a, b)]
    if op != "clone":
        return [box]
    written = [[(values[6 + i], values[6 + i] + box[i][1] - box[i][0]) for i in range(3)]]
    return written + ([box] if "move" in rest[9:] else [])


def survey(z, base, is_world):
    count = collections.Counter()
    functions = {}
    packs(z, base + "datapacks/" if is_world else "", functions, {})
    lines = [line for body in functions.values() for line in body]
    if is_world:
        found = list(pots(z, base))
        for _, _, e in found:
            count["pot"] += 1
            count["pot.item"] += "item" in e
            count["pot.loot"] += "LootTable" in e
        for block in ex.command_blocks(z, base):
            command = block["cmd"].strip()
            lines.append(command)
            m = WRITE.search(command)
            if not m:
                continue
            count["cb.write"] += 1
            count["cb.write." + m[1].split()[0]] += 1
            here = dimension("region/" if block["dim"] == "overworld" else block["dim"] + "/region/")
            area = boxes(command, block["pos"])
            if area is None:
                count["cb.unresolved"] += 1
            elif any(dim == here and all(lo <= v <= hi for v, (lo, hi) in zip(at, box)) for dim, at, _ in found for box in area):
                count["cb.hit"] += 1
        sizes = {id: root["size"] for id, root in templates(z, base)}
        for dim, e in load_blocks(z, base):
            size = sizes.get(qualified(e.get("name", "")))
            origin = [e["x"] + e["posX"], e["y"] + e["posY"], e["z"] + e["posZ"]]
            count["loadBlock"] += 1
            count["loadBlock." + ("unresolved" if size is None else "hit" if template_hit(found, dim, origin, size) else "miss")] += 1
        for line in lines:
            if "place template " not in line:
                continue
            count["templateCommand"] += 1
            m = re.search(r"^(.*?)place template (\S+) (-?\d+) (-?\d+) (-?\d+)(?:\s|$)", line)
            moved = re.findall(r"\bin (\S+) ", m[1]) if m else []
            # 関数は既定の次元（オーバーワールド）で動くとみなす
            dim = qualified(moved[-1]) if moved else "minecraft:overworld"
            size = sizes.get(qualified(m[2])) if m else None
            count["templateCommand." + ("unresolved" if size is None else "hit" if template_hit(found, dim, list(map(int, m.groups()[2:])), size) else "miss")] += 1
    count["potCommand"] += sum("decorated_pot" in line for line in lines)
    for _, root in templates(z, base):
        palette = (root.get("palettes") or [root.get("palette")])[0]
        indexes = {i for i, p in enumerate(palette) if ex.normalize_state(p)[0] == "minecraft:decorated_pot"}
        count["template.pot"] += sum(b["state"] in indexes for b in root["blocks"])
    return count


def main():
    total = collections.Counter()
    for number, path in enumerate(sorted(Path(sys.argv[1]).glob("*.zip"))):
        with zipfile.ZipFile(path) as archive:
            count = sum((survey(*w) for w in worlds(archive)), collections.Counter())
        total += count
        print(number, dict(sorted(count.items())), flush=True)
    print("total", dict(sorted(total.items())))


if __name__ == "__main__":
    main()
