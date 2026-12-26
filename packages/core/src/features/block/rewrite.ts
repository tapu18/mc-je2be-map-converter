// Block arguments and placement commands (#387, #179). Server evidence: block-placement.servers.test.ts.
import { lecternJavaVersion, lecternPlacement } from "../lectern/placement.ts";
import { testsLostFacing } from "./remembered.ts";
import { alsoMatched } from "./shared-ids.ts";
import { vinePart } from "./vine.ts";
import type { ArgumentValue } from "../../command/arguments.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import type { BedrockBlockState } from "../../mappings/mappings.ts";
import type { RewriteIRContext as RewriteContext } from "../../command/rewrite-ir.ts";

/** BE's condition for a block that the runtime selects itself with its remembered facing (#1341). It names all candidates. */
function rememberedCandidates(v: Value<"block">, ctx: RewriteContext): string | undefined {
  if (!ctx.delegated || !testsLostFacing(v) || !ctx.mappings.blockProperties(v.id)) return;
  const all = ctx.mappings.blockPredicate(v.id);
  return all.status === "mapped" ? all.target.id + beStates(all.target.states) : undefined;
}

interface BlockEditor {
  replace(start: number, end: number, text: string): void;
  unsupported(message: string): void;
  warn(message: string): void;
}
const literals = (nodes: ParsedNode[]): string[] => nodes.filter(n => n.kind === "literal").map(n => n.name);
const arg = (nodes: ParsedNode[], name: string): ParsedNode | undefined => nodes.find(n => n.kind === "argument" && n.name === name);

type Value<K extends ArgumentValue["kind"]> = Extract<ArgumentValue, { kind: K }>;

const beStates = (states: Record<string, string | number | boolean>): string => {
  const entries = Object.entries(states);
  return entries.length ? ` [${entries.map(([k, v]) => `${JSON.stringify(k)}=${typeof v === "string" ? JSON.stringify(v) : String(v)}`).join(",")}]` : "";
};

export function rewriteBlockState(v: Value<"block">, ctx: RewriteContext, ed: BlockEditor): string | undefined {
  if (v.nbt) return ed.unsupported(`ブロックの NBT（${v.id}{...}）はランタイムで扱う（未実装）`), undefined;
  const props = ctx.mappings.blockProperties(v.id);
  if (!props) return ed.unsupported(`BE に対応のないブロック ${v.id}`), undefined;
  const states = { ...(ctx.blockDefaults(v.id) ?? {}), ...v.states };
  const m = ctx.mappings.block(v.id, states);
  if (m.status !== "mapped") return ed.unsupported(`ブロックの状態を BE に対応させられない（${v.id}、${m.status}）`), undefined;
  if (m.waterlogged) ed.warn(`水没（${v.id}[waterlogged=true]）は BE では別の層で、この書き換えでは水が入らない`);
  return m.target.id + beStates(m.target.states);
}

/** A BE filter cannot look at the block beside it, so it takes the stem of a vine and its tip alike (#1569). */
function warnVineParts(v: Value<"block">, ed: BlockEditor): void {
  if (vinePart(v.id)) ed.warn(`${v.id} の先端と茎は BE で同じブロックになるため、どちらも対象になる`);
}

export function rewriteBlockPredicate(v: Value<"block">, ctx: RewriteContext, ed: BlockEditor): string | undefined {
  // A `fill` that the runtime runs never gets here (`fillFilters`). BE has no block tags, and one command holds one block.
  if (v.tag) return ed.unsupported(`ブロックタグ #${v.id} は BE のコマンド1個に書けない`), undefined;
  if (v.nbt) return ed.unsupported(`ブロックの NBT の条件（${v.id}{...}）はランタイムで評価する（未実装）`), undefined;
  warnVineParts(v, ed);
  const m = ctx.mappings.blockPredicate(v.id, v.states);
  if (m.status === "inexact") {
    const candidates = rememberedCandidates(v, ctx);
    if (candidates !== undefined) return candidates;
    const reason = {
      "multiple-ids": "対応先が複数の BE ブロック ID にまたがる",
      overlap: "共通する BE プロパティでは別の状態にも一致する",
      "collapsed-states": "条件に一致する状態と一致しない状態が同じ BE 主層の状態になる",
      waterlogged: "BE 主層の状態では水没の有無を区別できない",
      "other-blocks": "BE で同じ ID になる別のブロックにも一致する",
    }[m.reason];
    return ed.unsupported(`ブロックの条件 ${v.id}${JSON.stringify(v.states)} を BE では同じ範囲に書けない（${reason}）`), undefined;
  }
  if (m.status !== "mapped") return ed.unsupported(`ブロックの条件を BE に対応させられない（${v.id}、${m.status}）`), undefined;
  return m.target.id + beStates(m.target.states);
}

