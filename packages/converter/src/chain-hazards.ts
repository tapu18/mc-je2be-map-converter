// design.md 5.5 の「静的に検出してレポートに出すもの」（#371）。
// 振り分け（command-chains.ts）の後に、チェーンどうし・比較器との関係から、BE で動きが変わり得る箇所を探す。
// 直し方は Java 側の修正として書く（#117）。検出は保守的で、実行時に同じ tick に動くかまでは確かめない。
import {
  achievableAdvancements, blockAt, blockEntities, child, lootCommandTable, lootConditions, predicateReferences, commandBlockBehind, readAdvancementCommand, selectorNbtReadsItems, toCommandIR,
  type BlockDefaults, type CommandBlockInfo, type CommandIR, type ChainOrder, type CommandParser, type EntitySelector, type JavaFacing, type NbtCompound, type NbtTag, type RuntimeState,
} from "@je2be/core";
import type { ChainDecision } from "./command-chains.ts";

type Pos = [number, number, number];

export type HazardKind =
  /** ランタイムに回したチェーンの成否を、比較器やチェーンの外の条件付きブロックが読む */
  | "runtime_success_read"
  /** 実行フェーズ（BE ネイティブ・即時ランタイム・遅延ランタイム）が違うチェーンが同じ状態を読み書きする */
  | "runtime_native_state"
  /** チャンクをまたぐ独立したリピートチェーンどうしが同じ状態を読み書きする（#18） */
  | "repeat_chunk_state"
  /** 同じチャンクのリピートチェーンどうしが同じ状態を読み書きし、Java の順で動かせない（#1241） */
  | "repeat_block_state"
  /** コマンドブロックを書き換える・置く・複製するコマンド */
  | "command_block_write"
  /** 同じ入力部品で同じ tick に起動するチェーンの Java の順（隣接更新の順）を BE で再現できない（#722） */
  | "input_order";

export interface HazardSite {
  dimension?: string;
  pos?: Pos;
  /** データパックの関数（`名前空間:パス`）。チェーンから呼んだ関数の中なら dimension・pos は呼んだブロック */
  function?: string;
  /** 元の Java のコマンド */
  command?: string;
}

export interface ChainHazard {
  kind: HazardKind;
  at: HazardSite;
  /** 同じ状態を読み書きする他の箇所、成否を読まれるチェーンの先頭など */
  related?: HazardSite[];
  /** 読み書きする状態（`score kills`、`tag t`、`storage demo:data`） */
  state?: string;
  reason: string;
}

export interface Comparator {
  dimension: string;
  pos: Pos;
  facing: JavaFacing | undefined;
}

const DIRS: Record<JavaFacing, Pos> = {
  down: [0, -1, 0], up: [0, 1, 0], north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0],
};
const key = (dimension: string | undefined, pos: readonly number[]) => `${dimension} ${pos.join(",")}`;

/** 比較器はブロックエンティティを持つ。JE の facing は入力側を向く（corpus-survey.servers.test.ts で実測）。 */
export function comparatorsInChunk(chunk: NbtCompound, dimension: string, defaults?: BlockDefaults): Comparator[] {
  const out: Comparator[] = [];
  for (const be of blockEntities(chunk)) {
    const id = child(be, "id");
    if (id?.type !== "string" || id.value !== "minecraft:comparator") continue;
    const coord = (name: string) => { const tag = child(be, name); return tag && typeof tag.value === "number" ? tag.value : NaN; };
    const pos: Pos = [coord("x"), coord("y"), coord("z")];
    const state = blockAt(chunk, ...pos, defaults);
    if (state?.name !== "minecraft:comparator") continue;
    out.push({ dimension, pos, facing: state.properties.facing as JavaFacing | undefined });
  }
  return out;
}

// ---- 状態の読み書き ----

export type StateAccess = { state: string; write: boolean; /** スコアの保持者名。undefined はセレクタなどで誰でもあり得る */ holder?: string; site: HazardSite };
type Access = StateAccess;
type Nodes = CommandIR["context"][number]["nodes"];
type NbtPathNode = Extract<NonNullable<Nodes[number]["value"]>, { kind: "nbtPath" }>["path"][number];

