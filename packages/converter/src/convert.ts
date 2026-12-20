import { displayModelProperty, displayTypes, paintingStructures } from "@je2be/core";
import { interactionDefinition } from "./interaction-pack.ts";
import { visitSerializedCommands } from "./serialized-commands.ts";
import { LecternStructures } from "./lectern-structures.ts";
// Java ワールドを BE ワールドに変換する（#61、design.md 4章・5.10）。
// 地形・ブロック・コマンドブロック・額縁・絵画は Chunker に任せ、スコアとほかの対応エンティティは、
// BE の初回読み込み時に書き込むビヘイビアーパック（初期化パック）として出す。
// コマンドブロックのコマンドは、Chunker に渡す前の Java ワールドのコピーで BE の書き方に書き換える（#62）。
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { initPackDataModule, inRestoreOrder, isSupportedCriterion, loadDatapacks, objectiveEntry, RuntimeState, scriptItemMappings, nbt, serializeStorage, readBedrockLevelDat, writeBedrockLevelDat, type BlockReadMappings, type Datapacks, type InitPackData, type RuntimeBlockTable, type ItemMapping, type MappingTables, type NbtTag, type ObjectiveScores, type PlacedEntity, type RuntimeChain, type SavedForceloadArea, type SavedTeam, type ContainerLockTable, type LoadBlockTable, type SignClickTable, type TemplateContents } from "@je2be/core";
import { unavailableTemplates } from "./load-blocks.ts";
import { DEFAULT_CHUNKER_FORMAT, MIN_ENGINE_VERSION, SCRIPT_API_VERSION, SCRIPT_UI_VERSION } from "./bedrock-target.ts";
import { runChunker } from "./chunker-process.ts";
import { terrainCommandMappings, writeChunkerBlockMappings } from "./chunker-block-mappings.ts";
import { prepareWorldCommands, type CommandRewriteReport, type RewriteResources } from "./command-rewrite.ts";
import { executorDiagnostics } from "./executor-lines.ts";
import { collectDatapacks } from "./datapacks.ts";
import { collectDisplayModels, writeDisplayPack, type DisplayCommandWarning } from "./display-pack.ts";
import { collectInitialGameRules, type InitialGameRulesReport } from "./initial-game-rules.ts";
import { collectInitialWorldSettings, type DifficultyLockWarning } from "./initial-world-settings.ts";
import { assertMappingNotices, writeMappingNotices } from "./license-notices.ts";
import { JavaWorld, type CustomDimension, type GeneratedStructures, type SavedWorldBorder, type WorldResourcePack } from "./java-world.ts";
import { collectSavedForceload, type SavedForceloadReport } from "./saved-forceload.ts";
import { assertPlainWorldTree, copyWorldTree } from "./world-copy.ts";
import { recipeLockItem, type ConvertedRecipes } from "./recipes.ts";
import { registerWorldPack, stableUuid } from "./world-packs.ts";
import { collectPlacedEntities, type PlacedEntityReport } from "./placed-entities.ts";
import type { BedrockRewrite } from "./bedrock-rewrites.ts";
import type { Tier3Result } from "./tier3-rewrites.ts";
import { restorePlacedItems, type PlacedItemReport, type PlacedItemRestore } from "./placed-items.ts";
import type { SavedBlockIssue, SavedBlocks } from "./saved-blocks.ts";
import { resolveSavedLoot, writeSavedLoot, type SavedLoot } from "./saved-loot.ts";
import { TemplateStructures, type GeneratedStructureIssue } from "./template-structures.ts";

export { DEFAULT_CHUNKER_FORMAT, SCRIPT_API_VERSION };
/** 初期化パックが一度だけ動いたことを記録する動的プロパティ */
export const INIT_PROPERTY = "je2be:initialized";
/** 初期化を終えたときにコンテンツログへ出す印 */
export const INIT_LOG_MARK = "[je2be] initialized";
export const RUNTIME_HOST_BUNDLE = new URL("../../runtime-host/pack/scripts/main.js", import.meta.url);

