// 対応表の参照。Node・DOM に依存せず、ゲーム内でも同じ JSON を使う。
import { vinePart } from "../features/block/vine.ts";

export interface JavaBlockState {
  id: string;
  states: Record<string, string>;
}

export interface BedrockBlockState {
  id: string;
  /** 表に明示された状態。BDS が補う既定値を網羅しているとは限らない。 */
  states: Record<string, string | number | boolean>;
}

/** ランタイムが `Block.matches` で確かめる条件。`except` の状態に一致するものは除く */
export interface BedrockBlockCheck extends BedrockBlockState {
  except?: BedrockBlockState["states"];
}

export interface BlockMapping {
  java: JavaBlockState;
  bedrock: BedrockBlockState;
}

/** BE ID → rows using the states visible to a Bedrock block predicate. */
export type BlockReadMappings = Record<string, [bedrockStates: BedrockBlockState["states"], javaId: string, javaStates: JavaBlockState["states"]][]>;

export interface ItemMapping {
  javaId: string;
  bedrockId: string;
  data?: number;
}

/**
 * Reversible Java ↔ Bedrock IDs for ItemStack. A unique target already includes
 * the flattened variant in its ID (#701). For a shared target, only the
 * canonical zero-data Java ID may round-trip through the exposed type ID.
 */
export function scriptItemMappings(items: readonly ItemMapping[]): [string, string][] {
  const targets = new Map<string, number>();
  for (const {bedrockId} of items) targets.set(bedrockId, (targets.get(bedrockId) ?? 0) + 1);
  return items.filter(({javaId, bedrockId, data}) =>
    targets.get(bedrockId) === 1 || javaId === bedrockId && !data
  ).map(({javaId, bedrockId}) => [javaId, bedrockId]);
}

export interface MappingTables {
  schemaVersion: 1;
  source: {
    repository: string;
    revision: string;
    javaVersion: string;
    bedrockVersion: string;
    /** 元ファイルと、状態 ID の順序を復元する JE レポートの SHA-256。 */
    sha256: Record<string, string>;
  };
  blocks: BlockMapping[];
  items: ItemMapping[];
  /** 旧版の生成表にはコマンド用の ID 表がない。 */
  sounds?: Record<string, string>;
  particles?: Record<string, string>;
}

/** キー順と値の型を保持する。JE の部分条件の変換には使わない。 */
export function blockStateKey(block: JavaBlockState | BedrockBlockState): string {
  return JSON.stringify([block.id, Object.keys(block.states).sort().map((k) => [k, block.states[k]])]);
}

export type BlockMappingResult =
  | { status: "mapped"; target: BedrockBlockState; sharedBy: number; waterlogged: boolean; verification: "unverified" }
  | { status: "unknown-block" | "incomplete-state" | "unknown-state" };

/**
 * ブロックの条件（`execute if block` などの部分的な状態）の対応。
 * BE の条件（指定した状態だけを比べる。BDS 1.26.63.1 で実測、#62）が、同じ Java のブロックのうち
 * Java の条件に一致する状態だけ（表の上で）に一致するときに mapped にする。
 */
export type BlockPredicateMappingResult =
  | { status: "mapped"; target: BedrockBlockState; verification: "unverified" }
  | { status: "unknown-block" | "unknown-state" }
  | { status: "inexact"; reason: "multiple-ids" | "overlap" | "collapsed-states" | "waterlogged" }
  /** `target` は、BE で見分けられる別の Java のブロックにも一致する。`except` のどれかに一致するものを除けば正確になる（#1568） */
  | { status: "inexact"; reason: "other-blocks"; target: BedrockBlockState; except: BedrockBlockState["states"][] };

const airIds: ReadonlySet<string> = new Set(["minecraft:air", "minecraft:cave_air", "minecraft:void_air"]);

/** Java の空気。BE ではどれも `minecraft:air` になり見分けられないため、条件では同じブロックとして扱う（#1223） */
export const isAirId = (id: string): boolean => airIds.has(id);

/** `blockPredicate` と同じ条件を、互いに重ならない 1 つ以上の BE の条件で表したもの */
export type BlockPredicateTargets =
  | { status: "mapped"; targets: BedrockBlockState[] }
  | Exclude<BlockPredicateMappingResult, { status: "mapped" }>;