const blockSite = (block: CommandBlockInfo, extra: Partial<HazardSite> = {}): HazardSite =>
  ({ dimension: block.dimension, pos: block.pos, ...(block.command.trim() ? { command: block.command } : {}), ...extra });

/** チェーンのブロックと、そこから呼ぶ関数が読み書きするスコア・タグ・storage。解析できない命令は数えない。 */
export function chainStateAccesses(
  blocks: readonly CommandBlockInfo[],
  parse: (source: string) => CommandIR | undefined,
  functions: RuntimeState,
  site: (block: CommandBlockInfo, extra?: Partial<HazardSite>) => HazardSite = blockSite,
): StateAccess[] {
  const accesses: Access[] = [];
  for (const block of blocks) {
    const ir = block.command.trim() ? parse(block.command.trim()) : undefined;
    if (!ir) continue;
    const visited = new Set<string>();
    const walk = (line: CommandIR, fn: string | undefined) => stateAccesses(line,
      (state, write, holder) => accesses.push({ state, write, ...(holder === undefined ? {} : { holder }), site: site(block, fn ? { function: fn, command: line.source } : {}) }),
      (id, tag) => {
        for (const target of tag ? functions.functionTags.get(id) ?? [] : [id]) {
          if (visited.has(target)) continue;
          visited.add(target);
          // A Tier3 BE implementation may read and write any score, tag, storage, item or block (#1173).
          if (functions.bedrockFunctions.has(target)) accesses.push({ state: anyState, write: true, site: site(block, { function: target }) });
          for (const next of functions.functions.get(target) ?? []) walk(next, target);
        }
      }, functions.advancements, functions.predicates, functions.lootTables);
    walk(ir, undefined);
  }
  return accesses;
}

/** 名前を静的に決められないタグの読み書き（`data modify entity … Tags set from …` など）。すべての `tag <名前>` と重なる（#1138） */
export const anyTag = "tag *";

/** 何を読み書きするか静的にわからない関数（Tier3 の BE 側実装）。すべての状態と重なる（#1173） */
export const anyState = "*（BE 側実装）";

/** 同じ状態か。`anyTag` はどのタグとも、`anyState` はどの状態とも同じとみなす */
export const sameState = (a: string, b: string): boolean =>
  a === b || a === anyState || b === anyState || (a === anyTag && b.startsWith("tag ")) || (b === anyTag && a.startsWith("tag "));

/** 片方が書き、保持者が重なり得る */
export const accessesConflict = (a: StateAccess, b: StateAccess): boolean =>
  (a.write || b.write) && (a.holder === undefined || b.holder === undefined || a.holder === b.holder);

function selectorReads(selector: EntitySelector, add: (state: string, write: boolean, holder?: string) => void) {
  for (const argument of selector.arguments) {
    if (argument.key === "tag" && argument.value.kind === "string" && argument.value.value) add(`tag ${argument.value.value}`, false);
    if (argument.value.kind === "nbt" && argument.value.value.type === "compound") {
      if (selectorNbtReadsItems(argument.value.value)) add("items", false);
      const tags = argument.value.value.value.get("Tags");
      if (tags) for (const name of tagNames(tags) ?? [undefined]) add(name === undefined ? anyTag : `tag ${name}`, false);
    }
    if (argument.value.kind === "advancements") {
      for (const id of Object.keys(argument.value.advancements)) add(`advancement ${id}`, false);
    }
    if (argument.key === "scores" && argument.value.kind === "scores") for (const objective of Object.keys(argument.value.scores)) add(`score ${objective}`, false);
  }
}

const holderOf = (node: Nodes[number] | undefined): string | undefined => node?.value?.kind === "name" && node.value.value !== "*" ? node.value.value : undefined;
const wordOf = (node: Nodes[number] | undefined): string | undefined =>
  node?.value && (node.value.kind === "word" || node.value.kind === "string" || node.value.kind === "name") ? node.value.value : undefined;
const named = (nodes: Nodes, name: string) => nodes.find(node => node.kind === "argument" && node.name === name);

