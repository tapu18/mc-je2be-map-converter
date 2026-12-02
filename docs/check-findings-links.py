#!/usr/bin/env python3
"""Check local Markdown links to findings and links inside moved findings."""
from pathlib import Path
import re
import urllib.parse

root = Path(__file__).resolve().parent.parent
files = [root / 'CLAUDE.md', *root.joinpath('docs').rglob('*.md')]
errors = []
count = 0
for source in files:
    for match in re.finditer(r'\]\(([^ )]+)\)', source.read_text()):
        url = urllib.parse.unquote(match.group(1))
        path, _, anchor = url.partition('#')
        if not path or '://' in path:
            continue
        if 'findings' not in path and root / 'docs/findings' not in source.parents:
            continue
        target = (source.parent / path).resolve()
        count += 1
        if not target.exists():
            errors.append(f'{source.relative_to(root)}: {url}')
        elif anchor and target.is_file():
            # Ignore punctuation in both forms, including Japanese punctuation.
            def normalize(value):
                return re.sub(r'[^\w-]', '', value.lower().replace(' ', '-'))
            headings = re.findall(r'^#{1,6}\s+(.+)$', target.read_text(), re.M)
            if normalize(anchor) not in [normalize(h) for h in headings]:
                errors.append(f'{source.relative_to(root)}: {url} (anchor)')
print(f'{count} links checked; {len(errors)} errors')
for error in errors:
    print(error)
raise SystemExit(bool(errors))
