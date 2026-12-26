import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { blockStateKey, MappingLookup, type BlockMapping, type MappingTables } from "@je2be/core";
import overrides from "./chunker-block-overrides.json" with { type: "json" };

// #111 の実測を #323 で検証し、#850 で Geyser の表を、#1393 で Chunker を上げて再計測した組み合わせ。版を上げるときは再計測する。
// 一致しない入力では対応表の上書きを使わない。固定版とのずれは tools/version-series.test.ts が検査する（#844）。
export const measured = {
  format: "BEDROCK_R26_70",
  chunkerSha256: "298d90e76042787fca2ff67aafe56fbfedac70a9bc1d2b5ba6381c6127feb0cc",
  geyserRevision: "03224e6f18805cfccff3bea37770320cb62193d2",
  geyserBlocksSha256: "a62af58974b4058f405fc42d5dbdd1645e60408cf52dd7a7cef508bb05d3250e",
  javaBlocksSha256: "7a0de8aaf7b04d00c40b8ffdc4cfe75184cff2e821d336a020573201867105a4",
};
const primary = new Map(overrides.map(row => [blockStateKey(row.java), row.bedrock]));

// Chunker の既定対応が電源を反転する8状態だけ、BE の取り付け面と軸を保って補正する（#710）。
const leverTerrainMappings = ["floor", "ceiling"].flatMap(face => ["east", "south"].flatMap(facing => [true, false].map(powered => ({
  old_identifier: "minecraft:lever",
  old_state_values: { face, facing, powered: String(powered) },
  new_state_values: {
    lever_direction: `${face === "floor" ? "up" : "down"}_${facing === "east" ? "east_west" : "north_south"}`,
    open_bit: powered,
  },
}))));

// Chunker は竹の `age`（太さ）と `stage` を取り違え、スイートベリーの齢 1〜3 を BE で自然には出ない 2・4・7 にする（#1521）。
const bambooTerrainMappings = ["none", "small", "large"].flatMap(leaves => ["0", "1"].flatMap(age => ["0", "1"].map(stage => ({
  old_identifier: "minecraft:bamboo",
  old_state_values: { age, leaves, stage },
  new_state_values: { age_bit: false, bamboo_leaf_size: leaves === "none" ? "no_leaves" : `${leaves}_leaves`, bamboo_stalk_thickness: age === "1" ? "thick" : "thin" },
}))));
const berryTerrainMappings = [0, 1, 2, 3].map(age => ({
  old_identifier: "minecraft:sweet_berry_bush",
  old_state_values: { age: String(age) },
  new_state_values: { growth: age },
}));

// Chunker はつる類の茎を齢 25 にする。BE では、齢 25 の茎を切ると残りが伸びなくなる。0 なら切ったときに BE が齢を選び直す（#1569）。
const vineTerrainMappings = [
  ...["kelp", "twisting_vines", "weeping_vines"].map(id => ({ old_identifier: `minecraft:${id}_plant`, new_identifier: `minecraft:${id}`, old_state_values: {}, new_state_values: { [`${id}_age`]: 0 } })),
  ...["true", "false"].map(berries => ({ old_identifier: "minecraft:cave_vines_plant", new_identifier: `minecraft:cave_vines${berries === "true" ? "_body_with_berries" : ""}`, old_state_values: { berries }, new_state_values: { growing_plant_age: 0 } })),
];
// Chunker は上下の面がないキノコの柄を、柄だけの面のブロックにする。対応表は、面のないものと側面だけのものを分ける（#1569）。
const faces = ["false", "true"];
const stemTerrainMappings = faces.flatMap(east => faces.flatMap(north => faces.flatMap(south => faces.map(west => ({
  old_identifier: "minecraft:mushroom_stem",
  old_state_values: { down: "false", east, north, south, up: "false", west },
  new_state_values: { huge_mushroom_bits: [east, north, south, west].includes("true") ? 10 : 0 },
})))));

/** 入力に同梱された Chunker の対応を保ち、そこに独自指定のないブロックの補正を足す。 */
export function writeChunkerBlockMappings(input: string, output: string): void {
  const file = join(input, "block_mappings.chunker.json");
  const custom = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) as {
    identifiers?: { old_identifier?: string; new_identifier?: string }[];
  } : {};
  const rules = custom.identifiers ?? [];
  const named = new Set(rules.flatMap(rule => [rule.old_identifier, rule.new_identifier]).map(id => id?.replace(/^minecraft:/, "")));
  const added = [...leverTerrainMappings, ...bambooTerrainMappings, ...berryTerrainMappings, ...vineTerrainMappings, ...stemTerrainMappings]
    .filter(rule => !named.has(rule.old_identifier.replace("minecraft:", "")));
  writeFileSync(output, JSON.stringify({ ...custom, identifiers: [...rules, ...added] }));
}

export function terrainCommandMappings(tables: MappingTables, chunkerJar: string, format: string): MappingLookup {
  const { source } = tables;
  if (format !== measured.format || source.revision !== measured.geyserRevision
    || source.sha256["blocks.nbt"] !== measured.geyserBlocksSha256
    || source.sha256["java-blocks.json"] !== measured.javaBlocksSha256
    || createHash("sha256").update(readFileSync(chunkerJar)).digest("hex") !== measured.chunkerSha256) {
    return commandMappings(tables);
  }
  return commandMappings(tables, true);
}