/** ランタイムが扱うブロック NBT（容器の Items・lock・LootTable と LOAD のストラクチャーブロック、#889・#1031・#1032・#1048） */
const managedBlockKeys = ["Items", "lock", "LootTable"];
const managedBlockNbt = (node: Nodes[number]): boolean => {
  const value = node.value;
  if (value?.kind !== "block" || value.nbt?.type !== "compound") return false;
  if (value.id === "minecraft:structure_block" && !value.tag) return value.nbt.value.size > 0;
  return managedBlockKeys.some(key => (value.nbt as NbtCompound).value.has(key));
};

/** タグの名前の一覧。文字列かその list でなければ undefined */
function tagNames(tag: NbtTag): string[] | undefined {
  if (tag.type === "string") return [tag.value];
  if (tag.type === "list" && tag.value.every(item => item.type === "string")) return tag.value.map(item => item.value as string);
}

/**
 * エンティティの NBT のうちタグ（`Tags`）に触れるか。path は `entity <対象>` に続くパス（ルートなら空）。
 * 書く名前を値から決められるのは append・prepend・insert だけで、ほかは全タグとの読み書きにする（#1138）。
 */
function entityTagAccess(path: NbtPathNode[], add: (state: string, write: boolean) => void, write: boolean, value?: NbtTag, operation?: string): void {
  const first = path[0];
  if (first !== undefined && (first.kind !== "key" || first.key !== "Tags")) return;
  if (write && path.length === 1 && value && ["append", "prepend", "insert"].includes(operation ?? "")) {
    const names = tagNames(value);
    if (names) { for (const name of names) add(`tag ${name}`, true); return; }
  }
  if (write && !first && value?.type === "compound" && !value.value.has("Tags")) return;
  add(anyTag, write);
}