/** The other Bedrock types that a condition on this Java block also matches in `execute if block` and `clone … filtered`. */
function othersMatched(v: Value<"block">, ctx: RewriteContext): readonly string[] {
  const target = ctx.mappings.blockPredicate(v.id);
  return target.status === "mapped" ? alsoMatched(target.target.id) : [];
}
const shortNames = (ids: readonly string[]): string => ids.map(id => id.replace("minecraft:", "")).join("、");

/**
 * The block of an `if|unless block` step. Bedrock's condition also holds for other blocks that once shared the ID, such as
 * granite for stone (#1500). `if` excludes them with further conditions at `position`. One command cannot say "not stone,
 * or granite", so `unless` is left to the runtime. The same goes for a Java block that shares its Bedrock ID with another
 * one of other states, such as wall_torch with torch (#1568).
 */
export function rewriteBlockCondition(kind: "if" | "unless", position: string, v: Value<"block">, ctx: RewriteContext, ed: BlockEditor): string | undefined {
  if (!v.tag && vinePart(v.id)) return ed.unsupported(`${v.id} の先端と茎は BE で同じブロックになる。続きの有無を見るためランタイムで判定する`), undefined;
  if (kind === "if" && !v.tag && !v.nbt) {
    const mapped = ctx.mappings.blockPredicate(v.id, v.states);
    if (mapped.status === "inexact" && mapped.reason === "other-blocks") {
      const {id, states} = mapped.target;
      return id + beStates(states) + mapped.except.map(other => ` unless block ${position} ${id}${beStates(other)}`).join("");
    }
  }
  const text = rewriteBlockPredicate(v, ctx, ed);
  if (text === undefined) return;
  const others = othersMatched(v, ctx);
  if (!others.length) return text;
  if (kind === "unless") return ed.unsupported(`BE の execute unless block ${v.id} は、別のブロック（${shortNames(others)}）でも成立しない。ランタイムで判定する`), undefined;
  return text + others.map(id => ` unless block ${position} ${id}`).join("");
}

/** The blocks of a tag, as the source world's Java loads it. */
export interface BlockTagSource {
  members(id: string): readonly string[] | undefined;
  /** Why `members` has no answer. */
  absence(id: string): string;
}

/** Blocks that the BE command parser rejects, although the game has them (BDS 1.26.71.1, #1422). One would fail the whole fill. */
const unnamedInCommands = /^minecraft:(?:moving_block|end_gateway|unknown|\w+_(?:wool|concrete)_double_slab)$/;

/** The BE predicates of a tag filter, with what they lose, or why there are none (#1422). */
function tagTargets(v: Value<"block">, ctx: RewriteContext, ed: BlockEditor): BedrockBlockState[] | undefined {
  const name = `#${v.id}${Object.keys(v.states).length ? JSON.stringify(v.states) : ""}`;
  if (v.nbt) return ed.unsupported(`ブロックの NBT の条件（${name}{...}）はランタイムで評価する（未実装）`), undefined;
  if (!ctx.blockTags) return ed.unsupported(`ブロックタグ ${name} の中身を読み取れない`), undefined;
  const members = ctx.blockTags.members(v.id);
  if (!members) return ed.unsupported(`ブロックタグ ${name} を使えない（${ctx.blockTags.absence(v.id)}）`), undefined;
  const found = ctx.mappings.blockTagTargets(members, v.states);
  if (found.status !== "mapped") return ed.unsupported(`ブロックタグ ${name} の条件に一致する状態と一致しない状態が、BE で同じ状態になる`), undefined;
  if (!found.targets.length) {
    const missing = found.unmapped.length ? `。対応表にない Java のブロック: ${found.unmapped.join(", ")}` : "";
    return ed.unsupported(`ブロックタグ ${name} の条件に一致するブロックがなく、何も変えずに失敗する${missing}`), undefined;
  }
  if (found.unmapped.length) ed.warn(`ブロックタグ ${name} のうち、対応表にない Java のブロックは置き換えない: ${found.unmapped.join(", ")}`);
  if (found.shared.length) ed.warn(`ブロックタグ ${name} の外の Java のブロックも、BE で同じブロックになるため置き換える: ${found.shared.join(", ")}`);
  return found.targets;
}