export function commandMappings(tables: MappingTables, alignTerrain = false): MappingLookup {
  const blocks = tables.blocks.map(row => {
    const bedrock = alignTerrain ? primary.get(blockStateKey(row.java)) ?? row.bedrock : row.bedrock;
    return measuredMapping(stageMapping(leverPowerMapping(bedrock === row.bedrock ? row : { java: row.java, bedrock })));
  });
  return new MappingLookup({ ...tables, blocks }, { predicateBlocks: alignTerrain ? fluidPredicateRows(tables.blocks) : [] });
}

/**
 * 水・溶岩の条件だけ、流水（`flowing_*`）を静止の ID に置き換えた行（#340）。
 * BDS 1.26.66.1 では、Chunker の地形も `setblock` で置いた `flowing_*` も、条件と Script API に
 * `water` / `lava` と `liquid_depth` で見える。配置は Geyser の `flowing_*` のまま（置いた後に流体が更新される）。
 */
export function fluidPredicateRows(blocks: readonly BlockMapping[]): BlockMapping[] {
  return blocks.flatMap(row => {
    const name = { "minecraft:water": "water", "minecraft:lava": "lava" }[row.java.id];
    if (!name || row.bedrock.id !== `minecraft:flowing_${name}`) return [];
    return [{ java: row.java, bedrock: { id: `minecraft:${name}`, states: row.bedrock.states } }];
  });
}

/**
 * レバーの配置・条件・読み取りで `open_bit` を Java の `powered` に合わせる（#691、#710）。
 * Geyser の表は床・天井の東向き・南向きで `open_bit` を反転するが、BDS 1.26.66.1 ではどの
 * `lever_direction` でも `open_bit=true` のときだけ隣のランプが点く。反転したままでは BE の状態から
 * `powered` が決まらず、`execute if block … lever[powered=true]` が曖昧になり、配置時も電源が逆転する。
 */
function leverPowerMapping(row: BlockMapping): BlockMapping {
  if (row.java.id !== "minecraft:lever" || row.bedrock.id !== "minecraft:lever") return row;
  const { powered } = row.java.states;
  if (powered !== "true" && powered !== "false") return row;
  const open = powered === "true";
  if (row.bedrock.states.open_bit === open) return row;
  return { java: row.java, bedrock: { id: row.bedrock.id, states: { ...row.bedrock.states, open_bit: open } } };
}

/**
 * ウツボカズラの成長と大釜の水位を、BE の値の意味に合わせる（#1521、poc/block-values）。どちらも Chunker の地形と同じ値になる。
 * BE のウツボカズラは `growth` 0〜4 で育ち切り、Java の齢と一対一になる。Geyser の表は齢 2〜4 を 3・5・7 にする。
 * 大釜の `fill_level` 3 はコンパレーターの出力が 2 で、Java の水位 1 に当たるのは 2。Geyser の表は水位 1 を 3 にする。
 */
function stageMapping(row: BlockMapping): BlockMapping {
  const { java, bedrock } = row;
  const states = java.id === "minecraft:pitcher_crop" ? { growth: Number(java.states.age) }
    : /^minecraft:(water|powder_snow)_cauldron$/.test(java.id) ? { fill_level: Number(java.states.level) * 2 } : undefined;
  return states ? { java, bedrock: { id: bedrock.id, states: { ...bedrock.states, ...states } } } : row;
}

const opposite: Record<string, string> = { up_north: "up_south", up_south: "up_north", up_east: "up_west", up_west: "up_east" };

/**
 * Geyser の表の値が、BDS での意味と合わないもの（#1569、poc/terrain-states）。どれも Chunker の地形と同じ意味になる。
 * - ホッパー：`toggle_bit=true` が、信号で止まった状態（Java の `enabled=false`）
 * - 小さなドリップリーフ：同じ向きに置くと、Java の `facing` と同じ向きになる
 * - crafter：上向きは、同じ向きに置くと Java と反対の名前になる
 * - 吊り看板：`attached=false` は `facing_direction` の 4 方向を向く。壁付きは BE のプレイヤーが置いた値に合わせる
 */
function measuredMapping(row: BlockMapping): BlockMapping {
  const { java, bedrock } = row;
  const { orientation = "" } = java.states;
  const states: BlockMapping["bedrock"]["states"] | undefined = java.id === "minecraft:hopper" ? { toggle_bit: java.states.enabled === "false" }
    : java.id === "minecraft:small_dripleaf" ? { "minecraft:cardinal_direction": java.states.facing! }
      : java.id === "minecraft:crafter" && opposite[orientation] ? { orientation: opposite[orientation] }
        : java.id.endsWith("_wall_hanging_sign") ? { attached_bit: false, ground_sign_direction: 0 }
          : java.id.endsWith("_hanging_sign") ? { facing_direction: [3, 4, 2, 5][Math.floor(Number(java.states.rotation) / 4)]! } : undefined;
  return states ? { java, bedrock: { id: bedrock.id, states: { ...bedrock.states, ...states } } } : row;
}