/** 1 行のコマンドが読み書きするスコア・タグ・storage。関数呼び出しは `calls` に返す。 */
export function stateAccesses(ir: CommandIR, add: (state: string, write: boolean, holder?: string) => void, calls: (id: string, tag: boolean) => void, advancements?: RuntimeState["advancements"], predicates?: RuntimeState["predicates"], lootTables?: RuntimeState["lootTables"]): void {
  for (const id of predicateReferences(ir)) for (const read of predicates?.stateReads(id) ?? []) add(read.state, false, read.holder);
  const all: Nodes = [...ir.context.flatMap(step => step.nodes), ...(ir.command?.nodes ?? [])];
  for (const node of all) if (node.value?.kind === "selector") selectorReads(node.value.selector, add);
  const storage = (nodes: Nodes, write: (node: Nodes[number]) => boolean) => {
    for (const [index, node] of nodes.entries()) {
      const id = nodes[index + 1];
      if (node.kind === "literal" && node.name === "storage" && id?.value?.kind === "resource") add(`storage ${id.value.id}`, write(id));
    }
  };
  /** 容器の中身はアイテムの操作（give・item・clear）とも共有する */
  const isBlock = (node: Nodes[number] | undefined) => node?.kind === "literal" && node.name === "block";
  const isEntity = (node: Nodes[number] | undefined) => node?.kind === "literal" && node.name === "entity";
  const pathAfter = (nodes: Nodes, index: number): NbtPathNode[] => {
    const path = nodes[index + 2]?.value;
    return path?.kind === "nbtPath" ? path.path : [];
  };
  for (const step of ir.context) {
    if (step.kind === "store") {
      if (isBlock(step.nodes[1])) add("items", true);
      if (isEntity(step.nodes[1])) entityTagAccess(pathAfter(step.nodes, 1), add, true);
      const bossbar = step.nodes[1]?.name === "bossbar" && step.nodes[2]?.value?.kind === "resource" ? step.nodes[2].value.id : undefined;
      if (bossbar) add(`bossbar ${bossbar}`, true);
      const objective = wordOf(named(step.nodes, "objective"));
      if (step.nodes[1]?.name === "score" && objective) add(`score ${objective}`, true, holderOf(named(step.nodes, "targets")));
      storage(step.nodes, () => true);
    }
    if (step.kind === "if" || step.kind === "unless") {
      const head = step.nodes[0]?.name;
      if (head === "score") {
        for (const [objective, holder] of [["targetObjective", "target"], ["sourceObjective", "source"]] as const) {
          const name = wordOf(named(step.nodes, objective));
          if (name) add(`score ${name}`, false, holderOf(named(step.nodes, holder)));
        }
      }
      if (head === "data") storage(step.nodes, () => false);
      if (head === "data" && isBlock(step.nodes[1]) || head === "block" && step.nodes.some(managedBlockNbt)) add("items", false);
      if (head === "data" && isEntity(step.nodes[1])) {
        const path = pathAfter(step.nodes, 1), root = path[0]?.kind === "filter" ? path[0].filter : undefined;
        entityTagAccess(path, add, false);
        if (root?.type === "compound" && selectorNbtReadsItems(root)) add("items", false);
      }
      if (head === "items") add("items", false);
      if (head === "function" && step.nodes[1]?.value?.kind === "resource") calls(step.nodes[1].value.id, step.nodes[1].value.tag);
    }
  }
  const command = ir.command;
  if (!command) return;
  const nodes = command.nodes;
  if (command.name === "give" || command.name === "item" || command.name === "clear") {
    const max = named(nodes, "maxCount")?.value;
    add("items", command.name !== "clear" || max?.kind !== "number" || max.value !== 0);
  }
  if (command.name === "loot") {
    if (nodes[0]?.name !== "spawn") add("items", true);
  }
  // What the command itself achieves runs its reward in the same phase (#1239).
  if (advancements) for (const id of achievableAdvancements(command, advancements.definitions)) {
    const reward = advancements.definitions.get(id)!.reward;
    if (!reward) continue;
    add(`advancement ${id}`, true);
    calls(reward, false);
  }
  const table = lootCommandTable(ir);
  if (table !== undefined && lootTables) for (const condition of lootConditions(table, lootTables)) {
    for (const read of predicates?.stateReads(condition) ?? []) add(read.state, false, read.holder);
  }
  if (command.name === "return" && command.run) return stateAccesses(command.run, add, calls, advancements, predicates, lootTables);
  if (command.name === "function" && nodes[0]?.value?.kind === "resource") return calls(nodes[0].value.id, nodes[0].value.tag);
  const advancement = readAdvancementCommand(ir);
  if (advancement && advancements) {
    const holder = advancement.target.kind === "name" ? advancement.target.value : undefined;
    for (const id of advancements.select(advancement.mode, advancement.id)) {
      add(`advancement ${id}`, true, holder);
      const reward = advancement.grant && advancements.definitions.get(id)?.reward;
      if (reward) calls(reward, false);
    }
  }
  if (command.name === "scoreboard" && nodes[0]?.name === "players") {
    const sub = nodes[1]?.name;
    const objective = wordOf(named(nodes, "objective"));
    if (objective) add(`score ${objective}`, ["set", "add", "remove", "reset", "enable"].includes(sub ?? ""), holderOf(named(nodes, "targets") ?? named(nodes, "target")));
    if (sub === "operation") {
      const target = wordOf(named(nodes, "targetObjective"));
      const source = wordOf(named(nodes, "sourceObjective"));
      if (target) add(`score ${target}`, true, holderOf(named(nodes, "targets")));
      if (source) add(`score ${source}`, false, holderOf(named(nodes, "source")));
    }
  }
  if (command.name === "scoreboard" && nodes[0]?.name === "objectives" && ["add", "remove"].includes(nodes[1]?.name ?? "")) {
    const objective = wordOf(named(nodes, "objective"));
    if (objective) add(`score ${objective}`, true);
  }
  if (command.name === "tag" && ["add", "remove"].includes(nodes[1]?.name ?? "")) {
    const name = wordOf(named(nodes, "name"));
    if (name) add(`tag ${name}`, true);
  }
  if (command.name === "data") {
    const sub = nodes[0]?.name;
    storage(nodes, node => sub !== "get" && node.name === "target");
    if (isBlock(nodes[1])) add("items", sub !== "get");
    else if (nodes.some((node, index) => isBlock(node) && ["from", "string"].includes(nodes[index - 1]?.name ?? ""))) add("items", false);
    if (isEntity(nodes[1])) {
      if (sub === "merge") { const merged = named(nodes, "nbt")?.value; entityTagAccess([], add, true, merged?.kind === "nbt" ? merged.value : undefined); }
      else if (sub === "modify") {
        const operation = nodes.find((node, index) => index > 2 && node.kind === "literal")?.name;
        const literal = named(nodes, "value")?.value;
        entityTagAccess(pathAfter(nodes, 1), add, true, literal?.kind === "nbt" ? literal.value : undefined, operation);
      } else entityTagAccess(pathAfter(nodes, 1), add, sub === "remove");
    }
    for (const [index, node] of nodes.entries()) {
      if (index > 1 && isEntity(node) && ["from", "string"].includes(nodes[index - 1]?.name ?? "")) entityTagAccess(pathAfter(nodes, index), add, false);
    }
  }
  if (command.name === "bossbar" && nodes[1]?.value?.kind === "resource") add(`bossbar ${nodes[1].value.id}`, nodes[0]?.name !== "get");
  if (command.name === "setblock" && nodes.some(managedBlockNbt)) add("items", true);
}