/**
 * The BE predicates of a `fill … replace <filter>` that selects a block tag (#1422), or a Java block that spreads over
 * several BE block IDs (#1085). Undefined when one predicate is enough or none is exact. The one that matches the
 * placed state comes first: a later fill would otherwise match the blocks placed by an earlier one.
 */
export function fillFilters(nodes: ParsedNode[], ctx: RewriteContext, ed: BlockEditor): string[] | undefined {
  const filter = arg(nodes, "filter")?.value, block = arg(nodes, "block")?.value;
  if (filter?.kind !== "block" || block?.kind !== "block") return;
  let targets: BedrockBlockState[] | undefined;
  if (filter.tag) targets = tagTargets(filter, ctx, ed);
  else if (!filter.nbt) {
    const split = ctx.mappings.blockPredicateTargets(filter.id, filter.states);
    if (split.status === "mapped" && split.targets.length > 1) {
      targets = split.targets;
      warnVineParts(filter, ed);
    }
  }
  if (!targets) return;
  const unnamed = targets.filter(({ id }) => unnamedInCommands.test(id));
  if (unnamed.length) {
    const ids = [...new Set(unnamed.map(({ id }) => id))].join(", ");
    targets = targets.filter(target => !unnamed.includes(target));
    if (!targets.length) return ed.unsupported(`fill の条件のブロックを BE のコマンドで指定できない: ${ids}`), undefined;
    ed.warn(`fill の条件のうち、BE のコマンドで指定できないブロックは置き換えない: ${ids}`);
  }
  const placed = ctx.mappings.block(block.id, { ...(ctx.blockDefaults(block.id) ?? {}), ...block.states });
  const matchesPlaced = ({ id, states }: BedrockBlockState) => placed.status === "mapped" && placed.target.id === id
    && Object.entries(states).every(([key, value]) => placed.target.states[key] === value);
  return [...targets.filter(matchesPlaced), ...targets.filter(target => !matchesPlaced(target))]
    .map(target => target.id + beStates(target.states));
}

/**
 * The BE filters of a `clone … filtered` that the runtime runs, one command each, for a block that one BE condition cannot
 * tell from another Java block (#1568).
 */
export function cloneFilters(nodes: ParsedNode[], ctx: RewriteContext): string[] | undefined {
  const filter = arg(nodes, "filter")?.value;
  if (!ctx.delegated || filter?.kind !== "block" || filter.tag || filter.nbt) return;
  const single = ctx.mappings.blockPredicate(filter.id, filter.states);
  if (single.status !== "inexact" || single.reason !== "other-blocks") return;
  const split = ctx.mappings.blockPredicateTargets(filter.id, filter.states);
  return split.status === "mapped" ? split.targets.map(target => target.id + beStates(target.states)) : undefined;
}

/** Compare bounds only when coordinates share a world-axis origin. Local coordinates rotate. */
function cloneOverlap(nodes: ParsedNode[]): boolean | undefined {
  const points = ["begin", "end", "destination"].map(name => arg(nodes, name)?.value);
  if (!points.every(value => value?.kind === "coordinates" && value.coordinates.length === 3)) return undefined;
  const [begin, end, destination] = points.map(value => value!.kind === "coordinates" ? value.coordinates : []);
  let unknown = false;
  for (let axis = 0; axis < 3; axis++) {
    const a = begin![axis]!, b = end![axis]!, d = destination![axis]!;
    if (a.kind === "local" || a.kind !== b.kind || a.kind !== d.kind
      || [a, b, d].some(c => !Number.isInteger(c.value))) { unknown = true; continue; }
    const min = Math.min(a.value, b.value), max = Math.max(a.value, b.value);
    if (d.value > max || d.value + max - min < min) return false;
  }
  return unknown ? undefined : true;
}

