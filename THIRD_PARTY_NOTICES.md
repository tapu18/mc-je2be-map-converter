# Third-party notices

## GeyserMC mappings

ID and block-state mappings are sourced from [GeyserMC/mappings](https://github.com/GeyserMC/mappings).
The pinned source revision is `03224e6f18805cfccff3bea37770320cb62193d2`.
`npm run setup:mappings` extracts the selected mappings and writes `NOTICE.txt` and
`LICENSE.geyser.txt` beside `mappings.json`. When distributing derived mapping tables,
include this copyright notice and license in both
the converter distribution and generated packs containing those tables.

GeyserMC licenses only the original work its contributors have the right to license.
It does not relicense Minecraft, its data, or other material owned by Mojang or Microsoft.
The selection is limited to identifiers, block states, and conversion metadata needed for mappings;
it does not include the complete generated game-data collection.

Source: [LICENSE](https://github.com/GeyserMC/mappings/blob/03224e6f18805cfccff3bea37770320cb62193d2/LICENSE).

```text
The MIT License

Copyright (c) 2019-2026 GeyserMC. http://geysermc.org

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## Chunker

The converter runs [Chunker](https://github.com/HiveGamesOSS/Chunker) 1.22.1 by Hive Games as a separate
program for terrain conversion. `npm run setup:servers` and `npm run setup:converter` download the CLI jar from the
[official release](https://github.com/HiveGamesOSS/Chunker/releases/tag/1.22.1); the jar is not included in this
repository or in converted worlds. The jar also contains third-party libraries, which are not listed here.

`packages/converter/src/chunker-block-overrides.json` is included in this repository. It records Java-to-Bedrock
block-state pairs measured from the output of that Chunker version (#111, #323, #1569). The converter uses them to
correct the GeyserMC block mappings, so they can also appear in generated packs.

License: MIT. Copyright (c) 2024 Hive Games. The [license text](#mit-license-text) is below.
Source: [LICENSE](https://github.com/HiveGamesOSS/Chunker/blob/1.22.1/LICENSE).

As with the GeyserMC mappings, this license does not relicense Minecraft, its data, or other material owned by
Mojang or Microsoft.

## npm packages used by the converter

These are the direct runtime dependencies of `packages/converter`. They are installed from npm at the versions in
`package-lock.json` and are not included in converted worlds.

| Package | License | Copyright | Source |
| --- | --- | --- | --- |
| `@minecraft/server` | MIT | Copyright (c) Microsoft Corporation. | [npm](https://www.npmjs.com/package/@minecraft/server) |
| `@minecraft/server-ui` | MIT | Copyright (c) Microsoft Corporation. | [npm](https://www.npmjs.com/package/@minecraft/server-ui) |
| `adm-zip` | MIT | Copyright (c) 2012 Another-D-Mention Software and other contributors | [cthackers/adm-zip](https://github.com/cthackers/adm-zip) |
| `esbuild` | MIT | Copyright (c) 2020 Evan Wallace | [evanw/esbuild](https://github.com/evanw/esbuild) |
| `fflate` | MIT | Copyright (c) 2026 Arjun Barrett | [101arrowz/fflate](https://github.com/101arrowz/fflate) |
| `typescript` | Apache-2.0 | Microsoft Corp. (package author; the package has no copyright line) | [microsoft/TypeScript](https://github.com/microsoft/TypeScript) |

The [MIT license text](#mit-license-text) is below. The `@minecraft/*` packages declare MIT in `package.json` and
do not include a license file; their copyright notice is the one in `index.d.ts`.

`typescript` is licensed under the Apache License, Version 2.0. You may obtain a copy of the license at
<https://www.apache.org/licenses/LICENSE-2.0>; the package also installs it as `node_modules/typescript/LICENSE`.
The notices for the third-party material in `typescript` are in `node_modules/typescript/NOTICE.txt`.
This repository does not modify or redistribute the package.

## Worlds used with permission

Some Minecraft worlds are used to develop this project with their authors' permission. The authors retain their
copyright. These worlds, and any converted output, rewrites, or excerpts of them, are not covered by this
repository's MIT License. The world files are not included in this repository. The works and the scope of each
permission are listed in [docs/world-permissions.md](docs/world-permissions.md) (in Japanese).

## MIT License text

This text applies to Chunker, `@minecraft/server`, `@minecraft/server-ui`, `adm-zip`, `esbuild`, and `fflate`, each
under its own copyright notice above.

```text
MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```
