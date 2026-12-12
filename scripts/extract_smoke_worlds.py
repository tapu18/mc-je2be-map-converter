"""Extract only Java world trees from a distribution ZIP into numbered directories."""
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path, PurePosixPath


def worlds(archive, output, found):
    names = sorted((item.filename.replace("\\", "/"), index, item)
                   for index, item in enumerate(archive.infolist()) if not item.is_dir())
    paths = {name for name, _, _ in names}
    roots = [name[:-len("level.dat")] for name in sorted(paths)
             if PurePosixPath(name).name == "level.dat" and not name.startswith("__MACOSX/")]
    if roots:
        for root in roots:
            target = output / str(len(found))
            target.mkdir()
            found.append(target)
            for name, _, item in names:
                if not name.startswith(root):
                    continue
                relative = name[len(root):]
                parts = relative.split("/")
                if any(part in ("", ".", "..") or "\\" in part or ":" in part for part in parts):
                    raise ValueError("unsafe ZIP member")
                dest = target.joinpath(*parts)
                dest.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(item) as source, dest.open("xb") as file:
                    shutil.copyfileobj(source, file)
        return
    for name, _, item in names:
        if not name.lower().endswith(".zip") or name.startswith("__MACOSX/"):
            continue
        # Spool nested ZIPs to disk to avoid loading a second archive into memory.
        with tempfile.TemporaryFile(dir=output.parent) as temporary:
            with archive.open(item) as source:
                shutil.copyfileobj(source, temporary)
            temporary.seek(0)
            with zipfile.ZipFile(temporary) as nested:
                worlds(nested, output, found)



with zipfile.ZipFile(sys.argv[1]) as source:
    worlds(source, Path(sys.argv[2]), [])
