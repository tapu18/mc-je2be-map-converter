#!/usr/bin/env python3
"""データパック関数内のJava専用機能の使用行数をマップごとに数える。

Usage:
    python3 scripts/datapack_features.py [worlds ...]

各行を features.JAVA_ONLY の正規表現で判定する粗い集計。
ワールド内の datapacks/（ZIP形式のパックを含む）と、ワールドなしのデータパック単体ZIPが対象。
ワールドの版が読む行だけを数える（選び方は dump_commands.py と同じ。Node が必要）。
"""
import collections, io, sys, zipfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from features import java_only_features
from dump_commands import data_version, datapack_files, function_lines
from extract_command_blocks import fixname


def report(z, prefix, dv, label):
    c = collections.Counter(); total = 0
    for archive, _pf, source, name in datapack_files(z, prefix, dv):
        if source != "fn":
            continue
        for ln in function_lines(archive.read(name).decode("utf-8", "replace")):
            total += 1
            c.update(java_only_features(ln))
    if total:
        print(f"{fixname(label)}: 実行行={total} ", " ".join(f"{k}:{v}" for k, v in c.most_common()))


def scan(z, label):
    names = z.namelist()
    levels = [n for n in names if n == "level.dat" or n.endswith("/level.dat")]
    for lv in levels:
        base = lv[:-len("level.dat")]
        report(z, base + "datapacks/", data_version(z, base), label)
    if levels:
        return
    if "pack.mcmeta" in names and any(n.startswith("data/") for n in names):
        report(z, "", None, label)
        return
    for n in names:
        if n.lower().endswith(".zip") and "resource" not in n.lower():
            with zipfile.ZipFile(io.BytesIO(z.read(n))) as ch:
                scan(ch, label)


def main():
    for src in map(Path, sys.argv[1:] or ["worlds"]):
        for p in (sorted(src.glob("*.zip")) if src.is_dir() else [src]):
            with zipfile.ZipFile(p) as a:
                scan(a, p.name)


if __name__ == "__main__":
    main()
