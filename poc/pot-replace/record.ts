// #1167: 中身入りの飾り壺を置き換える操作ごとに、BDS で落ちるアイテムを測り、results.bedrock.json に書く。
// #1217: ランタイムを通らないコマンドブロックと、読み込まれていないチャンクへの構造物の配置を測り、results.paths.bedrock.json に書く。
// 実機テストの時間の枠（#1215）のため、全件のテストには入れない。使い方: node poc/pot-replace/record.ts [pots|paths]（省略すると両方）
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { BedrockServer } from "@je2be/bridge";
import { buildMcstructure, commandBlock, nbt } from "@je2be/core";
import { jsonLines, writeStructure } from "../../packages/bridge/src/poc-kit.ts";
import { acquireServerTestLock } from "../../packages/bridge/src/server-test-lock.ts";

const here = dirname(fileURLToPath(import.meta.url));
const structure = (name: string, blockEntity?: ReturnType<typeof nbt.compound>) =>
  buildMcstructure({size: [1, 1, 1], blocks: [{pos: [0, 0, 0], name, ...(blockEntity && {blockEntity})}]});
const apples = nbt.compound({id: nbt.string("DecoratedPot"), isMovable: nbt.byte(1),
  item: nbt.compound({Count: nbt.byte(2), Damage: nbt.short(0), Name: nbt.string("minecraft:apple"), WasPickedUp: nbt.byte(0)})});

/** 位置 8 80 8 の壺に、12 80 8 のコマンドブロックが実行するコマンド。先頭は壺を置かない対照 */
const commands = [
  "setblock 8 80 8 stone",
  "setblock 8 80 8 air", "setblock 8 80 8 stone", "setblock ~-4 ~ ~ air", "fill 7 80 7 9 80 9 air", "clone 20 90 8 20 90 8 8 80 8",
  "structure load je2be:air 8 80 8", "structure load je2be:stone 8 80 8", 'setblock 8 80 8 decorated_pot ["direction"=2]',
];

const only = process.argv[2];
const release = await acquireServerTestLock();
const pack = mkdtempSync(join(tmpdir(), "je2be-pot-replace-"));
try {
  cpSync(join(here, "pack"), pack, {recursive: true});
  writeStructure(pack, "pot", structure("minecraft:decorated_pot", apples));
  for (const name of ["air", "stone", "chest"]) writeStructure(pack, name, structure(`minecraft:${name}`));
  for (const [index, command] of commands.entries()) {
    writeStructure(pack, `cb_${index}`, buildMcstructure({size: [1, 1, 1], blocks: [commandBlock({pos: [0, 0, 0], kind: "impulse", command, facing: 1, alwaysActive: true})]}));
  }
  await build({entryPoints: [join(here, "probe.ts")], outfile: join(pack, "scripts/main.js"), bundle: true, format: "esm", external: ["@minecraft/*"]});
  const bds = await BedrockServer.start({behaviorPacks: [pack], tickingArea: [0, 0, 63, 63]});
  try {
    if (only !== "paths") {
      bds.console("scriptevent probe:pots go");
      await bds.waitForLog(line => line.includes('POT_REPLACE {"name":"end"'), 90_000, "end");
      const results = jsonLines(bds.log, "POT_REPLACE").slice(0, -1);
      writeFileSync(join(here, "results.bedrock.json"), `[\n${results.map(row => "  " + JSON.stringify(row)).join(",\n")}\n]\n`);
    }
    if (only !== "pots") {
      bds.console("scriptevent probe:paths go");
      await bds.waitForLog(line => line.includes('POT_PATHS {"path":"end"'), 150_000, "paths end");
      const paths = jsonLines(bds.log, "POT_PATHS").slice(0, -1)
        .map(({path, index, ...row}) => typeof index === "number" ? {path, command: commands[index], ...(index === 0 && {pot: false}), ...row} : {path, ...row});
      writeFileSync(join(here, "results.paths.bedrock.json"), `[\n${paths.map(row => "  " + JSON.stringify(row)).join(",\n")}\n]\n`);
    }
  } finally { await bds.stop(); }
} finally {
  rmSync(pack, {recursive: true, force: true});
  release();
}
