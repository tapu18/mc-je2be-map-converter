// 変換した BE ワールドへ初期化パックを書き込み、level.dat の設定を反映する（#61、#960 で convert.ts から分離）。
// 初期化パックは BE の初回読み込み時に、スコア・エンティティ・データパックなどをランタイムへ渡す。
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { bannerTable, bannerTablePath, displayModelProperty, displayTypes, fireball, paintingStructures, summonStructures, summonsType, initPackDataModule, inRestoreOrder, movingBlockStructures, objectiveEntry, scriptItemMappings, nbt, readBedrockLevelDat, writeBedrockLevelDat, type BedrockBlockState, type BlockReadTable, type ContainerLockTable, type Datapacks, type InitPackData, type ItemMapping, type MinedBlockTable, type NbtTag, type ObjectiveScores, type PlacedEntity, type RememberedBlocks, type RuntimeBlockTable, type RuntimeChain, type SavedForceloadArea, type SignClickTable } from "@je2be/core";
import { MIN_ENGINE_VERSION, SCRIPT_API_VERSION, SCRIPT_UI_VERSION } from "./bedrock-target.ts";
import type { BedrockRewrite } from "./bedrock-rewrites.ts";
import { collectDisplayModels, writeDisplayPack, type DisplayCommandWarning } from "./display-pack.ts";
import { interactionDefinition } from "./interaction-pack.ts";
import { writeMannequinPack } from "./mannequin-pack.ts";
import type { ResourcePackModels } from "./resource-pack.ts";
import type { LecternStructures } from "./lectern-structures.ts";
import { recipeLockItem, type ConvertedRecipes } from "./recipes.ts";
import type { SavedLoot } from "./saved-loot.ts";
import { frameStructures } from "./frame-structures.ts";
import { visitSerializedCommands } from "./serialized-commands.ts";
import { registerWorldPack, stableUuid } from "./world-packs.ts";

/** 初期化パックが一度だけ動いたことを記録する動的プロパティ */
export const INIT_PROPERTY = "je2be:initialized";
/** 初期化を終えたときにコンテンツログへ出す印 */
export const INIT_LOG_MARK = "[je2be] initialized";
export const RUNTIME_HOST_BUNDLE = new URL("../../runtime-host/pack/scripts/main.js", import.meta.url);

/** One mob rides a display (#1426). The families cover `passengerTypes` and leave out players, who would mount it by using it. */
const displaySeat = {seat_count: 1, family_types: ["mob", "inanimate", "goat", "panda", "piglin"], seats: {position: [0, 0, 0]}};

/** 初期化パックに入れるデータ。省略したものは空として扱う */
export interface WriteInitPackOptions {
  /** ワールドに名前で保存されたスコア（UUID のスコアは entities に移しておく） */
  objectives?: ObjectiveScores[];
  /** 再配置するエンティティ */
  entities?: PlacedEntity[];
  datapacks?: Datapacks;
  /** collectInitialStorage の storageEntries を JSON にしたもの（既定 "[]"） */
  storageData?: string;
  /** collectDatapacks の nativeCommands */
  nativeCommands?: [string, string][];
  /** prepareWorldCommands の runtimeChains */
  chains?: Record<string, RuntimeChain>;
  items?: readonly ItemMapping[];
  lecterns?: LecternStructures;
  blockStates?: BlockReadTable;
  macroBlocks?: RuntimeBlockTable;
  rememberedBlocks?: RememberedBlocks;
  /** Blocks that conditions compare with what a piston moves, with their Bedrock states (#1420) */
  movingBlocks?: readonly { id: string; states: readonly BedrockBlockState[] }[];
  minedBlocks?: MinedBlockTable;
  signClicks?: SignClickTable;
  savedForceload?: SavedForceloadArea[];
  /** 構造物の ID と .mcstructure の中身 */
  templates?: ReadonlyMap<string, Uint8Array>;
  containerLocks?: ContainerLockTable;
  loads?: Pick<InitPackData, "loadBlocks" | "structureTemplates" | "templateContents">;
  recipes?: ConvertedRecipes;
  /** Tier3 の BE 側の実装（#1152） */
  rewrites?: readonly BedrockRewrite[];
  maxBlockModifications?: number;
  loot?: Pick<SavedLoot, "runtime" | "files">;
  /** ワールドに同梱されたリソースパックのモデル（#1639） */
  resources?: ResourcePackModels;
}

