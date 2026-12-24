// Block arguments and placement commands (#387, #179). Server evidence: block-placement.servers.test.ts.
import { lecternJavaVersion, lecternPlacement } from "../lectern/placement.ts";
import { testsLostFacing } from "./remembered.ts";
import type { ArgumentValue } from "../../command/arguments.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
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

export function rewriteBlockPredicate(v: Value<"block">, ctx: RewriteContext, ed: BlockEditor): string | undefined {
  if (v.tag) return ed.unsupported(`ブロックタグ #${v.id} の展開は未実装`), undefined;
  if (v.nbt) return ed.unsupported(`ブロックの NBT の条件（${v.id}{...}）はランタイムで評価する（未実装）`), undefined;
  const m = ctx.mappings.blockPredicate(v.id, v.states);
  if (m.status === "inexact") {
    const candidates = rememberedCandidates(v, ctx);
    if (candidates !== undefined) return candidates;
    const reason = {
      "multiple-ids": "対応先が複数の BE ブロック ID にまたがる",
      overlap: "共通する BE プロパティでは別の状態にも一致する",
      "collapsed-states": "条件に一致する状態と一致しない状態が同じ BE 主層の状態になる",
      waterlogged: "BE 主層の状態では水没の有無を区別できない",
    }[m.reason];
    return ed.unsupported(`ブロックの条件 ${v.id}${JSON.stringify(v.states)} を BE では同じ範囲に書けない（${reason}）`), undefined;
  }
  if (m.status !== "mapped") return ed.unsupported(`ブロックの条件を BE に対応させられない（${v.id}、${m.status}）`), undefined;
  return m.target.id + beStates(m.target.states);
}

/**
 * The BE predicates of a `fill … replace <filter>` whose Java block spreads over several BE block IDs (#1085), or
 * undefined when one predicate is enough or none is exact. The one that matches the placed state comes first:
 * a later fill would otherwise match the blocks placed by an earlier one.
 */
export function fillFilters(nodes: ParsedNode[], ctx: RewriteContext): string[] | undefined {
  const filter = arg(nodes, "filter")?.value, block = arg(nodes, "block")?.value;
  if (filter?.kind !== "block" || block?.kind !== "block" || filter.tag || filter.nbt) return;
  const split = ctx.mappings.blockPredicateTargets(filter.id, filter.states);
  if (split.status !== "mapped" || split.targets.length < 2) return;
  const placed = ctx.mappings.block(block.id, { ...(ctx.blockDefaults(block.id) ?? {}), ...block.states });
  const matchesPlaced = ({ id, states }: typeof split.targets[number]) => placed.status === "mapped" && placed.target.id === id
    && Object.entries(states).every(([key, value]) => placed.target.states[key] === value);
  return [...split.targets.filter(matchesPlaced), ...split.targets.filter(target => !matchesPlaced(target))]
    .map(target => target.id + beStates(target.states));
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
  const filter = arg(nodes, "filter");
  if (filter?.value?.kind !== "block") return;
  const block = rewriteBlockPredicate(filter.value, ctx, ed);
  if (block === undefined) return;
  const mode = nodes[nodes.indexOf(filter) + 1];
  ed.replace(filter.start, mode?.end ?? filter.end, `${mode?.name ?? "normal"} ${block}`);
}