// ---- コマンドブロックの書き換え ----

const COMMAND_BLOCKS = new Set(["minecraft:command_block", "minecraft:chain_command_block", "minecraft:repeating_command_block"]);
/** コマンドブロックの動作を変えるブロックエンティティの項目 */
const COMMAND_BLOCK_KEYS = new Set(["Command", "auto", "powered", "conditionMet", "SuccessCount"]);
/** 実行位置を変える execute のサブコマンド。これがあると座標を静的に決めない */
const MOVES = new Set(["positioned", "at", "align", "in", "anchored", "rotated", "facing"]);

type Box = { min: Pos; max: Pos };

function resolve(node: Nodes[number] | undefined, origin: Pos | undefined): Pos | undefined {
  if (!origin || node?.value?.kind !== "coordinates") return undefined;
  const coordinates = node.value.coordinates;
  if (coordinates.length !== 3 || coordinates.some(c => c.kind === "local")) return undefined;
  return coordinates.map((c, axis) => Math.floor(c.kind === "absolute" ? c.value : origin[axis]! + c.value)) as Pos;
}
const box = (a: Pos, b: Pos): Box => ({ min: a.map((v, i) => Math.min(v, b[i]!)) as Pos, max: a.map((v, i) => Math.max(v, b[i]!)) as Pos });

/** NBT のパスや値がコマンドブロックの項目に触れるか */
function touchesCommandBlockKeys(nodes: Nodes): boolean {
  return nodes.some(node => {
    const value = node.value;
    if (value?.kind === "nbtPath") return value.path[0]?.kind === "key" && COMMAND_BLOCK_KEYS.has(value.path[0].key);
    if (value?.kind === "nbt" && value.value.type === "compound" && node.name === "nbt") return [...value.value.value.keys()].some(k => COMMAND_BLOCK_KEYS.has(k));
    return false;
  });
}

/** origin のない commandBlockWrite が理由を返す行に必ず含まれる語。含まない行は復元せずに飛ばす（#936） */
const mayWriteCommandBlock = (serialized: string): boolean =>
  serialized.includes("command_block") || serialized.includes('"block"') && [...COMMAND_BLOCK_KEYS].some(key => serialized.includes(`"${key}"`));

/**
 * コマンドブロックを書き換える・置く・複製するかを調べ、理由を返す。
 * origin はコマンドブロックの位置。関数の中では undefined にし、座標は解決しない。
 */