export type ItemMappingResult =
  | { status: "mapped"; target: ItemMapping; sharedBy: number; verification: "unverified" }
  | { status: "unknown-item" };

/** ランタイムの逆引きが BE の状態の外から読む Java の状態。`extended` はピストンの部品から読む（#1421） */
const readOutside = ["waterlogged", "has_book", "extended"];
/** 鐘の `powered` は受けている信号から、つる類の先端と茎は続きの有無から読む（#1569） */
const readApart = (a: JavaBlockState, b: JavaBlockState): boolean =>
  a.id === "minecraft:bell" && b.id === a.id && a.states.powered !== b.states.powered
  || vinePart(a.id) !== undefined && vinePart(b.id) !== undefined && vinePart(a.id) !== vinePart(b.id);
/** ランタイムの逆引きで、同じ BE のブロックの候補に並び得る 2 行か */
const readAlike = (a: BlockMapping, b: BlockMapping): boolean => a.bedrock.id === b.bedrock.id && !readApart(a.java, b.java)
  && Object.entries(a.bedrock.states).every(([k, v]) => !Object.hasOwn(b.bedrock.states, k) || b.bedrock.states[k] === v)
  && readOutside.every((k) => a.java.states[k] === undefined || b.java.states[k] === undefined || a.java.states[k] === b.java.states[k]);

/**
 * BE から読み戻すときに候補にしない Java の状態。ピストンの頭の `short` は BE に残らない。Java では伸縮の間も
 * コマンドから `short=true` が見えないため（piston-head-short.servers.test.ts）、BE の頭は `short=false` とみなす（#1414）。
 */
const neverRead = ({ id, states }: JavaBlockState): boolean => id === "minecraft:piston_head" && states.short === "true";

/**
 * 表の行が書く値のほかに、同じ Java の状態とみなす BE の値（BE のブロック → 状態の名前と、表の値ごとの範囲）。書く値は表のまま。
 * 成長の途中の値は、その値以下で最も進んだ Java の齢とみなす。大釜は、BE のコンパレーターの出力が Java の水位と同じになる値にまとめる
 * （poc/block-values、#1521）。踏まれた木・石系の感圧板は、表の 15 ではなく 1 になる（poc/pressure-plate、#1512）。
 */
const readRanges: Record<string, [state: string, ranges: Record<number, [from: number, to: number]>]> = {
  "minecraft:beetroot": ["growth", { 0: [0, 1], 2: [2, 3], 3: [2, 3], 4: [4, 6] }],
  "minecraft:torchflower_crop": ["growth", { 1: [1, 7], 4: [1, 7] }],
  "minecraft:cauldron": ["fill_level", { 2: [1, 2], 4: [3, 4], 6: [5, 6] }],
};
const isPressedPlate = ({ java, bedrock }: BlockMapping): boolean =>
  java.id.endsWith("_pressure_plate") && java.states.powered === "true" && bedrock.states.redstone_signal === 15;
/** 実の付いた洞窟のツタの先端と茎。先端がなくなっても、残った茎は BE では茎の ID のまま先端になる（#1569） */
const berryVines = ["minecraft:cave_vines_head_with_berries", "minecraft:cave_vines_body_with_berries"];
/**
 * 同じ Java の状態でも BE の値が決まらない状態を除いた、読むときの BE の状態の一覧（#1569、poc/terrain-states）。
 * - 吊り看板：壁付きは `facing_direction`、向きが 16 通りの `attached=true` は `ground_sign_direction` だけが向きを表す。
 *   `attached=false` は `facing_direction` が向きで、`ground_sign_direction` は BE のプレイヤーが置くと 0、変換した地形では Java の `rotation`
 * - 鐘の `toggle_bit`：信号が来るたびに反転し、信号の有無を表さない
 * - つる類の茎の齢：先端だったときの値が残る
 */
