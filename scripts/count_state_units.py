#!/usr/bin/env python3
"""Read-only #391 survey: aggregate counts only, never emit map commands or IDs.

Usage: python3 -I scripts/count_state_units.py /path/to/sample-map
Includes saved objectives/storage and literal names in commands (even disabled packs).
Dynamic macro IDs are counted separately; these are not a bound on runtime growth.
"""
import gzip
import io
import json
import re
import sys
import zipfile
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
from dump_commands import scan
from scan_command_blocks import NBT


def saved(z, objectives, storage):
    for name in z.namelist():
        if name.endswith('/scoreboard.dat'):
            data = NBT(gzip.decompress(z.read(name))).root()['data']
            objectives.update(x['Name'] for x in data.get('Objectives', []))
        if re.search(r'(?:^|/)command_storage_[^/]+\.dat$', name):
            namespace = name.rsplit('/', 1)[-1][len('command_storage_'):-4]
            data = NBT(gzip.decompress(z.read(name))).root()['data']
            storage.update(namespace + ':' + key for key in data.get('contents', {}))
        # World archives can be nested inside distribution archives.
        if name.lower().endswith('.zip') and 'resource' not in name.lower():
            with zipfile.ZipFile(io.BytesIO(z.read(name))) as nested:
                saved(nested, objectives, storage)


def survey(path, number):
    objectives, storage, added, used = set(), set(), set(), set()
    dynamic = {'objective': set(), 'storage': set()}
    commands = 0

    def command(rec):
        nonlocal commands
        commands += 1
        # Conservative lexical inventory, including embedded command strings.
        for kind, pattern, target in [
            ('objective', r'\bscoreboard\s+objectives\s+add\s+([^\s]+)', added),
            ('storage', r'(?:(?:\bdata\s+(?:get|merge|remove|modify))|(?:\bstore\s+(?:result|success))|(?:\b(?:if|unless)\s+data)|(?:\b(?:from|with)))\s+storage\s+([^\s]+)', used),
        ]:
            for value in re.findall(pattern, rec['cmd']):
                if '$(' in value:
                    dynamic[kind].add(value)
                elif kind == 'objective' or re.fullmatch(r'[a-z0-9_.-]+(?::[a-z0-9/._-]+)?', value):
                    target.add(value if kind == 'objective' or ':' in value else 'minecraft:' + value)

    with zipfile.ZipFile(path) as z:
        saved(z, objectives, storage)
        scan(z, command)
    return dict(map=number, commands=commands, savedObjectives=len(objectives),
                commandObjectives=len(added), objectiveUnion=len(objectives | added),
                savedStorage=len(storage), commandStorage=len(used), storageUnion=len(storage | used),
                dynamicObjectivePatterns=len(dynamic['objective']), dynamicStoragePatterns=len(dynamic['storage']))


if __name__ == '__main__':
    for i, path in enumerate(sorted(Path(sys.argv[1]).glob('*.zip'))):
        print(json.dumps(survey(path, i)), flush=True)