export function commandBlockWrite(ir: CommandIR, origin: Pos | undefined, inBox: (box: Box) => boolean): string | undefined {
  const fixed = ir.context.some(step => MOVES.has(step.kind)) ? undefined : origin;
  const at = (node: Nodes[number] | undefined) => { const pos = resolve(node, fixed); return pos ? inBox(box(pos, pos)) : false; };
  const nbtWrite = (nodes: Nodes, target: Nodes[number] | undefined) => {
    if (at(target)) return "コマンドブロックの NBT を書き換える";
    if (touchesCommandBlockKeys(nodes)) return "ブロックの NBT のうち、コマンドブロックの動作を決める項目（Command など）を書き換える";
  };
  for (const step of ir.context) {
    if (step.kind === "store" && step.nodes[1]?.name === "block") {
      const reason = nbtWrite(step.nodes, named(step.nodes, "target"));
      if (reason) return reason;
    }
  }
  const command = ir.command;
  if (!command) return;
  const nodes = command.nodes;
  if (command.name === "return" && command.run) return commandBlockWrite(command.run, origin, inBox);
  if (command.name === "data" && ["merge", "modify", "remove"].includes(nodes[0]?.name ?? "") && nodes[1]?.name === "block") {
    return nbtWrite(nodes, named(nodes, "target"));
  }
  const block = nodes.find(node => node.value?.kind === "block");
  const places = block?.value?.kind === "block" && !block.value.tag && COMMAND_BLOCKS.has(block.value.id);
  if (command.name === "setblock") {
    if (places) return "コマンドブロックを置く。置いたブロックのコマンドは変換されない";
    if (at(named(nodes, "pos"))) return "コマンドブロックを別のブロックに置き換える";
  }
  if (command.name === "fill") {
    if (places) return "コマンドブロックを置く。置いたブロックのコマンドは変換されない";
    const from = resolve(named(nodes, "from"), fixed);
    const to = resolve(named(nodes, "to"), fixed);
    if (from && to && inBox(box(from, to))) return "コマンドブロックを含む範囲を別のブロックで埋める";
  }
  // 別のディメンションをまたぐ clone（`clone from <次元> …`）は座標を解決しない。
  if (command.name === "clone" && !nodes.some(node => node.kind === "literal" && (node.name === "from" || node.name === "to"))) {
    const begin = resolve(named(nodes, "begin"), fixed);
    const end = resolve(named(nodes, "end"), fixed);
    const destination = resolve(named(nodes, "destination"), fixed);
    if (begin && end && inBox(box(begin, end))) return "コマンドブロックを複製する。複製先は変換したコマンド（起動口や無効化した後続を含む）になる";
    if (begin && end && destination) {
      const size = end.map((v, i) => Math.abs(v - begin[i]!)) as Pos;
      if (inBox(box(destination, destination.map((v, i) => v + size[i]!) as Pos))) return "コマンドブロックがある範囲に複製で上書きする";
    }
  }
}

// ---- 検出 ----

export interface HazardInput {
  blocks: readonly CommandBlockInfo[];
  /** groupCommandChains の順と同じ並びのチェーンの構成と振り分け */
  chains: readonly { blocks: readonly CommandBlockInfo[]; decision: ChainDecision; /** 後に回したリピートの Java での順（#1135） */ order?: ChainOrder }[];
  comparators: readonly Comparator[];
  parser: CommandParser | undefined;
  functions: RuntimeState;
}

/**
 * BE での成否を、比較器やチェーンの外の条件付きブロックが読んでいるチェーン（groups の番号）。後に回すと読めなくなる（#1241）。
 * ランタイムに回したチェーンの2個目以降は、もともと読めないので数えない。
 */
export function chainsReadOutside(
  blocks: readonly CommandBlockInfo[], groups: readonly { blocks: readonly CommandBlockInfo[] }[], decisions: readonly ChainDecision[], comparators: readonly Comparator[],
): Set<number> {
  const at = new Map<string, number>();
  const chainOf = new Map<CommandBlockInfo, number>();
  for (const [chain, group] of groups.entries()) for (const [index, block] of group.blocks.entries()) {
    chainOf.set(block, chain);
    if (index === 0 || decisions[chain]!.status === "native") at.set(key(block.dimension, block.pos), chain);
  }
  const read = new Set<number>();
  for (const { dimension, pos, facing } of comparators) {
    const chain = facing && at.get(key(dimension, pos.map((v, i) => v + DIRS[facing][i]!)));
    if (chain !== undefined) read.add(chain);
  }
  for (const block of blocks) {
    const behind = block.conditional ? commandBlockBehind(block) : undefined;
    const chain = behind && at.get(key(block.dimension, behind));
    if (chain !== undefined && chain !== chainOf.get(block)) read.add(chain);
  }
  return read;
}

