#!/usr/bin/env python3
"""Count function-local write→block-test patterns reachable from command blocks (#400).

Read-only ZIP survey. Prints counts only; never publish source lines or map contents.
Conservative: includes disabled packs/command blocks, ignores coordinates and branch
feasibility, and follows literal function/tag calls (not dynamic macro arguments).
Usage: python3 -I scripts/count_block_read_dependencies.py /path/to/sample-map
"""
import io
import json
import re
import sys
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import extract_command_blocks as ex
from dump_commands import function_lines

CALL = re.compile(r"(?:^|\s)function\s+(#?[a-z0-9_.-]+:[a-z0-9_./-]+)")
WRITE = re.compile(r"(?:^|\brun\s+)(?:setblock|fill|clone)\s")
READ = re.compile(r"\b(?:if|unless)\s+blocks?\s")
RESOURCE = re.compile(r"(?:^|/)data/([^/]+)/(functions?|tags/functions?)/(.+)\.(mcfunction|json)$")


def packs(archive, prefix, functions, tags):
    for name in archive.namelist():
        if not name.startswith(prefix):
            continue
        match = RESOURCE.search(name)
        if match:
            namespace, kind, path, extension = match.groups()
            key = f"{namespace}:{path}"
            if extension == "mcfunction" and not kind.startswith("tags/"):
                functions.setdefault(key, []).extend(function_lines(archive.read(name).decode("utf-8-sig", "replace")))
            elif extension == "json" and kind.startswith("tags/"):
                for value in json.loads(archive.read(name)).get("values", []):
                    tags.setdefault("#" + key, []).append(value if isinstance(value, str) else value["id"])
        elif prefix and name.lower().endswith(".zip"):
            with zipfile.ZipFile(io.BytesIO(archive.read(name))) as nested:
                packs(nested, "", functions, tags)


def worlds(archive):
    levels = [n for n in archive.namelist() if n == "level.dat" or n.endswith("/level.dat")]
    for level in levels:
        base = level[:-len("level.dat")]
        functions, tags = {}, {}
        packs(archive, base + "datapacks/", functions, tags)
        yield ex.command_blocks(archive, base), functions, tags
    if levels:
        return
    if "pack.mcmeta" in archive.namelist():
        functions, tags = {}, {}
        packs(archive, "", functions, tags)
        yield [], functions, tags
        return
    for name in archive.namelist():
        if name.lower().endswith(".zip") and "resource" not in name.lower():
            with zipfile.ZipFile(io.BytesIO(archive.read(name))) as nested:
                yield from worlds(nested)


def count(blocks, functions, tags):
    reached = set()
    pending = [target for block in blocks for target in CALL.findall(block["cmd"])]
    while pending:
        target = pending.pop()
        if target in reached:
            continue
        reached.add(target)
        pending.extend(tags.get(target, []))
        pending.extend(call for line in functions.get(target, []) for call in CALL.findall(line))
    affected = set()
    for key, lines in functions.items():
        written = False
        for line in lines:
            if written and READ.search(line):
                affected.add(key)
                break
            written |= bool(WRITE.search(line))
    return {"functions": len(functions), "reachable": len(reached & functions.keys()),
            "write_then_read": len(affected), "reachable_write_then_read": len(affected & reached)}


def main():
    totals = dict.fromkeys(["functions", "reachable", "write_then_read", "reachable_write_then_read"], 0)
    maps = {"write_then_read": 0, "reachable_write_then_read": 0}
    for index, path in enumerate(sorted(Path(sys.argv[1]).glob("*.zip")), 1):
        row = dict.fromkeys(totals, 0)
        with zipfile.ZipFile(path) as archive:
            for blocks, functions, tags in worlds(archive):
                for key, value in count(blocks, functions, tags).items():
                    row[key] += value
        for key, value in row.items():
            totals[key] += value
        for key in maps:
            maps[key] += bool(row[key])
        print(json.dumps({"map": index, **row}))
    print(json.dumps({"totals": totals, "maps": maps}))


if __name__ == "__main__":
    main()