export interface ConvertOptions {
  /** java コマンドのパス（Chunker を動かす） */
  java: string;
  /** Chunker の CLI の jar */
  chunkerJar: string;
  /** Chunker の出力形式（既定 BEDROCK_R26_60） */
  format?: string;
  /** コマンドの書き換えに使う文法・対応表。省略するとコマンドを書き換えない */
  rewrite?: RewriteResources;
  /**
   * javaDir が呼び出し側の作った安全な作業コピーで、変換中に書き換えてよいとき true（#626）。
   * ワールド全体の2回目のコピーを省く。省略時は原本を汚さないよう作業コピーを作る。
   */
  ownedInput?: boolean;
  /** Tier3 の BE 側の実装（#1152）。置き換える関数の Java の本文は、入力のコピーで空にしておく */
  bedrockRewrites?: readonly BedrockRewrite[];
}

export interface SkippedScore {
  objective: string;
  participant: string;
  reason: string;
}

/** 保存済みの目的変数の設定のうち、ランタイムが再現しないもの（#855） */
export interface UnsupportedObjective {
  objective: string;
  kind: "criterion" | "render_type";
  /** 保存されている値（CriteriaName・RenderType） */
  value: string;
}

export interface ConvertReport {
  rewrites?: Tier3Result[];
  /** 初期化パックに入れた目的変数と参加者の数 */
  scores: { objectives: number; participants: number; skipped: SkippedScore[];
    /** 値は移すが、判定基準か描画の種類を再現しない目的変数（#855） */
    unsupported?: UnsupportedObjective[];
    /** プレイヤーが /trigger で変える目的変数（保存済みと、関数・コマンドブロックで追加するもの）。BE では /je2be:trigger で入力する（#724） */
    triggers?: string[];
    /** scoreboard.dat に保存されたチーム。BE ワールドには移さない（#642） */
    teams?: SavedTeam[] };
  storage: { entries: number; errors: { source: string; reason: string }[] };
  gameRules?: InitialGameRulesReport;
  difficultyLock?: DifficultyLockWarning;
  /** 既定から変えられたワールドボーダー。BE には移さない（#867） */
  worldBorders?: SavedWorldBorder[];
  entities: PlacedEntityReport;
  savedForceload?: SavedForceloadReport;
  /** 入力ワールドにある、BE にないディメンション。地形もエンティティも移さない（#656） */
  customDimensions?: CustomDimension[];
  /** 入力ワールドに同梱されたリソースパック。BE ワールドには入れない（#669） */
  resourcePacks?: WorldResourcePack[];
  /** 入力ワールドの generated/ に保存された構造物の一覧（#669） */
  generatedStructures?: GeneratedStructures[];
  /** 対応表で構造物を変換したときの警告。空なら検出した全構造物を変換できた。 */
  generatedStructureIssues?: GeneratedStructureIssue[];
  datapacks: ReturnType<typeof collectDatapacks>["report"];
  displayCommands?: DisplayCommandWarning[];
  /** 容器・書見台に置かれたアイテムのうち、Chunker の変換で失われるデータ（#842。rewrite を渡したときだけ） */
  placedItems?: PlacedItemReport;
  /** 書見台の開いたページと容器のルートテーブルのうち、Java と同じにならないもの（#952。rewrite を渡したときだけ） */
  savedBlocks?: SavedBlockIssue[];
  /** コマンドブロックの書き換え（rewrite を渡したときだけ） */
  commands?: CommandRewriteReport;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** UUID のスコアを、再配置時に BE のエンティティへ設定する。chunkerUuids は Chunker に渡した額縁・絵画の UUID。 */
export function selectScores(scores: ObjectiveScores[], entities: PlacedEntity[] = [], chunkerUuids: ReadonlySet<string> = new Set()): { objectives: ObjectiveScores[]; skipped: SkippedScore[] } {
  const byUuid = new Map(entities.filter((e) => e.uuid).map((e) => [e.uuid, e]));
  const skipped: SkippedScore[] = scores.flatMap(o => (o.displayLoss ?? []).map(reason => ({objective: o.objective, participant: "表示設定", reason})));
  const objectives = scores.map((o) => ({
    ...o,
    scores: o.scores.filter((s) => {
      if (!UUID.test(s.participant)) return true;
      const entity = byUuid.get(s.participant.toLowerCase());
      if (entity) entity.scores.push([o.objective, s.score]);
      else skipped.push({ objective: o.objective, participant: s.participant, ...(chunkerUuids.has(s.participant.toLowerCase())
        ? { reason: "Chunker に渡した額縁・絵画のスコアは引き継がれない" } : { reason: "UUID に対応する再配置対象がない" }) });
      return false;
    }),
  }));
  return { objectives, skipped };
}

/** 保存済みの目的変数から、ランタイムが再現しない判定基準と描画の種類を拾う。判定基準の対応範囲は scoreboard objectives add と同じ（#855） */
export function unsupportedObjectives(objectives: readonly ObjectiveScores[]): UnsupportedObjective[] {
  return objectives.flatMap(({ objective, criterion, renderType }): UnsupportedObjective[] => [
    ...(criterion !== undefined && !isSupportedCriterion(criterion) ? [{ objective, kind: "criterion" as const, value: criterion }] : []),
    ...(renderType !== undefined ? [{ objective, kind: "render_type" as const, value: renderType }] : []),
  ]);
}

/** 行頭か `execute ... run`・`return run` の後ろにある、trigger の目的変数の追加。文章の中の同じ文字列は拾わない */
const rawTriggerObjective = /^\s*\/?(?:(?:execute .*?|return) run )*scoreboard objectives add (\S+) trigger(?:\s|$)/;

/** 保存済みの trigger の目的変数と、解析済みの命令（runtime）・命令の原文（sources）が trigger として追加する目的変数 */
export function triggerObjectives(objectives: readonly ObjectiveScores[], runtime: unknown, sources: readonly string[] = []): string[] {
  const names = new Set(objectives.filter(o => o.criterion === "trigger").map(o => o.objective));
  visitSerializedCommands(runtime, serialized => serialized.includes("objectives") && serialized.includes("trigger"), ({ name, nodes }, macro) => {
    if (name !== "scoreboard" || nodes[0]?.name !== "objectives" || nodes[1]?.name !== "add") return;
    const text = (argument: string) => {
      const node = nodes.find(node => node.kind === "argument" && node.name === argument);
      // マクロの穴には仮の値が入っている。実際の名前は変換時に分からない。
      if (!node || macro?.arguments.some(slot => slot.start === node.start)) return undefined;
      const value = node.value;
      return value && "value" in value && typeof value.value === "string" ? value.value : undefined;
    };
    const objective = text("objective");
    if (objective && text("criteria") === "trigger") names.add(objective);
  });
  for (const source of sources) {
    const match = rawTriggerObjective.exec(source);
    if (match) names.add(match[1]!);
  }
  return [...names].sort();
}

/** 初期化パックと、使用する表示モデルがある場合はリソースパックをワールドに登録する。 */
export function writeInitPack(worldDir: string, objectives: ObjectiveScores[], entities: PlacedEntity[] = [], datapacks?: Datapacks, storageData = "[]", nativeCommands: [string, string][] = [], chains: Record<string, RuntimeChain> = {}, items: readonly ItemMapping[] = [], lecterns?: LecternStructures, blockStates?: BlockReadMappings, macroBlocks?: RuntimeBlockTable, signClicks: SignClickTable = [], savedForceload: SavedForceloadArea[] = [], templates?: ReadonlyMap<string, Uint8Array>, containerLocks: ContainerLockTable = [], loads?: Pick<InitPackData, "loadBlocks" | "structureTemplates" | "templateContents">, recipes?: ConvertedRecipes, rewrites: readonly BedrockRewrite[] = [], maxBlockModifications?: number, loot?: Pick<SavedLoot, "runtime" | "files">): DisplayCommandWarning[] {
  // LOAD blocks bring their own entities, with other models and sizes (#1067).
  const templateEntities = (loads?.templateContents ?? []).flatMap(([, contents]) => contents.entities);
  const {catalog, warnings} = collectDisplayModels([...entities, ...templateEntities], chains, datapacks);
  const datapackData = datapacks ? JSON.stringify(datapacks) : "";
  const {modelIds, counts, dependency} = writeDisplayPack(worldDir, catalog);
  const itemIds = scriptItemMappings(items);
  const scriptData = initPackDataModule({
    objectives: objectives.map(objectiveEntry), entities: inRestoreOrder(entities), nativeCommands, chains, itemIds,
    lecternIds: [...(lecterns?.ids ?? [])], signClicks, ...(containerLocks.length && {containerLocks}), ...(loot?.runtime.length && {savedLoot: loot.runtime}), ...loads, ...(blockStates && {blockStates}), ...(macroBlocks && {macroBlocks}), ...(recipes && {recipes: recipes.known}),
    ...(savedForceload.length && {savedForceload}),
    ...(maxBlockModifications !== undefined && {maxBlockModifications}),
    ...(modelIds.length && {displayModels: modelIds}),
  });
  const script = readFileSync(RUNTIME_HOST_BUNDLE, "utf8") + scriptData;
  const templateIds = templates?.size ? JSON.stringify([...templates].sort(([a], [b]) => a.localeCompare(b))
    .map(([id, bytes]) => [id, createHash("sha256").update(bytes).digest("hex")])) : "";
  const uuid = stableUuid("pack:", script, ":", datapackData, ":", storageData, dependency ? `:${dependency.uuid}` : "", templateIds, recipes?.files.length ? JSON.stringify(recipes.files) : "", loot?.files.length ? JSON.stringify(loot.files) : "", rewrites.length ? JSON.stringify(rewrites) : "");
  const dir = join(worldDir, "behavior_packs", "je2be_init");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(join(dir, "entities"), {recursive: true});
  cpSync(new URL("../../runtime-host/pack/entities/marker.json", import.meta.url), join(dir, "entities", "marker.json"));
  cpSync(new URL("../../runtime-host/pack/entities/armor_stand.json", import.meta.url), join(dir, "entities", "armor_stand.json"));
  writeFileSync(join(dir, "entities", "interaction.json"), JSON.stringify(interactionDefinition({placed: [...entities, ...templateEntities].map(e => e.interactionNbt), commands: [chains, datapacks]})));
  for (const kind of displayTypes) {
    const definition = JSON.parse(readFileSync(new URL("../../runtime-host/pack/entities/marker.json", import.meta.url), "utf8"));
    const description = definition["minecraft:entity"].description;
    description.identifier = `je2be:${kind}`;
    if (kind !== "text_display" && counts.has(kind)) description.properties = {
      [displayModelProperty]: {type: "int", range: [0, counts.get(kind)!], default: 0, client_sync: true},
    };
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
        dependencies: [{ module_name: "@minecraft/server", version: SCRIPT_API_VERSION }, { module_name: "@minecraft/server-ui", version: SCRIPT_UI_VERSION }, ...(dependency ? [dependency] : [])],
      },
      null,
      2,
    ),
  );
  if (recipes?.files.length) {
    mkdirSync(join(dir, "recipes"));
    for (const [index, [, definition]] of recipes.files.entries()) writeFileSync(join(dir, "recipes", `${index}.json`), JSON.stringify(definition));
    mkdirSync(join(dir, "items"));
    writeFileSync(join(dir, "items", "recipe_lock.json"), JSON.stringify({format_version: "1.21.0", "minecraft:item": {
      description: {identifier: recipeLockItem, menu_category: {category: "none"}}, components: {},
    }}));
  }
  for (const [path, table] of loot?.files ?? []) {
    mkdirSync(dirname(join(dir, path)), {recursive: true});
    writeFileSync(join(dir, path), JSON.stringify(table));
  }
  // A painting of a template is placed, and a new variant replaces it, from one structure per variant and facing (#1181).
  const paintings = loads?.templateContents?.some(([, contents]) => contents.paintings?.length) ? paintingStructures() : [];
  if (lecterns?.assets.size || templates?.size || paintings.length) {
    const structures = join(dir, "structures");
    const assets = [...(lecterns?.assets ?? [])].map(([name, bytes]) => [`je2be:${name}`, bytes] as const);
    for (const [id, bytes] of [...assets, ...(templates ?? []), ...paintings]) {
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
  return warnings;
}

/** The UUID of the init pack's script module, under which Bedrock saves the dynamic properties of items. */
function initScriptModule(worldDir: string): string {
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

/** Read and encode initial storage, retaining per-file and per-entry failures. */
export function collectInitialStorage(source: JavaWorld) {
  const storageErrors: { source: string; reason: string }[] = [];
  const storage = source.storage((file, error) => storageErrors.push({ source: file, reason: String(error) }));
  const storageEntries: { id: string; chunks: string[] }[] = [];
  for (const [id, value] of [...storage].sort(([a], [b]) => a.localeCompare(b))) {
    try {
      if (value.type !== "compound") throw new Error("storage value is not a compound");
      const encoded = serializeStorage(value);
      const chunks: string[] = [];
      let current = "", bytes = 0;
      for (const character of encoded) {
        const size = Buffer.byteLength(character, "utf8");
        if (bytes + size > 32767) { chunks.push(current); current = ""; bytes = 0; }
        current += character; bytes += size;
      }
      if (current) chunks.push(current);
      storageEntries.push({ id, chunks });
    } catch (error) { storageErrors.push({ source: id, reason: String(error) }); }
  }
  return { storageEntries, storageErrors };
}

/** Java ワールド（ディレクトリ）を BE ワールド（ディレクトリ）に変換する */
export function convertWorld(javaDir: string, outDir: string, opts: ConvertOptions): ConvertReport {
  return runConversion(javaDir, opts, outDir);
}

/** Collect conversion diagnostics without running Chunker or producing a BE world. */
export function analyzeWorldConversion(javaDir: string, opts: ConvertOptions): ConvertReport {
  return runConversion(javaDir, { ...opts, ownedInput: false });
}

function runConversion(javaDir: string, opts: ConvertOptions, outDir?: string): ConvertReport {
  // 読み込みより前に、入力ワールド内のシンボリックリンク・特殊ファイルを辿らずに拒否する（#626）。
  assertPlainWorldTree(javaDir);
  const format = opts.format ?? DEFAULT_CHUNKER_FORMAT;
  const tables = opts.rewrite && JSON.parse(readFileSync(opts.rewrite.mappingsJson, "utf8")) as MappingTables;
  if (opts.rewrite) assertMappingNotices(opts.rewrite.mappingsJson);
  const mappings = tables && terrainCommandMappings(tables, opts.chunkerJar, format);
  const source = new JavaWorld(javaDir);
  const generatedStructures = source.generatedStructures();
  const templates = mappings && new TemplateStructures(mappings, tables?.items);
  templates?.addGenerated(javaDir, generatedStructures);
  const lecterns = new LecternStructures(templates?.reservesAssetId);
  const datapacks = collectDatapacks(javaDir, mappings && opts.rewrite ? {mappings, blocksJson: opts.rewrite.blocksJson, ...(opts.rewrite.overrides && {overrides: opts.rewrite.overrides}), lecterns, ...(templates && {templates})} : undefined);
  const datapackData: Datapacks = { schemaVersion: 1, packs: datapacks.packs, ...(datapacks.registryTags && {registryTags: datapacks.registryTags}) };
  const rewrites = opts.bedrockRewrites ?? [];
  if (rewrites.length) {
    const bedrock = [...new Set(rewrites.flatMap(({functions}) => functions))];
    datapackData.bedrock = bedrock;
    // Functions that only the implementations add have no file in any pack.
    const added = bedrock.filter(id => !datapacks.packs.some(pack => Object.hasOwn(pack.functions, id)));
    if (added.length) datapackData.packs = [{functions: Object.fromEntries(added.map(id => [id, []])), tags: {}}, ...datapackData.packs];
  }
  const { settings: rules, report: gameRules, stopSpawners, maxBlockModifications } = collectInitialGameRules(source);
  const initial = collectInitialWorldSettings(source.dir);
  const { storageEntries, storageErrors } = collectInitialStorage(source);
  const version = source.dataVersion();
  // エンティティが terrain region から専用 region に移ったのは Java 1.17。
  const legacy = version === undefined || version < 2724;
  const items = tables?.items ?? [];
  const customDimensions = source.customDimensions();
  const resourcePacks = source.resourcePacks();
  const forceload = collectSavedForceload(source);
  const placed = collectPlacedEntities(source, legacy, version, items, mappings);
  // Frames stay in the copy, but without the data that makes Chunker drop them.
  const hasEntitiesToRemove = placed.report.scheduled > 0 || placed.report.skipped.length > 0 || placed.report.frameItems !== undefined;
  const { objectives, skipped } = selectScores(source.scoreboard(), placed.entities, placed.chunkerUuids);
  const unsupported = unsupportedObjectives(objectives);
  const teams = source.teams();
  const work = !opts.ownedInput && (opts.rewrite || hasEntitiesToRemove || stopSpawners) ? mkdtempSync(join(tmpdir(), "je2be-convert-")) : undefined;
  let mappingsWork: string | undefined;
  try {
    let input = javaDir;
    let commands: CommandRewriteReport | undefined;
    let runtimeChains: Record<string, RuntimeChain> | undefined;
    let signClicks: SignClickTable = [];
    let containerLocks: ContainerLockTable = [];
    let loadBlocks: LoadBlockTable = [];
    let structureTemplates: [string, string][] = [];
    let templateContents: [string, TemplateContents][] = [];
    let placedItems: PlacedItemReport | undefined;
    const itemRestores: PlacedItemRestore[] = [...placed.frameRestores];
    let savedBlocks: SavedBlocks | undefined;
    let savedLoot: SavedLoot | undefined;
    if (work || opts.ownedInput) {
      if (work) {
        input = join(work, "java");
        copyWorldTree(javaDir, input);
      }
      if (hasEntitiesToRemove) new JavaWorld(input).removeEntitiesFromChunkerCopy(legacy);
      if (stopSpawners) new JavaWorld(input).stopSpawnersInChunkerCopy();
      if (opts.rewrite) {
        const prepared = prepareWorldCommands(input, opts.rewrite, mappings, { datapacks: datapackData, nativeCommands: datapacks.nativeCommands, lecterns, functionSites: datapacks.functionSites, savedEntities: () => [...placed.entities, ...datapacks.templates?.entities() ?? []], placeTemplate: datapacks.templates?.rewrite, ...(datapacks.recipes && {recipes: datapacks.recipes.known}) });
        commands = prepared.report;
        datapacks.report.diagnostics.push(...prepared.executorLines);
        runtimeChains = prepared.runtimeChains;
        signClicks = prepared.signClicks;
        containerLocks = prepared.containerLocks;
        placedItems = prepared.placedItems;
        itemRestores.push(...prepared.itemRestores);
        savedBlocks = prepared.savedBlocks;
        savedLoot = resolveSavedLoot(savedBlocks.loot, {
          tables: new Map(datapackData.packs.flatMap(pack => Object.entries(pack.lootTables ?? {}))),
          predicates: new Map(datapackData.packs.flatMap(pack => Object.entries(pack.predicates ?? {}))),
          problems: datapacks.lootProblems, mappings,
        });
        loadBlocks = prepared.loadBlocks;
        if (loadBlocks.length && datapacks.templates) {
          const named = datapacks.templates.named();
          structureTemplates = named.templates;
          const issues = unavailableTemplates(loadBlocks, named);
          if (issues.length) (commands.loadBlocks ??= []).push(...issues);
        }
        const restored = datapacks.templates?.contents({
          restores: loadBlocks.length > 0, withEntities: loadBlocks.some(([, block]) => !block.ignoreEntities),
          tables: new Set(datapackData.packs.flatMap(pack => Object.keys(pack.lootTables ?? {}))),
        });
        if (restored?.issues.length) (commands.loadBlocks ??= []).push(...restored.issues);
        templateContents = restored?.contents ?? [];
      }
    }
    if (!commands) {
      // The world's commands were not read, so every function may have any executor.
      const state = new RuntimeState();
      try { loadDatapacks(state, datapackData); } catch { /* Reported as a function tag cycle; the functions are already loaded. */ }
      datapacks.report.diagnostics.push(...executorDiagnostics(state, datapacks.functionSites, () => undefined));
    }
    let displayCommands: DisplayCommandWarning[] = [];
    // Display model warnings are cautions. All action warnings are available before emitting a BE world.
    if (outDir !== undefined) {
      const chunkerArgs = ["-jar", opts.chunkerJar, "-i", input, "-f", format, "-o", outDir];
      if (format === DEFAULT_CHUNKER_FORMAT) {
        const mappingFile = join(work ?? (mappingsWork = mkdtempSync(join(tmpdir(), "je2be-chunker-mappings-"))), "blocks.json");
        writeChunkerBlockMappings(input, mappingFile);
        chunkerArgs.push("-m", mappingFile);
      }
      runChunker(opts.java, chunkerArgs);
      if (!existsSync(join(outDir, "level.dat"))) throw new Error(`Chunker の出力に level.dat がない: ${outDir}`);
      if (savedLoot) writeSavedLoot(join(outDir, "db"), savedLoot);
      const hasRuntime = datapackData.packs.length > 0 || rewrites.length > 0 || Object.keys(runtimeChains ?? {}).length > 0 || signClicks.length > 0;
      const blockStates = hasRuntime ? mappings?.blockReadMappings() : undefined;
      displayCommands = writeInitPack(outDir, objectives, placed.entities, datapackData, JSON.stringify(storageEntries), datapacks.nativeCommands, runtimeChains, items, lecterns, blockStates, datapacks.macroBlocks, signClicks, forceload.areas, datapacks.templates?.assets, containerLocks, loadBlocks.length ? {loadBlocks, structureTemplates, ...(templateContents.length && {templateContents})} : undefined, datapacks.recipes, rewrites, maxBlockModifications, savedLoot);
      restorePlacedItems(join(outDir, "db"), itemRestores, initScriptModule(outDir));
      // 対応表の使用箇所（地形・コマンド・パックのデータ）によらず、ワールドとパックの両方に置く（#670）。
      if (opts.rewrite) writeMappingNotices(opts.rewrite.mappingsJson, [outDir, join(outDir, "behavior_packs", "je2be_init")]);
      configureOutputWorld(outDir, new Map([...rules, ...initial.settings]));
    }
    const blockIssues = [...savedBlocks?.issues ?? [], ...savedLoot?.issues ?? []];
    const triggers = triggerObjectives(objectives, [runtimeChains, datapackData], commands?.commandBlocks.map(block => block.java));
    return {
      ...(gameRules && { gameRules }),
      ...(initial.difficultyLock && { difficultyLock: initial.difficultyLock }),
      ...(initial.worldBorders.length ? { worldBorders: initial.worldBorders } : {}),
      storage: { entries: storageEntries.length, errors: storageErrors },
      scores: { objectives: objectives.length, participants: objectives.reduce((n, o) => n + o.scores.length, 0)
        + placed.entities.reduce((n, e) => n + e.scores.length, 0), skipped, ...(unsupported.length ? { unsupported } : {}), ...(triggers.length ? { triggers } : {}), ...(teams.length ? { teams } : {}) },
      entities: placed.report,
      ...(forceload.report.scheduled || forceload.report.omitted.length || forceload.report.errors.length ? {savedForceload: forceload.report} : {}),
      ...(customDimensions.length ? { customDimensions } : {}),
      ...(resourcePacks.length ? { resourcePacks } : {}),
      ...(generatedStructures.length ? { generatedStructures } : {}),
      ...(generatedStructures.length && templates ? {generatedStructureIssues: templates.generatedIssues} : {}),
      datapacks: datapacks.report,
      ...(displayCommands.length ? {displayCommands} : {}),
      ...(placedItems ? { placedItems } : {}),
      ...(blockIssues.length ? { savedBlocks: blockIssues } : {}),
      ...(commands ? { commands } : {}),
    };
  } finally {
    if (work) rmSync(work, { recursive: true, force: true });
    if (mappingsWork) rmSync(mappingsWork, { recursive: true, force: true });
  }
}