export function detectChainHazards(input: HazardInput): ChainHazard[] {
  const hazards: ChainHazard[] = [];
  const parsed = new Map<string, CommandIR | undefined>();
  const parse = (source: string): CommandIR | undefined => {
    if (!input.parser) return undefined;
    if (parsed.has(source)) return parsed.get(source);
    const result = input.parser.parse(source);
    const ir = result.ok ? toCommandIR(source, result.nodes) : undefined;
    parsed.set(source, ir);
    return ir;
  };
  const site = blockSite;

  // 1. ランタイムに回したチェーンの成否を読む箇所
  const runtimeAt = new Map<string, { chain: number; index: number }>();
  for (const [chain, { blocks, decision }] of input.chains.entries()) {
    if (decision.status !== "runtime") continue;
    for (const [index, block] of blocks.entries()) runtimeAt.set(key(block.dimension, block.pos), { chain, index });
  }
  /** 起動口は先頭の成否を返す。先頭の成否がずれるのは丸ごと後に回したチェーンだけ */
  const unreliable = (found: { chain: number; index: number } | undefined) => found && (found.index > 0 || input.chains[found.chain]!.decision.deferred);
  const headOf = (chain: number) => site(input.chains[chain]!.blocks[0]!);
  const chainOfBlock = new Map<CommandBlockInfo, number>();
  for (const [chain, { blocks }] of input.chains.entries()) for (const block of blocks) chainOfBlock.set(block, chain);
  for (const comparator of input.comparators) {
    const d = comparator.facing && DIRS[comparator.facing];
    if (!d) continue;
    const found = runtimeAt.get(key(comparator.dimension, comparator.pos.map((v, i) => v + d[i]!)));
    if (!unreliable(found)) continue;
    hazards.push({ kind: "runtime_success_read", at: { dimension: comparator.dimension, pos: comparator.pos }, related: [headOf(found!.chain)],
      reason: found!.index > 0
        ? "比較器が、ランタイムに回したチェーンの 2 個目以降のブロックを読む。BE ではこのブロックを無効化するため、比較器は点灯しない"
        : "比較器が、tick の最後にランタイムで実行するチェーンの先頭を読む。BE では先頭が失敗を返すため、比較器は点灯しない" });
  }
  for (const block of input.blocks) {
    if (!block.conditional) continue;
    const behind = commandBlockBehind(block);
    if (!behind) continue;
    const found = runtimeAt.get(key(block.dimension, behind));
    if (!found || chainOfBlock.get(block) === found.chain || !unreliable(found)) continue;
    hazards.push({ kind: "runtime_success_read", at: site(block), related: [headOf(found.chain)],
      reason: found.index > 0
        ? "条件付きブロックが、ランタイムに回したチェーンの 2 個目以降のブロックの成否を読む。BE ではこのブロックを無効化するため、条件付きブロックは動かない"
        : "条件付きブロックが、tick の最後にランタイムで実行するチェーンの先頭の成否を読む。BE では先頭が失敗を返すため、条件付きブロックは動かない" });
  }

  // 4. コマンドブロックを書き換えるコマンド
  const boxes = new Map<string, Pos[]>();
  for (const block of input.blocks) {
    const list = boxes.get(block.dimension);
    if (list) list.push(block.pos); else boxes.set(block.dimension, [block.pos]);
  }
  for (const block of input.blocks) {
    const ir = block.command.trim() ? parse(block.command.trim()) : undefined;
    if (!ir) continue;
    const positions = boxes.get(block.dimension) ?? [];
    const reason = commandBlockWrite(ir, block.pos, b => positions.some(p => p.every((v, i) => v >= b.min[i]! && v <= b.max[i]!)));
    if (reason) hazards.push({ kind: "command_block_write", at: site(block), reason });
  }
  for (const [id, ir] of input.functions.functions.search(mayWriteCommandBlock)) {
    const reason = commandBlockWrite(ir, undefined, () => false);
    if (reason) hazards.push({ kind: "command_block_write", at: { function: id, command: ir.source }, reason });
  }

  // 2・3. 同じ状態を読み書きするチェーン
  const footprints = input.chains.map(({ blocks }) => chainStateAccesses(blocks, parse, input.functions, site));
  const shared = (kind: HazardKind, members: number[], pair: (a: number, b: number) => boolean, reason: (state: string) => string) => {
    const byState = new Map<string, { chain: number; access: Access }[]>();
    const push = (state: string, entry: { chain: number; access: Access }) => {
      const list = byState.get(state);
      if (list) list.push(entry); else byState.set(state, [entry]);
    };
    for (const chain of members) for (const access of footprints[chain]!) push(access.state, { chain, access });
    // 名前を決められないタグ・状態の読み書きは、重なる各状態の組にも入れる
    const wildcards = [anyTag, anyState].map(state => [state, byState.get(state) ?? []] as const);
    for (const [state, list] of byState) {
      const extra = wildcards.flatMap(([wildcard, entries]) => state !== wildcard && sameState(state, wildcard) ? entries : []);
      if (extra.length) list.push(...extra), list.sort((a, b) => a.chain - b.chain);
    }
    for (const [state, list] of [...byState].sort(([a], [b]) => a.localeCompare(b))) {
      const involved = new Map<string, HazardSite>();
      for (const [i, a] of list.entries()) for (const b of list.slice(i + 1)) {
        if (a.chain === b.chain || !pair(a.chain, b.chain) || !accessesConflict(a.access, b.access)) continue;
        // 名前を決められないものどうしは、そのどちらかの状態の組だけで示す
        if (a.access.state !== state && b.access.state !== state) continue;
        for (const s of [a.access.site, b.access.site]) involved.set(JSON.stringify(s), s);
      }
      if (!involved.size) continue;
      const [first, ...rest] = involved.values();
      hazards.push({ kind, at: first!, related: rest, state, reason: reason(state) });
    }
  };
  const status = (chain: number) => input.chains[chain]!.decision.status;
  const phase = (chain: number) => status(chain) === "runtime" && input.chains[chain]!.decision.deferred ? "deferred" : status(chain);
  const runtimeOrNative = input.chains.map((_, i) => i).filter(i => status(i) === "runtime" || status(i) === "native");
  shared("runtime_native_state", runtimeOrNative, (a, b) => phase(a) !== phase(b),
    () => "実行フェーズ（BE コマンド・即時ランタイム・tick の最後のランタイム）が異なるチェーンが同じ状態を読み書きする。同じ tick に動くと、実行時期や BE への書き込みの反映時期の違いにより、読む順序が Java と変わり得る");
  const chunk = (chain: number) => { const head = input.chains[chain]!.blocks[0]!; return `${head.dimension} ${head.pos[0] >> 4},${head.pos[2] >> 4}`; };
  const repeats = input.chains.map((_, i) => i).filter(i => input.chains[i]!.blocks[0]!.kind === "repeat");
  shared("repeat_chunk_state", repeats, (a, b) => chunk(a) !== chunk(b),
    () => "別々のチャンクにあるリピートチェーンが同じ状態を読み書きする。チャンクどうしの実行順は Java・BE とも定まらないため、同じ tick の中の前後が Java と変わり得る");
  // 順位が付いた組は Java の順で動く。フェーズが違う組は runtime_native_state が知らせる。
  const order = (chain: number) => input.chains[chain]!.order?.input;
  shared("repeat_block_state", repeats.filter(chain => status(chain) !== "unsupported"),
    (a, b) => chunk(a) === chunk(b) && phase(a) === phase(b) && (order(a) === undefined || order(a) !== order(b)),
    () => "同じチャンクのリピートチェーンが同じ状態を読み書きする。Java は決まった順に動かすが、BE は順を tick ごとに入れ替えるため、同じ tick の中の前後が Java と変わり得る");
  return hazards;
}
