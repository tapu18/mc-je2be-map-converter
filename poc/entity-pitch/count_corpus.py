#!/usr/bin/env python3
"""#427: read private dump_commands JSONL on stdin; emit aggregate counts only.

Counts physical occurrences, not unique text or executions. Top-level tokens exclude
quoted/NBT command strings. No function/dataflow/tag resolution or enabled-pack filter.
Explicit types are syntax evidence, not proof a selector matches a live entity.
Usage: python3 -I scripts/dump_commands.py /private/sample-map | python3 -I poc/entity-pitch/count_corpus.py
"""
import collections
import json
import re
import sys


def tokens(line):
    out, cur, depth, quote, escape = [], '', 0, None, False
    for ch in line.strip().lstrip('/'):
        if quote:
            cur += ch
            if escape:
                escape = False
            elif ch == '\\':
                escape = True
            elif ch == quote:
                quote = None
        elif ch in '\"\'':
            quote = ch
            cur += ch
        elif ch in '[{':
            depth += 1
            cur += ch
        elif ch in ']}':
            depth -= 1
            cur += ch
        elif ch.isspace() and depth == 0:
            if cur:
                out.append(cur)
                cur = ''
        else:
            cur += ch
    if cur:
        out.append(cur)
    return out


def entity_kind(target, executor='unresolved'):
    match = re.search(r'(?:\[|,)type=(?:minecraft:)?([a-z_]+)(?:,|\])', target)
    if not match:
        return executor if target == '@s' or target.startswith('@s[') else 'unresolved'
    return match[1] if match[1] in ('armor_stand', 'marker', 'pig') else 'other_explicit'


def classify(line):
    t = tokens(line)
    out = set()
    executor, context = 'unresolved', 'unresolved'
    # Walk only executable command positions. Command payloads (say, data, etc.) cannot match.
    i = 0
    while i < len(t):
        command = re.sub(r'^minecraft:', '', t[i].lstrip('$'))
        if command == 'execute':
            i += 1
            # Legacy execute <selector> x y z [detect ...] <command>.
            if i < len(t) and t[i].startswith('@') and i + 3 < len(t):
                executor = context = entity_kind(t[i], executor)
                i += 4
                if i < len(t) and t[i] == 'detect':
                    i += 6
                continue
            while i < len(t) and t[i] != 'run':
                if t[i] == 'as' and i + 1 < len(t) and (i == 0 or t[i - 1] != 'rotated'):
                    executor = entity_kind(t[i + 1], executor)
                if t[i] == 'at' and i + 1 < len(t):
                    context = entity_kind(t[i + 1], executor)
                if t[i:i + 2] == ['rotated', 'as'] and i + 2 < len(t):
                    context = entity_kind(t[i + 2], executor)
                    out.add(('rotated_as', context))
                    i += 2
                elif t[i] == 'rotated' and i + 2 < len(t):
                    if not t[i + 2].startswith('~'):
                        context = 'explicit_rotation'
                    i += 2
                if t[i] == 'facing':
                    context = 'explicit_rotation'
                if t[i].startswith('^'):
                    out.add(('local', context))
                i += 1
            i += 1
            continue
        if command in ('tp', 'teleport'):
            args = t[i + 1:]
            # Corpus's entity forms have explicit selector/name followed by 3 coordinates.
            coord = re.compile(r'^[~^]?(?:-?\d+(?:\.\d*)?)?$')
            offset = 0 if args and coord.fullmatch(args[0]) else 1
            kind = executor if offset == 0 else entity_kind(args[0] if args else '', executor)
            rest = args[offset + 3:]
            if len(rest) >= 2 and all(coord.fullmatch(v) and not v.startswith('^') for v in rest[:2]):
                pitch = rest[1]
                category = 'tp_relative_pitch' if pitch.startswith('~') else 'tp_nonzero_pitch' if float(pitch or 0) != 0 else 'tp_zero_pitch'
                out.add((category, kind))
            elif rest and rest[0] == 'facing':
                out.add(('tp_facing', kind))
        # Remaining tokens are arguments of this terminal command, not commands.
        if command not in ('say', 'tellraw', 'data') and any(v.startswith('^') for v in t[i + 1:]):
            out.add(('local', context))
        break
    return out


def main():
    counts = collections.Counter()
    maps = collections.defaultdict(set)
    totals = collections.Counter()
    source_counts = collections.Counter()
    for raw in sys.stdin:
        row = json.loads(raw)
        totals['lines'] += 1
        totals[row['source']] += 1
        maps['all'].add(row['map'])
        for category, kind in classify(row['cmd']):
            key = category + '/' + kind
            counts[key] += 1
            source_counts[key + '/' + row['source']] += 1
            maps[key].add(row['map'])
    print(json.dumps({'issue': 427, 'totals': dict(totals), 'maps': len(maps['all']),
                      'counts': dict(sorted(counts.items())),
                      'sourceCounts': dict(sorted(source_counts.items())),
                      'mapCounts': {k: len(v) for k, v in sorted(maps.items()) if k != 'all'}}, indent=2))


if __name__ == '__main__':
    main()