/** 表示モデルの近似・省略 */
export interface DisplayModelWarnings { commands: DisplayCommandWarning[]; resources: string[] }

/** The blocks of the converted `summon falling_block` commands. */
function fallingBlocks(commands: unknown): BedrockBlockState[] {
  const found: BedrockBlockState[] = [];
  visitSerializedCommands(commands, serialized => serialized.includes("falling_block"), ({nodes = []}) => {
    for (const {value} of nodes) if (value?.kind === "nbt" && value.fallingBlock) found.push(value.fallingBlock);
  });
  return found;
}

/** 初期化パックと、使用する表示モデルがある場合はリソースパックをワールドに登録する。 */
export function writeInitPack(worldDir: string, options: WriteInitPackOptions = {}): DisplayModelWarnings {
  const {
    objectives = [], entities = [], datapacks, storageData = "[]", nativeCommands = [], chains = {}, items = [], lecterns, blockStates, macroBlocks, rememberedBlocks, movingBlocks = [], minedBlocks = [],
    signClicks = [], savedForceload = [], templates, containerLocks = [], loads, recipes, rewrites = [], maxBlockModifications, loot, resources,
  } = options;
  // LOAD blocks bring their own entities, with other models and sizes (#1067).
  const templateEntities = (loads?.templateContents ?? []).flatMap(([, contents]) => contents.entities);
  const {catalog, warnings, itemModels, resourceIssues} = collectDisplayModels([...entities, ...templateEntities], chains, datapacks, resources);
  const datapackData = datapacks ? JSON.stringify(datapacks) : "";
  const {modelIds, counts, dependency} = writeDisplayPack(worldDir, catalog, resources);
  const commands = datapackData + JSON.stringify([chains, signClicks]);
  const itemIds = scriptItemMappings(items);
  const scriptData = initPackDataModule({
    objectives: objectives.map(objectiveEntry), entities: inRestoreOrder(entities), nativeCommands, chains, itemIds,
    lecternIds: [...(lecterns?.ids ?? [])], signClicks, ...(containerLocks.length && {containerLocks}), ...(loot?.runtime.length && {savedLoot: loot.runtime}), ...loads, ...(blockStates && {blockStates}), ...(macroBlocks && {macroBlocks}), ...(rememberedBlocks && {rememberedBlocks}), ...(movingBlocks.length && {movingBlocks: movingBlocks.map(({id, states}): [string, number] => [id, states.length])}), ...(commands.includes("BlockState") && {fallingBlocks: true as const}), ...(minedBlocks.length && {minedBlocks}), ...(recipes && {recipes: recipes.known}),
    ...(savedForceload.length && {savedForceload}),
    ...(maxBlockModifications !== undefined && {maxBlockModifications}),
    ...(modelIds.length && {displayModels: modelIds}),
    ...(modelIds.length && itemModels && {itemModels}),
  });
  const script = readFileSync(RUNTIME_HOST_BUNDLE, "utf8") + scriptData;
  const templateIds = templates?.size ? JSON.stringify([...templates].sort(([a], [b]) => a.localeCompare(b))
    .map(([id, bytes]) => [id, createHash("sha256").update(bytes).digest("hex")])) : "";
  const dir = join(worldDir, "behavior_packs", "je2be_init");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "entities"), {recursive: true});
  const mannequin = writeMannequinPack(worldDir, dir);
  const uuid = stableUuid("pack:", script, ":", datapackData, ":", storageData, `:${mannequin.uuid}`, dependency ? `:${dependency.uuid}` : "", templateIds, recipes?.files.length ? JSON.stringify(recipes.files) : "", loot?.files.length ? JSON.stringify(loot.files) : "", rewrites.length ? JSON.stringify(rewrites) : "");
  cpSync(new URL("../../runtime-host/pack/entities/marker.json", import.meta.url), join(dir, "entities", "marker.json"));
  cpSync(new URL("../../runtime-host/pack/entities/armor_stand.json", import.meta.url), join(dir, "entities", "armor_stand.json"));
  writeFileSync(join(dir, "entities", "interaction.json"), JSON.stringify(interactionDefinition({placed: [...entities, ...templateEntities].map(e => e.interactionNbt), commands: [chains, datapacks]})));
  // Replaces the vanilla definition, which `summon` refuses, with the same one but summonable (#1212).
  if (summonsType(commands)(fireball)) cpSync(new URL("../../runtime-host/pack/entities/fireball.json", import.meta.url), join(dir, "entities", "fireball.json"));
  for (const kind of displayTypes) {
    const definition = JSON.parse(readFileSync(new URL("../../runtime-host/pack/entities/marker.json", import.meta.url), "utf8"));
    const description = definition["minecraft:entity"].description;
    description.identifier = `je2be:${kind}`;
    definition["minecraft:entity"].components["minecraft:rideable"] = displaySeat;
    if (kind !== "text_display" && counts.has(kind)) description.properties = {
      [displayModelProperty]: {type: "int", range: [0, counts.get(kind)!], default: 0, client_sync: true},
    };
    writeFileSync(join(dir, "entities", kind + ".json"), JSON.stringify(definition));
  }
  // Selectors name these types even when nothing summons one. The slot keeps the whole stack of the frame (#1222).
  for (const kind of ["item_frame", "glow_item_frame"]) {
    const definition = JSON.parse(readFileSync(new URL("../../runtime-host/pack/entities/marker.json", import.meta.url), "utf8"));
    definition["minecraft:entity"].description.identifier = `je2be:${kind}`;
    definition["minecraft:entity"].components["minecraft:inventory"] = {inventory_size: 1, private: true};
    writeFileSync(join(dir, "entities", kind + ".json"), JSON.stringify(definition));
  }
  const version = [0, 1, 0];
  writeFileSync(
    join(dir, "manifest.json"),
    JSON.stringify(
      {
        format_version: 2,
        header: { name: "Silkport init", description: "Java ワールドのエンティティとスコアを復元する（Silkport が生成）", uuid, version, min_engine_version: MIN_ENGINE_VERSION },
        modules: [
          { type: "script", language: "javascript", uuid: stableUuid("module:", script, ":", datapackData, ":", storageData, rewrites.length ? JSON.stringify(rewrites) : ""), version, entry: rewrites.length ? "scripts/rewrites.js" : "scripts/main.js" },
          { type: "data", uuid: stableUuid(`entities:${uuid}`), version },
        ],
        dependencies: [{ module_name: "@minecraft/server", version: SCRIPT_API_VERSION }, { module_name: "@minecraft/server-ui", version: SCRIPT_UI_VERSION }, mannequin, ...(dependency ? [dependency] : [])],
      },
      null,
      2,
    ),
  );
  if (recipes?.files.length) {
    mkdirSync(join(dir, "recipes"));
    for (const [index, [, definition]] of recipes.files.entries()) writeFileSync(join(dir, "recipes", `${index}.json`), JSON.stringify(definition));
    mkdirSync(join(dir, "items"));
    // Without any component, BE ignores the category and lists the item in the creative inventory (#1601). The icon is a built-in texture.
    writeFileSync(join(dir, "items", "recipe_lock.json"), JSON.stringify({format_version: "1.21.0", "minecraft:item": {
      description: {identifier: recipeLockItem, menu_category: {category: "none"}}, components: {"minecraft:icon": "paper"},
    }}));
  }
  // Scripts can only make black banners themselves, and any player can bring one (#1468).
  for (const [path, table] of [...(loot?.files ?? []), [`loot_tables/${bannerTablePath}.json`, bannerTable()] as const]) {
    mkdirSync(dirname(join(dir, path)), {recursive: true});
    writeFileSync(join(dir, path), JSON.stringify(table));
  }
  // A painting of a template is placed, and a new variant replaces it, from one structure per variant and facing (#1181).
  const paintings = loads?.templateContents?.some(([, contents]) => contents.paintings?.length) ? paintingStructures() : [];
  // The runtime places what BE's summon refuses from structures too (#964).
  const placed = new Map([...paintings, ...frameStructures([chains, datapacks, signClicks], new Map(itemIds), new Map((datapacks?.packs ?? []).flatMap(pack => Object.entries(pack.lootTables ?? {}))), entities), ...summonStructures(commands, fallingBlocks([chains, datapacks, signClicks])), ...movingBlockStructures(movingBlocks.map(({states}) => states))]);
  if (lecterns?.assets.size || templates?.size || placed.size) {
    const structures = join(dir, "structures");
    const assets = [...(lecterns?.assets ?? [])].map(([name, bytes]) => [`je2be:${name}`, bytes] as const);
    for (const [id, bytes] of [...assets, ...(templates ?? []), ...placed]) {
      const [namespace, name] = id.includes(":") ? id.split(":") as [string, string] : ["je2be", id];
      const file = join(structures, namespace, `${name}.mcstructure`);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, bytes);
    }
  }
  cpSync(RUNTIME_HOST_BUNDLE, join(dir, "scripts", "main.js"));
  writeFileSync(join(dir, "scripts", "data.js"), scriptData);
  writeFileSync(join(dir, "scripts", "datapacks.js"), `export const datapacks = ${datapackData || '{"schemaVersion":1,"packs":[]}'};\n`);
  writeFileSync(join(dir, "scripts", "storage.js"), `export const storage = ${storageData};\n`);
  if (rewrites.length) {
    // The entry registers the implementations before the world loads; the runtime bundle stays the same (#1152).
    mkdirSync(join(dir, "scripts", "rewrites"));
    const lines = rewrites.map(({id, functions, code}, index) => {
      writeFileSync(join(dir, "scripts", "rewrites", `${index}.js`), code);
      return [`import rewrite${index} from "./rewrites/${index}.js";`, `registerRewrite(${JSON.stringify(id)}, ${JSON.stringify(functions)}, rewrite${index});`] as const;
    });
    writeFileSync(join(dir, "scripts", "rewrites.js"), ['import { registerRewrite } from "./main.js";', ...lines.map(([load]) => load), ...lines.map(([, register]) => register), ""].join("\n"));
  }
  registerWorldPack(worldDir, "behavior", {pack_id: uuid, version});
  return {commands: warnings, resources: resourceIssues};
}

/** The UUID of the init pack's script module, under which Bedrock saves the dynamic properties of items. */
export function initScriptModule(worldDir: string): string {
  const manifest = JSON.parse(readFileSync(join(worldDir, "behavior_packs", "je2be_init", "manifest.json"), "utf8")) as { modules: { type: string; uuid: string }[] };
  return manifest.modules.find(({ type }) => type === "script")!.uuid;
}

/** 出力ワールドのコマンド設定と保存済みの初期設定を反映する。 */
export function configureOutputWorld(worldDir: string, settings?: ReadonlyMap<string, NbtTag>): void {
  const file = join(worldDir, "level.dat");
  const level = readBedrockLevelDat(new Uint8Array(readFileSync(file)));
  const root = level.root.tag.value;
  for (const key of ["cheatsEnabled", "commandsEnabled", "commandblocksenabled"]) root.set(key, nbt.byte(1));
  for (const [key, value] of settings ?? []) root.set(key, value);
  writeFileSync(file, writeBedrockLevelDat(level));
}
