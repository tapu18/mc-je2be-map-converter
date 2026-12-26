#!/usr/bin/env python3
"""配布ワールドのファイル数・総量と、圧縮 NBT の展開後サイズの最大を測る（#837。入力の上限値の根拠）。

変換器が展開するもの（region / entities の .mca のチャンク、gzip の .dat）だけを数える。マップ名は出さず連番にする。

Usage: python3 -I scripts/measure_world_limits.py [worlds]
"""
import io, struct, sys, zipfile, zlib
from pathlib import Path


def inflated_size(data, wbits):
    d = zlib.decompressobj(wbits)
    total = len(d.decompress(data, 1 << 20))
    while d.unconsumed_tail:
        total += len(d.decompress(d.unconsumed_tail, 1 << 20))
    return total + len(d.flush())


def chunk_sizes(mca):
    if len(mca) < 8192:
        return
    for i in range(1024):
        offset = (struct.unpack_from(">I", mca, i * 4)[0] >> 8) * 4096
        if offset == 0 or offset + 5 > len(mca):
            continue
        length, kind = struct.unpack_from(">IB", mca, offset)
        body = mca[offset + 5:offset + 4 + length]
        if kind in (1, 2):
            yield inflated_size(body, 31 if kind == 1 else 15)
        elif kind == 3:
            yield len(body)


def worlds(z, depth=0):
    files = [i for i in z.infolist() if not i.is_dir()]
    for name in (i.filename for i in files):
        if name.rsplit("/", 1)[-1] == "level.dat":
            prefix = name[:-len("level.dat")]
            yield z, [i for i in files if i.filename.startswith(prefix)]
    if depth == 0:
        for i in files:
            if i.filename.lower().endswith(".zip") and "/datapacks/" not in i.filename:
                with zipfile.ZipFile(io.BytesIO(z.read(i))) as inner:
                    yield from worlds(inner, 1)


def main():
    print("world\tfiles\ttotalBytes\tmaxFileBytes\tmaxDatBytes\tmaxChunkBytes\tunreadable")
    peak, count = [0] * 5, 0
    paths = sorted(Path(sys.argv[1] if len(sys.argv) > 1 else "worlds").glob("*.zip"))
    if not paths:
        sys.exit("no input archives")
    for path in paths:
        with zipfile.ZipFile(path) as archive:
            for z, files in worlds(archive):
                count += 1
                dat = chunk = bad = 0
                for i in files:
                    try:
                        if i.filename.endswith(".mca") and i.filename.split("/")[-2] in ("region", "entities"):
                            chunk = max(chunk, max(chunk_sizes(z.read(i)), default=0))
                        elif i.filename.endswith(".dat"):
                            data = z.read(i)
                            if data[:2] == b"\x1f\x8b":
                                dat = max(dat, inflated_size(data, 31))
                    except (zlib.error, struct.error):
                        bad += 1
                row = [len(files), sum(i.file_size for i in files), max(i.file_size for i in files), dat, chunk]
                peak = [max(a, b) for a, b in zip(peak, row)]
                print(count, *row, bad, sep="\t", flush=True)
    print("max", *peak, "", sep="\t")


if __name__ == "__main__":
    main()
