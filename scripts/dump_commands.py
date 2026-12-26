#!/usr/bin/env python3
"""配布マップのコマンド（コマンドブロックと関数の実行行）を JSON Lines で出す（#13 のパース成功率の集計用）。

出力にはコマンドの文面が含まれる。権利上、リポジトリや Issue に載せず、スクラッチ領域にだけ置くこと。
集計（tools/parse-corpus.ts）は件数と失敗の分類だけを出す。

Usage:
    python3 -I scripts/dump_commands.py [sample-map ...] [--definitions <scratch>/definitions.jsonl] > <scratch>/commands.jsonl

--definitions は predicate・進捗の原文 JSON を別のローカルファイルに抽出する。公開しないこと。

各行: {"map": 連番, "dataVersion": int|null, "packFormat": int|null, "source": "cb"|"fn", "cmd": str}
関数の行は、行末の `\\` による継続（1.20.2 以降）をつないでから出す。マクロ行（`$` で始まる）もそのまま出す。
パックは、ワールドの版で有効な overlays を重ね、その版が読むディレクトリ（functions か function など）だけを数える。
規則は変換器の読み込みを使う（tools/select-pack-files.ts、Node が必要）。版が決まらなければ overlays は重ねない。
"""
import argparse, gzip, io, json, subprocess, sys, zipfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
import extract_command_blocks as ex
from scan_command_blocks import NBT


def function_lines(text):
    out, cur = [], None
    for raw in text.splitlines():
        line = raw.strip()
        if cur is not None:
            # 継続行：前の行に、先頭の空白を除いてつなぐ
            line = cur + line
            cur = None
        if line.endswith("\\") and not line.startswith("#"):
            cur = line[:-1]
            continue
        if line and not line.startswith("#"):
            out.append(line)
    if cur:
        out.append(cur)
    return out


def pack_format(z, prefix):
    try:
        pack = json.loads(z.read(prefix + "pack.mcmeta").decode("utf-8-sig")).get("pack", {})
        def version(value, missing_minor=None):
            if type(value) is int and value >= 0:
                return [value, missing_minor if missing_minor is not None else 0]
            if isinstance(value, list) and (len(value) == 2 or (len(value) == 1 and missing_minor is not None)) and all(type(x) is int and x >= 0 for x in value):
                return [value[0], value[1] if len(value) == 2 else missing_minor]
            return None
        if "min_format" in pack or "max_format" in pack:
            lo, hi = version(pack.get("min_format"), 0), version(pack.get("max_format"), 2147483647)
        elif "supported_formats" in pack:
            supported = pack["supported_formats"]
            if isinstance(supported, list) and len(supported) == 2:
                lo, hi = version(supported[0]), version(supported[1])
            elif isinstance(supported, dict):
                lo, hi = version(supported.get("min_inclusive")), version(supported.get("max_inclusive"))
            else:
                lo = hi = version(supported)
        else:
            lo = hi = version(pack.get("pack_format"))
        return {"min": lo, "max": hi} if lo is not None and hi is not None and lo <= hi else None
    except Exception:
        return None