function comparedStates({ java, bedrock }: BlockMapping): BedrockBlockState["states"][] {
  const { states } = bedrock;
  const without = (...names: string[]) => Object.fromEntries(Object.entries(states).filter(([k]) => !names.includes(k)));
  if (java.id === "minecraft:bell") return [without("toggle_bit")];
  if (vinePart(java.id) === "stem") return [without("kelp_age", "twisting_vines_age", "weeping_vines_age", "growing_plant_age")];
  if (states.hanging === undefined || !java.id.endsWith("_hanging_sign")) return [states];
  if (java.id.endsWith("_wall_hanging_sign")) return [without("attached_bit", "ground_sign_direction")];
  if (java.states.attached === "true") return [without("facing_direction")];
  return ["4", "8", "12"].includes(java.states.rotation!) ? [states, { ...states, ground_sign_direction: 0 }] : [states];
}
/** 読むときに同じ Java の状態とみなす BE の状態の行 */
function readings(row: BlockMapping): BlockMapping[] {
  const { java, bedrock } = row;
  const berries = berryVines.indexOf(bedrock.id);
  if (berries >= 0) {
    const states: BedrockBlockState["states"] = vinePart(java.id) === "stem" ? {} : { growing_plant_age: Number(java.states.age) };
    return [bedrock.id, berryVines[1 - berries]!].map((id) => ({ java, bedrock: { id, states } }));
  }
  const compared = comparedStates(row);
  if (compared.length > 1 || compared[0] !== bedrock.states) return compared.map((states) => ({ java, bedrock: { id: bedrock.id, states } }));
  const [state, ranges] = isPressedPlate(row) ? ["redstone_signal", { 15: [1, 15] }] as const : readRanges[bedrock.id] ?? [];
  const range = state && (ranges as Record<number, readonly [number, number]>)[bedrock.states[state] as number];
  if (!range) return [row];
  return Array.from({ length: range[1] - range[0] + 1 }, (_, i) => ({ java, bedrock: { id: bedrock.id, states: { ...bedrock.states, [state]: range[0] + i } } }));
}

/**
 * 表の、同じ BE のブロックのどの行でも値が同じ状態。Java の状態の違いを表さず、BE の動作でほかの値になっても同じ Java のブロックなので、
 * 読むときは比べない（葉の `update_bit`、雪の `covered_bit`、カボチャの向きなど。#1521）。
 * `liquid_depth` だけは、ほかの値を流水の ID の行が持つので比べる（#340）。
 */
function uniformStates(rows: readonly BlockMapping[]): Set<string> {
  return new Set(Object.entries(rows[0]!.bedrock.states)
    .filter(([k, v]) => k !== "liquid_depth" && rows.every((r) => r.bedrock.states[k] === v)).map(([k]) => k));
}

/** mapped は表に行があるという意味であり、挙動が等価という判定ではない。 */
export class MappingLookup {
  private blocks = new Map<string, BlockMapping>();
  /** 条件の照合に使う行（predicateBlocks で差し替え、neverRead を除いた後） */
  private rowsByJava = new Map<string, BlockMapping[]>();
  private rowsByBedrock = new Map<string, BlockMapping[]>();
  /** 1 つの Java の状態を、BE の複数の値で読む行 */
  private ranged = new Set<BlockMapping>();
  private properties = new Map<string, string[]>();
  private blockTargets = new Map<string, number>();
  private items = new Map<string, ItemMapping>();
  private scriptItems: ReadonlyMap<string, string>;
  private itemTargets = new Map<string, Map<number, number>>();
  private sounds: ReadonlyMap<string, string>;
  private particles: ReadonlyMap<string, string>;