export function rewriteSetblock(nodes: ParsedNode[], ctx: RewriteContext, ed: BlockEditor, ir: CommandIR): void {
  const lectern = lecternPlacement(ir.command);
  if (lectern) {
    const version = ctx.sourceVersion ?? ctx.parser.options.version;
    return ed.unsupported(version !== lecternJavaVersion ? "本入り書見台の変換は Java 26.3 のコマンドに対応"
      : "reason" in lectern ? lectern.reason : "本入り書見台はランタイムで構造を配置する");
  }
  if (literals(nodes).includes("strict")) ed.unsupported("setblock の strict（隣接ブロックの更新抑止）は BE にない。通常配置への置換は更新を起こすため変換できない");
}

export function rewriteFill(nodes: ParsedNode[], ed: BlockEditor): void {
  const lits = literals(nodes);
  if (lits.includes("strict")) ed.unsupported("fill の strict（隣接ブロックの更新抑止）は BE にない。通常配置への置換は更新を起こすため変換できない");
  // BE の fill の replace の後ろには、置き方（destroy など）を書けない
  if (lits[0] === "replace" && lits.length > 1) ed.unsupported(`fill の replace と ${lits[1]} の組み合わせは BE にない`);
}

export function rewriteClone(nodes: ParsedNode[], ctx: RewriteContext, ed: BlockEditor): void {
  const lits = literals(nodes);
  if (lits.includes("from") || lits.includes("to")) return ed.unsupported("clone のディメンション指定は BE にない。execute in ではコピー元とコピー先を別々のディメンションにできない");
  if (lits.includes("strict")) return ed.unsupported("clone の strict（隣接ブロックの更新抑止）は BE にない。通常配置への置換は更新を起こすため変換できない");
  if (lits.includes("move")) {
    const overlap = cloneOverlap(nodes);
    if (overlap) return ed.unsupported("BE の clone move はコピー元とコピー先が重なると移動しない。重なる領域の移動は変換できない");
    if (overlap === undefined) ed.warn("BE の clone move はコピー元とコピー先が重なると移動しない。実行時に領域が重ならないことを確認する必要がある");
  }
  if (cloneFilters(nodes, ctx)) {
    // The filters run one after another, so an earlier copy must not land on what a later one reads. Without `force`, the
    // runtime refuses areas that overlap (#1587).
    if (!lits.includes("force")) return;
    const overlap = cloneOverlap(nodes);
    if (overlap) return ed.unsupported("clone の条件が BE の複数の条件に分かれ、コピー元とコピー先が重なる。1 回でコピーできない");
    if (overlap === undefined) ed.warn("clone の条件が BE の複数の条件に分かれる。実行時に領域が重ならないことを確認する必要がある");
    return;
  }
  const filter = arg(nodes, "filter");
  const block = filter?.value?.kind === "block" ? rewriteBlockPredicate(filter.value, ctx, ed) : undefined;
  if (filter && block === undefined) return;
  // Java refuses these areas for every kind of clone, Bedrock only for replace (#1587). The runtime looks at the resolved areas.
  if (!ctx.delegated && (lits.includes("filtered") || lits.includes("masked")) && !lits.includes("force") && !lits.includes("move")) {
    const overlap = cloneOverlap(nodes);
    if (overlap) return ed.unsupported("Java の clone filtered・masked はコピー元とコピー先が重なると失敗するが、BE は写す。ランタイムで失敗させる");
    if (overlap === undefined) ed.warn("Java の clone filtered・masked はコピー元とコピー先が重なると失敗するが、BE は写す。実行時に領域が重ならないことを確認する必要がある");
  }
  if (filter?.value?.kind !== "block") return;
  // Bedrock copies granite for the filter stone (#1547). The runtime picks the blocks itself where both are in the source.
  const others = ctx.delegated ? [] : othersMatched(filter.value, ctx);
  if (others.length) return ed.unsupported(`BE の clone … filtered ${filter.value.id} は、別のブロック（${shortNames(others)}）も写す。ランタイムで選んで写す`);
  const mode = nodes[nodes.indexOf(filter) + 1];
  ed.replace(filter.start, mode?.end ?? filter.end, `${mode?.name ?? "normal"} ${block}`);
}