class PackFileSelector:
    """変換器の規則（tools/select-pack-files.ts）で、版が読むファイルを選ぶ。Node は1回だけ起動する"""

    def __init__(self):
        self.process = None

    def select(self, dv, mcmeta, names):
        if self.process is None:
            script = Path(__file__).resolve().parent.parent / "tools" / "select-pack-files.ts"
            self.process = subprocess.Popen(["node", str(script)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, encoding="utf8")
        self.process.stdin.write(json.dumps({"dataVersion": dv, "mcmeta": mcmeta, "names": names}) + "\n")
        self.process.stdin.flush()
        line = self.process.stdout.readline()
        if not line:
            raise RuntimeError("select-pack-files.ts exited")
        return json.loads(line)


selector = PackFileSelector()


def pack_files(z, pack, names, dv):
    """1つのパックのうち版が読むファイルを (ZIP, pack_format, 種類, ZIP内の名前) で返す。names は pack からの相対"""
    mcmeta = z.read(pack + "pack.mcmeta").decode("utf-8", "replace") if "pack.mcmeta" in names else None
    pf = pack_format(z, pack)
    for file in selector.select(dv, mcmeta, names):
        yield z, pf, file["source"], pack + file["name"]


def datapack_files(z, prefix, dv):
    """prefix 配下のデータパック（ZIP のデータパックの中も）を順に読む。prefix が空なら z 全体が1つのパック"""
    if not prefix:
        yield from pack_files(z, "", z.namelist(), dv)
        return
    folders, archives = {}, []
    for name in z.namelist():
        if not name.startswith(prefix):
            continue
        folder, slash, path = name[len(prefix):].partition("/")
        if name.lower().endswith(".zip"):
            archives.append(name)
        elif slash and path:
            folders.setdefault(prefix + folder + "/", []).append(path)
    for pack, names in folders.items():
        yield from pack_files(z, pack, names, dv)
    for name in archives:
        try:
            nested = zipfile.ZipFile(io.BytesIO(z.read(name)))
        except Exception as err:
            print(f"warn: {err}", file=sys.stderr)
            continue
        with nested:
            yield from pack_files(nested, "", nested.namelist(), dv)


def scan_datapacks(z, prefix, dv, emit, emit_definition):
    for archive, pf, source, name in datapack_files(z, prefix, dv):
        if source == "fn":
            for line in function_lines(archive.read(name).decode("utf-8", "replace")):
                emit({"dataVersion": dv, "packFormatRange": pf, "source": "fn", "cmd": line})
        elif emit_definition:
            try:
                raw = json.loads(archive.read(name).decode("utf-8-sig"))
            except (ValueError, UnicodeError):
                raw = None
            emit_definition({"dataVersion": dv, "packFormatRange": pf, "source": source, "definition": raw})


def data_version(z, base):
    try:
        root = NBT(gzip.decompress(z.read(base + "level.dat"))).root()
        return root.get("Data", {}).get("DataVersion")
    except Exception as err:
        print(f"warn: level.dat: {err}", file=sys.stderr)
        return None


def scan(z, emit, emit_definition=None):
    names = z.namelist()
    levels = [n for n in names if n == "level.dat" or n.endswith("/level.dat")]
    for lv in levels:
        base = lv[:-len("level.dat")]
        dv = data_version(z, base)
        for c in ex.command_blocks(z, base):
            if c["cmd"].strip():
                emit({"dataVersion": dv, "packFormatRange": None, "source": "cb", "cmd": c["cmd"]})
        scan_datapacks(z, base + "datapacks/", dv, emit, emit_definition)
    if levels:
        return
    if "pack.mcmeta" in names and any(n.startswith("data/") for n in names):
        scan_datapacks(z, "", None, emit, emit_definition)
        return
    for n in names:
        if n.lower().endswith(".zip") and "resource" not in n.lower():
            try:
                with zipfile.ZipFile(io.BytesIO(z.read(n))) as c:
                    scan(c, emit, emit_definition)
            except Exception as err:
                print(f"warn: {err}", file=sys.stderr)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("inputs", nargs="*", default=["sample-map"])
    parser.add_argument("--definitions", help="private JSONL output for predicate/advancement definitions")
    args = parser.parse_args()
    inputs = args.inputs
    definitions = open(args.definitions, "x", encoding="utf8") if args.definitions else None
    paths = []
    for src in map(Path, inputs):
        paths += sorted(src.glob("*.zip")) if src.is_dir() else [src]
    for i, p in enumerate(paths):
        with zipfile.ZipFile(p) as a:
            scan(a, lambda rec: print(json.dumps({"map": i, **rec}, ensure_ascii=False)),
                 (lambda rec: print(json.dumps({"map": i, **rec}, ensure_ascii=False), file=definitions)) if definitions else None)
    if definitions:
        definitions.close()


if __name__ == "__main__":
    main()