  /**
   * `predicateBlocks` は条件の照合だけに使う BE の状態（Java の状態ごとに差し替える）。
   * 配置と照合で BE の見え方が違うブロック（BDS で流水の ID が観測されない水・溶岩、#340）に使う。
   */
  constructor(tables: MappingTables, options: { predicateBlocks?: BlockMapping[] } = {}) {
    if (tables.schemaVersion !== 1) throw new Error("unsupported mapping schema");
    const predicate = new Map((options.predicateBlocks ?? []).map((row) => [blockStateKey(row.java), row]));
    this.sounds = new Map(Object.entries(tables.sounds ?? {}));
    this.particles = new Map(Object.entries(tables.particles ?? {}));
    const sameBedrock = new Map<string, BlockMapping[]>();
    for (const row of tables.blocks) {
      const rows = sameBedrock.get(row.bedrock.id);
      if (rows) rows.push(row);
      else sameBedrock.set(row.bedrock.id, [row]);
    }
    const uniform = new Map(Array.from(sameBedrock, ([id, rows]) => [id, uniformStates(rows)]));
    for (const row of tables.blocks) {
      const key = blockStateKey(row.java);
      if (this.blocks.has(key)) throw new Error(`duplicate Java block state: ${key}`);
      this.blocks.set(key, row);
      const match = predicate.get(key) ?? row;
      if (!neverRead(row.java)) {
        const ignored = uniform.get(match.bedrock.id);
        const read = readings(ignored?.size ? { java: match.java, bedrock: { id: match.bedrock.id, states: Object.fromEntries(Object.entries(match.bedrock.states).filter(([k]) => !ignored.has(k))) } } : match);
        if (read.length > 1) for (const reading of read) this.ranged.add(reading);
        this.rowsByJava.set(row.java.id, [...(this.rowsByJava.get(row.java.id) ?? []), ...read]);
        for (const reading of read) this.rowsByBedrock.set(reading.bedrock.id, [...(this.rowsByBedrock.get(reading.bedrock.id) ?? []), reading]);
      }
      const props = Object.keys(row.java.states).sort();
      const previous = this.properties.get(row.java.id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(props)) throw new Error(`inconsistent properties: ${row.java.id}`);
      this.properties.set(row.java.id, props);
      const target = blockStateKey(row.bedrock);
      this.blockTargets.set(target, (this.blockTargets.get(target) ?? 0) + 1);
    }
    this.scriptItems = new Map(scriptItemMappings(tables.items));
    for (const row of tables.items) {
      if (this.items.has(row.javaId)) throw new Error(`duplicate Java item: ${row.javaId}`);
      this.items.set(row.javaId, row);
      const variants = this.itemTargets.get(row.bedrockId) ?? new Map<number, number>();
      const data = row.data ?? 0;
      variants.set(data, (variants.get(data) ?? 0) + 1);
      this.itemTargets.set(row.bedrockId, variants);
    }
  }

  scriptItem(id: string): string | undefined {
    return this.scriptItems.get(id);
  }

  /** Native give/clear can also address a distinct auxiliary variant such as a colored bed. */
  commandItem(id: string): ItemMapping | undefined {
    const mapped = this.item(id);
    if (mapped.status !== "mapped") return;
    const {target, sharedBy} = mapped;
    const bedrockId = this.scriptItem(id);
    if (bedrockId) {
      // Clear uses data=0 on a colliding canonical ID and a wildcard on other flattened IDs.
      const sharedType = sharedBy > 1 || this.itemTargets.get(bedrockId)!.size > 1;
      return {javaId: id, bedrockId, ...(sharedType && {data: 0})};
    }
    if (sharedBy !== 1) return;
    // The table omits data 0. Without it, clearing a white bed would clear the beds of every color (#1316).
    return target.data === undefined && this.itemTargets.get(target.bedrockId)!.size > 1 ? {...target, data: 0} : target;
  }

  blockReadMappings(): BlockReadMappings {
    return Object.fromEntries(Array.from(this.rowsByBedrock, ([id, rows]) => [
      id, rows.map(({bedrock, java}) => [bedrock.states, java.id, java.states]),
    ]));
  }

  block(id: string, states: Record<string, string> = {}): BlockMappingResult {
    const props = this.properties.get(id);
    if (!props) return { status: "unknown-block" };
    if (Object.keys(states).some((k) => !props.includes(k))) return { status: "unknown-state" };
    if (props.some((k) => !Object.hasOwn(states, k))) return { status: "incomplete-state" };
    const row = this.blocks.get(blockStateKey({ id, states }));
    if (!row) return { status: "unknown-state" };
    return {
      status: "mapped", target: row.bedrock,
      sharedBy: this.blockTargets.get(blockStateKey(row.bedrock))!,
      waterlogged: states.waterlogged === "true", verification: "unverified",
    };
  }

  /** 配置に使う行（条件用の差し替え前）。表にないブロックは空 */
  placementRows(id: string): BlockMapping[] {
    return [...this.blocks.values()].filter((row) => row.java.id === id);
  }

  /** Java の状態の名前（表にある順ではなく名前順）。表にないブロックは undefined */
  blockProperties(id: string): string[] | undefined {
    return this.properties.get(id);
  }

  /** Java のブロックの条件（指定した状態だけを比べる）を、BE の条件に変える */
  blockPredicate(id: string, states: Record<string, string> = {}): BlockPredicateMappingResult {
    const props = this.properties.get(id);
    if (!props) return { status: "unknown-block" };
    if (Object.keys(states).some((k) => !props.includes(k))) return { status: "unknown-state" };
    const matches = (this.rowsByJava.get(id) ?? []).filter((r) => Object.entries(states).every(([k, v]) => r.java.states[k] === v));
    if (matches.length === 0) return { status: "unknown-state" };
    const first = matches[0]!.bedrock;
    if (matches.some((r) => r.bedrock.id !== first.id)) return { status: "inexact", reason: "multiple-ids" };
    // 一致するすべての状態に共通する BE の状態だけを条件にする
    const common: BedrockBlockState["states"] = {};
    for (const [k, v] of Object.entries(first.states)) if (matches.every((r) => r.bedrock.states[k] === v)) common[k] = v;
    // その BE の条件が、Java の条件に一致しない状態まで拾わないか
    const wanted = new Set(matches);
    const targets = new Set(matches.map(r => blockStateKey(r.bedrock)));
    const caught = (this.rowsByBedrock.get(first.id) ?? []).filter((r) =>
      !wanted.has(r) && Object.entries(common).every(([k, v]) => r.bedrock.states[k] === v));
    const extra = caught.filter((r) => r.java.id === id);
    if (extra.length) {
      const collapsed = extra.filter(r => targets.has(blockStateKey(r.bedrock)));
      const waterlogged = Object.hasOwn(states, "waterlogged") && collapsed.some(r =>
        Object.entries(states).every(([k, v]) => k === "waterlogged" || r.java.states[k] === v));
      return { status: "inexact", reason: waterlogged ? "waterlogged" : collapsed.length ? "collapsed-states" : "overlap" };
    }
    const target = { id: first.id, states: common };
    // 別の Java のブロックが同じ BE の状態になるもの（cave_air → air など）は、変換後の BE では見分けられないため問わない。
    // 状態が違えば見分けられる（空の大釜と water_cauldron、床の松明と wall_torch など、#1568）
    // つる類の先端と茎は、BE の条件では見分けられない（#1569）
    const others = caught.filter((r) => !targets.has(blockStateKey(r.bedrock)) && !vinePart(r.java.id)).map((r) => r.bedrock.states);
    if (others.length) {
      const shared = Object.fromEntries(Object.entries(others[0]!).filter(([k, v]) => common[k] !== v && others.every((states) => states[k] === v)));
      const separates = Object.keys(shared).length > 0 && !matches.some((r) => Object.entries(shared).every(([k, v]) => r.bedrock.states[k] === v));
      const except = separates ? [shared] : [...new Map(others.map((states) => [blockStateKey({ id: first.id, states }), states])).values()];
      return { status: "inexact", reason: "other-blocks", target, except };
    }
    return { status: "mapped", target, verification: "unverified" };
  }

  /**
   * 1 つの BE の条件に書けないときも含め、Java の条件に一致する状態だけを選ぶ BE の条件の一覧（#1085）。
   * 同じブロックに二つの条件が一致することはない。対応先が複数の BE の ID に分かれるとき、ID だけ、または共通する状態だけを書く。
   * それが一致しない状態まで拾う ID では、一致する状態を一つずつ書く。見分けられない状態が残れば一つも返さない。
   * 踏まれた感圧板や育つ途中の作物は、同じ Java の状態が BE の複数の値に分かれるため一つずつ書く（#1512、#1521）。
   * 見分けられる別の Java のブロックを拾う条件も一つずつ書く（#1568）。
   */
  blockPredicateTargets(id: string, states: Record<string, string> = {}): BlockPredicateTargets {
    const single = this.blockPredicate(id, states);
    if (single.status === "mapped") return { status: "mapped", targets: [single.target] };
    if (single.status !== "inexact") return single;
    const matches = this.rowsByJava.get(id)!.filter((r) => Object.entries(states).every(([k, v]) => r.java.states[k] === v));
    if (single.reason !== "multiple-ids" && single.reason !== "other-blocks" && !matches.some((r) => this.ranged.has(r))) return single;
    const targets = this.disjointTargets(matches, new Set([id]));
    return targets ? { status: "mapped", targets } : { status: "inexact", reason: "collapsed-states" };
  }

  /**
   * ブロックタグの条件（`ids` のどれかで、指定した状態だけを比べる）に一致する状態だけを選ぶ、互いに重ならない BE の条件の一覧（#1422）。
   * その状態を持たないブロックは Java と同じく一致しない。一致するブロックがなければ `targets` は空。
   * `shared` は、タグの外の Java のブロックも同じ BE の状態になる BE の ID、`unmapped` は対応表にない Java の ID。
   */
  blockTagTargets(ids: readonly string[], states: Record<string, string> = {}):
    { status: "mapped"; targets: BedrockBlockState[]; shared: string[]; unmapped: string[] } | { status: "inexact"; reason: "collapsed-states" } {
    const members = new Set(ids);
    if (ids.some(isAirId)) for (const id of airIds) members.add(id);
    const matches = [...members].flatMap((id) => this.rowsByJava.get(id) ?? []).filter((r) => Object.entries(states).every(([k, v]) => r.java.states[k] === v));
    const targets = this.disjointTargets(matches, members);
    if (!targets) return { status: "inexact", reason: "collapsed-states" };
    const exact = new Set(matches.map((r) => blockStateKey(r.bedrock)));
    const shared = [...new Set(matches.map((r) => r.bedrock.id))].filter((bedrockId) =>
      this.rowsByBedrock.get(bedrockId)!.some((r) => !members.has(r.java.id) && exact.has(blockStateKey(r.bedrock))));
    return { status: "mapped", targets, shared, unmapped: ids.filter((id) => !this.properties.has(id)) };
  }

  private onlyPressedPlates(rows: readonly BlockMapping[]): boolean {
    return rows.length > 0 && rows.every((r) => r.java.id.endsWith("_pressure_plate") && r.java.states.powered === "true");
  }

  /** `matches` の行だけを選ぶ BE の条件。`ids` の Java ブロックの、一致しない状態と見分けられなければ undefined */
  private disjointTargets(matches: readonly BlockMapping[], ids: ReadonlySet<string>): BedrockBlockState[] | undefined {
    const wanted = new Set(matches);
    const exact = new Set(matches.map((r) => blockStateKey(r.bedrock)));
    const targets: BedrockBlockState[] = [];
    for (const bedrockId of new Set(matches.map((r) => r.bedrock.id))) {
      const rows = matches.filter((r) => r.bedrock.id === bedrockId).map((r) => r.bedrock);
      const common = Object.fromEntries(Object.entries(rows[0]!.states).filter(([k, v]) => rows.every((r) => r.states[k] === v)));
      const others = this.rowsByBedrock.get(bedrockId)!.filter((r) => !wanted.has(r));
      if (others.some((r) => ids.has(r.java.id) && exact.has(blockStateKey(r.bedrock)))) return undefined;
      // 別の Java のブロックが同じ BE の状態になるものは、blockPredicate と同じく変換後の BE では見分けられないため問わない
      // つる類の先端と茎も、BE の条件では見分けられない（#1569）
      const separable = others.filter((r) => !exact.has(blockStateKey(r.bedrock)) && (ids.has(r.java.id) || !vinePart(r.java.id)));
      const condition = [{}, common].find((states: BedrockBlockState["states"]) =>
        !separable.some((r) => Object.entries(states).every(([k, v]) => r.bedrock.states[k] === v)));
      if (condition) targets.push({ id: bedrockId, states: condition });
      else targets.push(...new Map(rows.map((r) => [blockStateKey(r), r])).values());
    }
    return targets;
  }

  /**
   * ランタイムが BE のブロック照合（`Block.matches`）だけで判定できる条件（#676）。
   * `blockPredicate` の検査に加え、別の Java のブロックが同じ BE の状態になるものも除く。
   * 空気だけは例外で、`air`・`cave_air`・`void_air` を同じブロックとみなす（#1223）。
   * 逆引き（`blockReadMappings`）で読むと一致・不一致・曖昧が同じになる条件だけを返す。
   * ピストンの台は、縮む間 Java では `moving_piston` になるため、いつも逆引きで読む（#1421）。つる類は隣のブロックで見分ける（#1569）。
   */
  runtimeBlockPredicate(id: string, states: Record<string, string> = {}): BedrockBlockCheck | undefined {
    if (this.properties.get(id)?.includes("extended") || vinePart(id)) return undefined;
    const mapped = this.blockPredicate(id, states);
    if (mapped.status === "inexact" && states.powered === "true") {
      // 踏まれた感圧板は、踏まれていない状態以外のすべて（#1512）
      const rows = this.rowsByJava.get(id)!, released = this.blockPredicate(id, { ...states, powered: "false" });
      if (released.status === "mapped" && this.onlyPressedPlates(rows.filter((r) => r.java.states.powered === "true"))
        && this.rowsByBedrock.get(released.target.id)!.every((r) => r.java.id === id)) return { id: released.target.id, states: {}, except: released.target.states };
    }
    if (mapped.status !== "mapped") return undefined;
    const { target } = mapped;
    const wanted = (r: BlockMapping) => (r.java.id === id || isAirId(id) && isAirId(r.java.id)) && Object.entries(states).every(([k, v]) => r.java.states[k] === v);
    // 逆引きは表に書かれた BE の状態だけを比べる。条件の BE の状態と食い違わない行は、同じブロックで候補に並び得る
    const unique = (this.rowsByBedrock.get(target.id) ?? []).every((r) => {
      const conflicts = Object.entries(target.states).some(([k, v]) => Object.hasOwn(r.bedrock.states, k) && r.bedrock.states[k] !== v);
      return conflicts || (wanted(r) && Object.entries(target.states).every(([k, v]) => r.bedrock.states[k] === v));
    });
    return unique ? target : undefined;
  }

  /**
   * タグの条件（どれかの Java ブロックで、指定した状態だけを比べる）を、BE のブロックの逆引きで判定できない組み合わせ（#1275）。
   * `ambiguous` は、タグの中と外の Java のブロックが同じ BE の状態になる BE の ID。`lost` は、タグの中のブロックどうしでも
   * 条件の状態の違いが BE に残らない BE の ID と、その状態の名前（#1421）。`unmapped` は対応表にない Java の ID。
   * 逆引きが BE の状態の外から読む状態（readOutside）の違いは見分けられる。
   */
  blockTagProblems(ids: readonly string[], states: Record<string, string> = {}): { ambiguous: string[]; lost: { id: string; states: string[] }[]; unmapped: string[] } {
    const members = new Set(ids);
    if (ids.some(isAirId)) for (const id of airIds) members.add(id);
    const wanted = (r: BlockMapping) => members.has(r.java.id) && Object.entries(states).every(([k, v]) => r.java.states[k] === v);
    const ambiguous: string[] = [], lost: { id: string; states: string[] }[] = [];
    for (const bedrockId of new Set(ids.flatMap((id) => (this.rowsByJava.get(id) ?? []).map((r) => r.bedrock.id)))) {
      const rows = this.rowsByBedrock.get(bedrockId)!;
      const matches = rows.filter(wanted), others = rows.filter((r) => !wanted(r));
      const alike = others.filter((other) => matches.some((r) => readAlike(r, other)));
      if (alike.some((other) => !members.has(other.java.id))) ambiguous.push(bedrockId);
      const names = Object.keys(states).filter((k) => alike.some((other) => members.has(other.java.id) && other.java.states[k] !== states[k]));
      if (names.length) lost.push({ id: bedrockId, states: names });
    }
    return { ambiguous, lost, unmapped: ids.filter((id) => !this.properties.has(id)) };
  }

  /** 条件の状態のうち、BE で失われ、ランタイムの逆引きでも条件に一致するか決められないものの名前（#1341） */
  lostConditionStates(id: string, states: Record<string, string>): string[] {
    if (neverRead({ id, states })) return ["short"];
    const rows = this.rowsByJava.get(id) ?? [];
    const wanted = (r: BlockMapping) => Object.entries(states).every(([k, v]) => r.java.states[k] === v);
    const matches = rows.filter(wanted), others = rows.filter((r) => !wanted(r));
    return Object.keys(states).filter((k) => others.some((other) => other.java.states[k] !== states[k] && matches.some((r) => readAlike(r, other))));
  }

  sound(id: string): string | undefined {
    return this.sounds.get(id);
  }

  particle(id: string): string | undefined {
    return this.particles.get(id);
  }

  item(id: string): ItemMappingResult {
    const row = this.items.get(id);
    if (!row) return { status: "unknown-item" };
    return { status: "mapped", target: row, sharedBy: this.itemTargets.get(row.bedrockId)!.get(row.data ?? 0)!, verification: "unverified" };
  }
}
