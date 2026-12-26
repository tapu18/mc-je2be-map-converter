import { giveNeedsRuntime, itemCommandRejection, itemCommandWarnings, itemConditionRejection } from "../features/item/command.ts";
import { prepareFallingBlocks } from "../features/entity/special-summon.ts";
import { prepareItemBlocks } from "../features/item/components.ts";
import { setIrTextFormat } from "./ir-codec.ts";
// Java のコマンドを BE のコマンドに書き換える（design.md 5.3・5.4、#62）。
// パースした節の位置を使って、元の文字列のうち変える必要のある部分だけを差し替える。
// 書き換えられるコマンドの形は COMMANDS と EXECUTE_STEPS に列挙したものだけで、それ以外は unsupported として返す
// （5.4 では、そのチェーンをランタイムで実行する。ランタイムは M2）。
//
// 確度：出力する BE の書き方は BDS 1.26.63.1 が構文として受理することを実測した（rewrite.servers.test.ts）。
// 意味が Java と一致することは、変換を通すシナリオ（scenarios/convert/）で確かめたものだけが実測で、残りは未確認。
import { volumeIssue } from "../features/block/volume.ts";
import { rewriteBlockState, rewriteBlockCondition, rewriteBlockPredicate, rewriteSetblock, rewriteFill, fillFilters, cloneFilters, rewriteClone, type BlockTagSource } from "../features/block/rewrite.ts";
import { rewriteClear, rewriteExperience, rewriteSpawn } from "../features/player/rewrite.ts";
import { rewriteEffect } from "../features/effect/rewrite.ts";
import { executeSummonWarnings } from "../features/entity/execute-summon.ts";
import { rewriteKill, rewriteSummon, rewriteTag, rewriteTeleport } from "../features/entity/rewrite.ts";
import { bossbarDisplayLoss } from "../features/bossbar/command.ts";
import { damageRewriteIssue } from "../features/damage/command.ts";
import { spectateViewLoss } from "../features/spectate/command.ts";
import { attributeRuntime } from "../features/attribute/command.ts";
import { rewriteGameRule } from "../features/game_rule/rewrite.ts";
import { blockItemWarnings } from "../features/block_nbt/capability.ts";
import { compileContainerPlacement } from "../features/block_nbt/placement.ts";
import { compileSignPlacement } from "../features/text/sign.ts";
import { rewriteRecipe, type RecipeTable } from "../features/recipe/rewrite.ts";
import { rewriteSound } from "../features/sound/rewrite.ts";
import type { BlockDefaults } from "../java/world.ts";
import type { MappingLookup } from "../mappings/mappings.ts";
import type { EntitySelector, Range } from "./arguments.ts";
import { namesNonPlayers } from "../features/entity/name.ts";
import { readSelector } from "./arguments.ts";
import { bedrockEntityType } from "./bedrock-command-ids.ts";
import { isEarlierJavaRelease } from "./java-release.ts";
import { hasBedrockDimension } from "../runtime/context.ts";
import type { CommandIR, CommandParser, ParsedNode } from "./parser.ts";
import { plainText, toRawText } from "../features/text/rawtext.ts";
import { rewriteTextNode, rewriteTitleHead } from "../features/text/rewrite.ts";
import { CommandSyntaxError, StringReader } from "./reader.ts";

import { placeTemplate, type PlaceTemplate } from "./place-template.ts";

export interface RewriteIRContext {
  /** The data packs' recipes (#1043). Without it, `recipe` accepts only the game's own. */
  recipes?: RecipeTable;
  /** Resolves pack resources during world conversion. */
  placeTemplate?: (request: PlaceTemplate) => {command: string} | {reason: string};
  /** The block tags of the world, for `fill … replace #<tag>` (#1422). */
  blockTags?: BlockTagSource;
  /** Conversion and runtime share options; the IR engine never parses source text. */
  parser: Pick<CommandParser, "options">;
  /** 元の文法版。渡す IR は呼び出し側で正規化しておく。 */
  sourceVersion?: string;
  mappings: MappingLookup;
  /** The runtime runs the result, so it can select blocks by what it remembers of them (#1341). Set by `rewriteIR`. */
  delegated?: boolean;
  /** Java のブロックの既定の状態（データ生成の blocks.json）。`setblock ... oak_stairs[facing=east]` の省いた状態を補う */
  blockDefaults: BlockDefaults;
}

export interface RewriteIssue {
  /** unsupported：BE のコマンド1個にできない。warning：書き換えたが、意味や見た目が変わり得る */
  severity: "unsupported" | "warning";
  message: string;
}

export type RewriteResult =
  /**
   * BE のコマンド。unchanged は元の文字列のまま（先頭の / を除く）。
   * ランタイムが委譲する末尾の命令に限り、順に実行する複数の BE コマンドを改行で区切って持つことがある（#1085、`nativeCommandLines`）
   */
  | { status: "rewritten" | "unchanged"; command: string; issues: RewriteIssue[] }
  | { status: "unsupported"; issues: RewriteIssue[] }
  /** Java の文法で読めない（Java でも動かない） */
  | { status: "invalid"; message: string; position: number };

const DIMENSIONS: Record<string, string> = {
  "minecraft:overworld": "overworld",
  "minecraft:the_nether": "nether",
  "minecraft:the_end": "the_end",
};

/** Java 26.3 の表示場所の名前は below_name（belowName は拒否される。rewrite.servers.test.ts で実測） */
const SCOREBOARD_SLOTS: Record<string, string> = { list: "list", sidebar: "sidebar", belowName: "belowname", below_name: "belowname" };
const DAY_MARKERS = new Map([["day", 1000], ["noon", 6000], ["night", 13000], ["midnight", 18000]]);

// ---- セレクタ ----

const num = (n: number): string => String(n);

function formatRange(r: Range): string {
  if (r.min !== undefined && r.min === r.max) return num(r.min);
  return `${r.min !== undefined ? num(r.min) : ""}..${r.max !== undefined ? num(r.max) : ""}`;
}

const quoteIfNeeded = (s: string): string => (/^[A-Za-z0-9_.+-]+$/.test(s) ? s : JSON.stringify(s));

export type SelectorRewrite = { ok: true; value: string; warnings: string[] } | { ok: false; message: string };

type VolumeKey = "x" | "y" | "z" | "dx" | "dy" | "dz";
/** BE が浮動小数で丸めても消えない程度に小さい、選択箱を縮める幅（#580） */
export const VOLUME_EPSILON = 0.01;
const fixed = (n: number): string => num(Number(n.toFixed(6)) || 0);

/**
 * dx・dy・dz の選択箱（#580）。両版とも当たり判定と軸ごとの [起点+min(d,0), 起点+max(d,0)+1] の重なりで選ぶが、
 * Java は面に接するだけのエンティティを選ばず、BE は選ぶ（docs/findings/11-…/580-selector-volume-boundary.md）。
 * 幅が 1 より大きい軸は両側を VOLUME_EPSILON ずつ縮める。BE の箱の幅は 1 未満にできないため、幅 1 の y 軸は
 * 下へずらして床に立つエンティティ（上の面）だけを除き、幅 1 の x・z 軸は直せないので警告する。
 * distance と併用すると起点をずらせないので変えずに警告する。
 */
function rewriteVolume(volume: Partial<Record<VolumeKey, number>>, distance: boolean): { args: string[]; warning?: string } {
  const origin = (["x", "y", "z"] as const).filter(axis => volume[axis] !== undefined).map(axis => `${axis}=${num(volume[axis]!)}`);
  if (volume.dx === undefined && volume.dy === undefined && volume.dz === undefined) return { args: origin };
  const touch = "Java は選択箱（dx・dy・dz）の面に接するだけのエンティティを選ばないが、BE は選ぶ";
  if (distance) {
    return { args: [...origin, ...(["dx", "dy", "dz"] as const).filter(key => volume[key] !== undefined).map(key => `${key}=${num(volume[key]!)}`)], warning: `${touch}（distance と併用するため箱を縮めていない）` };
  }
  const args: string[] = [];
  const unfixed: string[] = [];
  for (const axis of ["x", "y", "z"] as const) {
    const delta = volume[`d${axis}`] ?? 0;
    const size = Math.abs(delta);
    let shift = Math.min(delta, 0);
    let bedrockSize = size;
    if (size >= 2 * VOLUME_EPSILON) {
      shift += VOLUME_EPSILON;
      bedrockSize = size - 2 * VOLUME_EPSILON;
    } else if (axis === "y") shift -= VOLUME_EPSILON;
    else unfixed.push(axis);
    const o = volume[axis];
    if (o !== undefined) args.push(`${axis}=${fixed(o + shift)}`);
    else if (shift !== 0) args.push(`${axis}=~${fixed(shift)}`);
    args.push(`d${axis}=${fixed(bedrockSize)}`);
  }
  return { args, ...(unfixed.length ? { warning: `${touch}（幅 1 の ${unfixed.join("・")} 軸）` } : {}) };
}

/** Java のセレクタを BE の書き方にする */
export function rewriteSelector(sel: EntitySelector): SelectorRewrite {
  const out: string[] = [];
  const warnings: string[] = [];
  let variable = sel.variable;
  let limit: number | undefined;
  let sort: string | undefined;
  if (variable === "n") {
    // @n は @e[limit=1,sort=nearest]
    variable = "e";
    limit = 1;
    sort = "nearest";
  }
  const volume: Partial<Record<VolumeKey, number>> = {};
  for (const a of sel.arguments) {
    const v = a.value;
    const not = a.negated ? "!" : "";
    switch (a.key) {
      case "distance":
        if (v.kind !== "range") break;
        if (v.range.min !== undefined) out.push(`rm=${num(v.range.min)}`);
        if (v.range.max !== undefined) out.push(`r=${num(v.range.max)}`);
        break;
      case "x": case "y": case "z": case "dx": case "dy": case "dz":
        if (v.kind === "number") volume[a.key] = v.value;
        break;
      case "limit":
        if (v.kind === "number") limit = v.value;
        break;
      case "sort":
        if (v.kind === "string") sort = v.value;
        break;
      case "type": {
        if (v.kind !== "resource") break;
        if (v.tag) return { ok: false, message: `エンティティの種類のタグ（type=#${v.id}）は BE にない` };
        const be = bedrockEntityType(v.id);
        if (!be) return { ok: false, message: `BE に対応のないエンティティの種類 ${v.id}` };
        out.push(`type=${not}${be}`);
        break;
      }
      case "tag":
        if (v.kind === "string") out.push(`tag=${not}${v.value}`);
        break;
      case "name":
        if (v.kind === "string") out.push(`name=${not}${quoteIfNeeded(v.value)}`);
        break;
      case "scores":
        if (v.kind === "scores") out.push(`scores={${Object.entries(v.scores).map(([k, r]) => `${k}=${formatRange(r)}`).join(",")}}`);
        break;
      case "level":
        if (v.kind !== "range") break;
        if (v.range.min !== undefined) out.push(`lm=${num(v.range.min)}`);
        if (v.range.max !== undefined) out.push(`l=${num(v.range.max)}`);
        break;
      case "gamemode":
        if (v.kind === "string") out.push(`m=${not}${v.value}`);
        break;
      case "x_rotation":
      case "y_rotation": {
        if (v.kind !== "range") break;
        const k = a.key === "x_rotation" ? "rx" : "ry";
        if (v.range.min !== undefined) out.push(`${k}m=${num(v.range.min)}`);
        if (v.range.max !== undefined) out.push(`${k}=${num(v.range.max)}`);
        break;
      }
      case "team":
        return { ok: false, message: "BE にチームはない（team=）" };
      case "nbt":
      case "advancements":
        return { ok: false, message: `${a.key}= はランタイムで評価する` };
      case "predicate":
        return { ok: false, message: `${a.key}= はランタイムで評価する（未実装）` };
      default:
        return { ok: false, message: `未対応のセレクタ引数 '${a.key}'` };
    }
  }
  const box = rewriteVolume(volume, sel.arguments.some(a => a.key === "distance"));
  out.push(...box.args);
  if (box.warning) warnings.push(box.warning);
  if (namesNonPlayers(sel)) warnings.push("BE の name= は、プレイヤー以外の名前を Java と同じには比べない（大文字と小文字を区別せず、書式コードも比べ、名前のないエンティティを種類の名前で選ばない）");
  // 並べ方と数：BE の c は近い順（負なら遠い順）で選ぶ
  if (limit !== undefined) {
    if (sort === "furthest") out.push(`c=${-limit}`);
    else if (sort === "random") {
      if (variable !== "r") return { ok: false, message: "sort=random は @r でしか BE に書けない" };
      out.push(`c=${limit}`);
    } else {
      if (sort === undefined || sort === "arbitrary") {
        if (variable === "e" || variable === "a") warnings.push(`limit=${limit} の選び方が変わる（Java は読み込み順、BE は近い順）`);
      }
      out.push(`c=${limit}`);
    }
  } else if (sort !== undefined && sort !== "arbitrary") {
    warnings.push(`limit のない sort=${sort} を落とした（実行順が変わり得る）`);
  }
  return { ok: true, value: out.length ? `@${variable}[${out.join(",")}]` : `@${variable}`, warnings };
}
/** 文字列のセレクタ（テキストの selector など）を読んで書き換える。集計（tools/text-components.ts）でも使う */
export function rewriteSelectorString(s: string): SelectorRewrite {
  try {
    const r = new StringReader(s);
    const sel = readSelector(r);
    if (r.canRead()) return { ok: false, message: `セレクタの後ろに余分な文字 '${r.remaining()}'` };
    return rewriteSelector(sel);
  } catch (e) {
    if (e instanceof CommandSyntaxError) return { ok: false, message: `セレクタとして読めない: ${e.message}` };
    throw e;
  }
}

// ---- 書き換えの組み立て ----

class Editor {
  readonly source: string;
  private readonly edits: { start: number; end: number; text: string }[] = [];
  readonly issues: RewriteIssue[] = [];

  constructor(source: string) {
    this.source = source;
  }

  replace(start: number, end: number, text: string): void {
    if (this.source.slice(start, end) === text) return;
    this.edits.push({ start, end, text });
  }

  /** その範囲がすでに書き換えられているか（コマンドごとの処理が共通の処理より先に書き換えたもの） */
  touched(start: number, end: number): boolean {
    return this.edits.some((e) => e.start < end && start < e.end);
  }

  unsupported(message: string): void {
    this.issues.push({ severity: "unsupported", message });
  }

  warn(message: string): void {
    if (!this.issues.some((i) => i.message === message)) this.issues.push({ severity: "warning", message });
  }

  get failed(): boolean {
    return this.issues.some((i) => i.severity === "unsupported");
  }

  get changed(): boolean {
    return this.edits.length > 0;
  }

  result(): string {
    let out = "";
    let at = 0;
    for (const e of [...this.edits].sort((a, b) => a.start - b.start)) {
      if (e.start < at) throw new Error(`書き換えの範囲が重なった: ${this.source}`);
      out += this.source.slice(at, e.start) + e.text;
      at = e.end;
    }
    return out + this.source.slice(at);
  }
}

/** 文中のセレクタ（`say` の @e[...] など）を書き換える */
function rewriteMessage(message: string, ed: Editor): string {
  let out = "";
  let i = 0;
  while (i < message.length) {
    const at = message.indexOf("@", i);
    if (at < 0) break;
    // @ の次がセレクタの文字で、その次が語の続きでないものだけをセレクタとみなす
    if (!/[parsen]/.test(message[at + 1] ?? "") || /[A-Za-z0-9_]/.test(message[at + 2] ?? " ")) {
      out += message.slice(i, at + 1);
      i = at + 1;
      continue;
    }
    out += message.slice(i, at);
    const r = new StringReader(message, at);
    let sel: EntitySelector;
    try {
      sel = readSelector(r);
    } catch (e) {
      if (!(e instanceof CommandSyntaxError)) throw e;
      out += "@";
      i = at + 1;
      continue;
    }
    const w = rewriteSelector(sel);
    if (!w.ok) {
      ed.unsupported(`文中のセレクタ: ${w.message}`);
      out += message.slice(at, r.cursor);
    } else {
      w.warnings.forEach((m) => ed.warn(m));
      out += w.value;
    }
    i = r.cursor;
  }
  return out + message.slice(i);
}

/** 節ごとの共通の書き換え（セレクタ、ブロック、テキスト、ディメンション、時間） */
function rewriteNode(n: ParsedNode, ctx: RewriteIRContext, ed: Editor): void {
  const v = n.value;
  if (!v || ed.touched(n.start, n.end)) return;
  switch (v.kind) {
    case "selector": {
      const r = rewriteSelector(v.selector);
      if (!r.ok) return ed.unsupported(r.message);
      r.warnings.forEach((m) => ed.warn(m));
      ed.replace(n.start, n.end, r.value);
      return;
    }
    case "block": {
      const text = n.parser === "minecraft:block_predicate" ? rewriteBlockPredicate(v, ctx, ed) : rewriteBlockState(v, ctx, ed);
      if (text !== undefined) ed.replace(n.start, n.end, text);
      return;
    }
    case "text":
      return rewriteTextNode(n, v.value, { selector: rewriteSelectorString }, ed);
    case "time":
      ed.replace(n.start, n.end, String(v.ticks));
      return;
    case "name":
      // BE は `#a`（execute if score の中）や `$b`（どこでも）を引用符なしでは読めない。引用符で囲めば読める（BDS 1.26.63.1 で実測）
      if (n.parser === "minecraft:score_holder" && v.value !== "*") ed.replace(n.start, n.end, quoteIfNeeded(v.value));
      return;
    case "string":
      if (n.parser === "minecraft:message") ed.replace(n.start, n.end, rewriteMessage(v.value, ed));
      return;
    case "resource":
      if (n.parser === "minecraft:dimension") {
        const d = DIMENSIONS[v.id];
        if (!d) return ed.unsupported(`BE にないディメンション ${v.id}`);
        ed.replace(n.start, n.end, d);
      }
      return;
    case "item":
      // give が自分で書き換える。ほかの場所のアイテムは各コマンドで未対応にしている
      return;
    default:
      return;
  }
}

const literals = (nodes: ParsedNode[]): string[] => nodes.filter((n) => n.kind === "literal").map((n) => n.name);
const arg = (nodes: ParsedNode[], name: string): ParsedNode | undefined => nodes.find((n) => n.kind === "argument" && n.name === name);

type CommandHandler = (nodes: ParsedNode[], head: ParsedNode, ctx: RewriteIRContext, ed: Editor, ir: import("./parser.ts").CommandIR) => void;

const ok: CommandHandler = () => {};

const COMMANDS: Record<string, CommandHandler> = {
  say: ok,
  forceload: (nodes, head, _ctx, ed) => {
    const [operation, option] = literals(nodes);
    if (operation === "query") return ed.unsupported("forceload query は tickingarea で照会できない");
    if (operation === "remove" && option === "all") {
      ed.replace(head.start, nodes.at(-1)!.end, "tickingarea remove_all");
      return ed.warn("remove_all は変換器以外の tickingarea も削除する");
    }
    const from = arg(nodes, "from")?.value;
    const to = arg(nodes, "to")?.value ?? from;
    if (from?.kind !== "coordinates" || to?.kind !== "coordinates" ||
        [...from.coordinates, ...to.coordinates].some(c => c.kind !== "absolute")) {
      return ed.unsupported("相対座標の forceload は領域名を静的に決められない");
    }
    const [x1, z1] = from.coordinates.map(c => Math.floor(c.value / 16));
    const [x2, z2] = to.coordinates.map(c => Math.floor(c.value / 16));
    if (x1 === undefined || z1 === undefined || x2 === undefined || z2 === undefined) return ed.unsupported("forceload の座標が不正");
    const [minX, maxX] = [Math.min(x1, x2), Math.max(x1, x2)];
    const [minZ, maxZ] = [Math.min(z1, z2), Math.max(z1, z2)];
    if ((maxX - minX + 1) * (maxZ - minZ + 1) >= 100) return ed.unsupported("forceload の範囲は tickingarea の上限（100 チャンク未満）を超える");
    const name = `je2be_fl_${[minX, minZ, maxX, maxZ].map(n => n < 0 ? `n${-n}` : `p${n}`).join("_")}`;
    const replacement = operation === "add"
      ? `tickingarea add ${minX * 16} 0 ${minZ * 16} ${maxX * 16 + 15} 0 ${maxZ * 16 + 15} ${name}`
      : `tickingarea remove ${name}`;
    ed.replace(head.start, nodes.at(-1)!.end, replacement);
    ed.warn("tickingarea は最大10領域。重複や部分解除は Java の forceload と異なる");
  },
  tellraw: ok,
  summon: (nodes, _head, _ctx, ed, ir) => rewriteSummon(nodes, ed, ir),
  kill: (nodes, _head, _ctx, ed) => rewriteKill(nodes, ed),
  tag: (nodes, _head, _ctx, ed) => rewriteTag(nodes, ed),
  title: (nodes, head, _ctx, ed) => rewriteTitleHead(literals(nodes)[0], head, ed),
  teleport: (nodes, _head, _ctx, ed) => rewriteTeleport(nodes, ed),
  setblock: (nodes, _head, ctx, ed, ir) => rewriteSetblock(nodes, ctx, ed, ir),
  fill: (nodes, _head, _ctx, ed) => rewriteFill(nodes, ed),
  place: (nodes, head, ctx, ed) => {
    const template = placeTemplate(nodes, ed.source);
    if ("reason" in template) return ed.unsupported(template.reason);
    const plan = ctx.placeTemplate?.(template);
    if (!plan) return ed.unsupported("place template にはデータパックの構造物ファイルが必要");
    if ("reason" in plan) return ed.unsupported(plan.reason);
    ed.replace(head.start, nodes.at(-1)!.end, plan.command);
  },
  clone: (nodes, _head, ctx, ed) => rewriteClone(nodes, ctx, ed),
  playsound: (_nodes, _head, ctx, ed, ir) => {
    rewriteSound(ir, (id) => ctx.mappings.sound(id), ed);
  },
  particle: (nodes, _head, ctx, ed) => {
    const name = arg(nodes, "name");
    if (name?.value?.kind !== "particle") return;
    const id = ctx.mappings.particle(name.value.id);
    if (!id) ed.unsupported(`BE に対応のないパーティクル ${name.value.id}`);
    const pos = arg(nodes, "pos");
    const delta = arg(nodes, "delta")?.value;
    const speed = arg(nodes, "speed")?.value;
    const count = arg(nodes, "count")?.value;
    const unsupported = [
      name.value.options && "粒子のオプション（色や種類など）",
      delta?.kind === "coordinates" && delta.coordinates.some((c) => c.kind !== "absolute" || c.value !== 0) && "拡散・方向（delta）",
      speed?.kind === "number" && speed.value !== 0 && "速度（speed）",
      count?.kind === "number" && count.value > 1 && `個数（count=${count.value}）`,
      literals(nodes).includes("force") && "表示範囲（force）",
      arg(nodes, "viewers") && "表示対象（viewers）",
    ].filter(Boolean);
    if (unsupported.length) ed.unsupported(`BE の particle で指定できない引数：${unsupported.join("、")}`);
    if (!id || unsupported.length) return;
    const position = pos ? ed.source.slice(pos.start, pos.end) : "~ ~ ~";
    ed.replace(name.start, nodes.at(-1)!.end, `${id} ${position}`);
    ed.warn("BE のパーティクルはエミッターを使うため、粒子の数や見た目が変わり得る");
  },
  clear: (nodes, head, ctx, ed) => rewriteClear(nodes, head, ctx.mappings, ed),
  experience: (nodes, head, _ctx, ed) => rewriteExperience(nodes, head, ed),
  spawnpoint: (nodes, head, _ctx, ed) => rewriteSpawn(nodes, head, ed),
  setworldspawn: (nodes, head, _ctx, ed) => rewriteSpawn(nodes, head, ed),
  effect: (nodes, head, _ctx, ed) => rewriteEffect(nodes, head, ed),
  gamemode: ok,
  time: (nodes, _head, ctx, ed) => {
    const [sub, option] = literals(nodes);
    if (sub === "add" || (sub === "query" && ["time", "gametime", "day", "daytime"].includes(option ?? ""))) return;
    if (sub === "set") {
      if (arg(nodes, "time")) return;
      const timemarker = arg(nodes, "timemarker");
      const marker = timemarker?.value;
      // 旧 Java の day などは絶対時刻。BE のマーカーは次に来る該当時刻へ進める。
      if (timemarker && marker?.kind === "resource" && marker.id.startsWith("minecraft:")) {
        const ticks = DAY_MARKERS.get(marker.id.slice("minecraft:".length));
        if (ticks !== undefined) {
          const version = ctx.sourceVersion ?? ctx.parser.options.version;
          if (version && isEarlierJavaRelease(version, "26.1")) ed.replace(timemarker.start, timemarker.end, String(ticks));
          return;
        }
      }
      const legacyTicks = DAY_MARKERS.get(option ?? "");
      if (legacyTicks !== undefined) {
        const literal = nodes[1]!;
        return ed.replace(literal.start, literal.end, String(legacyTicks));
      }
    }
    ed.unsupported("BE に直接対応する時刻の操作がない");
  },
  weather: (nodes, _head, _ctx, ed) => {
    const duration = arg(nodes, "duration");
    if (duration?.value?.kind !== "time") {
      return ed.warn("weather の継続時間の既定値は BE に従う");
    }
    ed.replace(duration.start, duration.end, String(duration.value.ticks));
  },
  difficulty: (nodes, _head, _ctx, ed) => {
    if (!nodes.length) ed.unsupported("BE の difficulty は難易度を指定する必要がある");
  },
  bossbar: (nodes, _head, _ctx, ed) => ed.unsupported(nodes[0]?.name === "add" ? bossbarDisplayLoss : "bossbar の実行にはランタイムが必要"),
  spectate: (nodes, _head, _ctx, ed) => ed.unsupported(nodes.length ? spectateViewLoss : "spectate の実行にはランタイムが必要"),
  attribute: (nodes, _head, _ctx, ed) => {
    const {warnings} = attributeRuntime.assess({status: "parsed", ir: {source: "", context: [], command: {name: "attribute", nodes}}});
    ed.unsupported(warnings[0] ?? "attribute の実行にはランタイムが必要");
  },
  damage: (nodes, _head, _ctx, ed) => ed.unsupported(damageRewriteIssue(nodes)),
  gamerule: (nodes, _head, _ctx, ed) => rewriteGameRule(nodes, ed),
  recipe: (nodes, _head, ctx, ed) => rewriteRecipe(nodes, ed, ctx.recipes),
  scoreboard: (nodes, _head, _ctx, ed) => {
    const [group, sub] = literals(nodes);
    if (group === "objectives") {
      if (sub === "add") {
        const criteria = arg(nodes, "criteria");
        if (criteria?.value?.kind === "word" && criteria.value.value !== "dummy") {
          ed.unsupported(`評価基準 ${criteria.value.value} は BE にない（dummy だけ）`);
        }
        const display = arg(nodes, "displayName");
        if (display?.value?.kind === "text") {
          const r = toRawText(display.value.value, { selector: rewriteSelectorString });
          const plain = r.issues.some((i) => i.severity === "unsupported") ? undefined : plainText(r.rawtext);
          // 表示名の書き換えは共通の処理（rawtext）を上書きする
          if (plain !== undefined) ed.replace(display.start, display.end, JSON.stringify(plain));
          else {
            ed.warn("書式つきの表示名は BE に書けないため落とした");
            const prev = criteria ?? display;
            ed.replace(prev === display ? display.start : prev.end, display.end, "");
          }
        }
      } else if (sub === "setdisplay") {
        const slot = arg(nodes, "slot");
        const name = slot?.value?.kind === "word" ? slot.value.value : "";
        const be = SCOREBOARD_SLOTS[name];
        if (!be) ed.unsupported(`表示場所 ${name} は BE にない`);
        else if (slot) ed.replace(slot.start, slot.end, be);
      } else if (sub === "modify") ed.unsupported("scoreboard objectives modify は BE にない。静的な表示名はランタイムで目的を再作成し、hearts・数値書式・自動表示名更新は省略する (#386)");
      else if (sub !== "remove" && sub !== "list") ed.unsupported(`scoreboard objectives ${sub} は BE にない`);
    } else if (group === "players") {
      if (sub === "operation") {
        const op = arg(nodes, "operation");
        if (op?.value?.kind === "word" && (op.value.value === "/=" || op.value.value === "%=")) {
          ed.warn(`${op.value.value} は負の数で Java と結果が違う（docs/findings.md）`);
        }
      } else if (sub === "display") {
        ed.warn("保持者ごとの別名は中核に保持するが、BE の identity 表示名へは投影できない。表示には元の保持者名を使う。数値書式は省略する (#386)");
        ed.unsupported("scoreboard players display は BE にない (#386)");
      } else if (!["set", "add", "remove", "reset", "list"].includes(sub ?? "")) ed.unsupported(`scoreboard players ${sub} は BE にない`);
    }
  },
  item: (_nodes, _head, _ctx, ed) => ed.unsupported("item replace のスロット操作にはランタイムが必要"),
  give: (nodes, _head, ctx, ed) => {
    const item = arg(nodes, "item");
    const count = arg(nodes, "count");
    if (item?.value?.kind !== "item") return;
    if (giveNeedsRuntime(item.value)) return ed.unsupported("コンポーネント付きの give と、BE の give に書けないアイテムにはランタイムが必要");
    const target = ctx.mappings.commandItem(item.value.id);
    if (!target) return ed.unsupported(`BE のコマンドで区別できる対応がないアイテム ${item.value.id}`);
    const n = count?.value?.kind === "number" ? count.value.value : 1;
    const data = target.data ?? 0;
    // BE は give <対象> <アイテム> [数] [データ値]。書かれた ID が同じでデータ値がなければ元のまま。旧版の ID は正規化で変わっている（#1401）
    const written = ed.source.slice(item.start, item.end);
    if (!data && (written === target.bedrockId || `minecraft:${written}` === target.bedrockId)) return;
    ed.replace(item.start, count?.end ?? item.end, `${target.bedrockId}${data || count ? ` ${n}` : ""}${data ? ` ${data}` : ""}`);
  },
};
COMMANDS["xp"] = COMMANDS["experience"]!;
COMMANDS["tp"] = COMMANDS["teleport"]!;

/** execute のサブコマンドのうち、BE にもあるもの */
function checkExecuteStep(kind: string, nodes: ParsedNode[], ed: Editor): void {
  const first = nodes[0];
  switch (kind) {
    case "as": case "at": case "rotated": case "facing": case "anchored": case "align":
      return;
    case "in":
      if (first?.value?.kind === "resource" && !hasBedrockDimension(first.value.id)) ed.unsupported(`カスタムディメンション ${first.value.id} は BE にない`);
      return;
    case "positioned":
      if (first?.kind === "literal" && first.name === "over") ed.unsupported("execute positioned over は BE にない");
      return;
    case "if":
    case "unless": {
      const what = first?.name ?? "";
      if (what === "items") ed.unsupported(itemConditionRejection(nodes) ?? "execute items の照合にはランタイムが必要");
      else if (!["score", "entity", "block", "blocks"].includes(what)) ed.unsupported(`execute ${kind} ${what} は BE にない（ランタイムで評価する。未実装）`);
      return;
    }
    default:
      ed.unsupported(`execute ${kind} は BE コマンドに変換できない`);
  }
}

/** The BE commands of a delegated terminal, in execution order. */
export const nativeCommandLines = (command: string): string[] => command.split("\n");

/** `delegated`: the runtime runs the result, so it may hold several commands (`nativeCommandLines`). */
export function rewriteIR(ir: CommandIR, head: ParsedNode, ctx: RewriteIRContext, start: number, delegated = false): RewriteResult {
  const ed = new Editor(ir.source);
  ctx = {...ctx, delegated};
  setIrTextFormat(ir, ctx.parser.options.textFormat);
  prepareItemBlocks(ir, ctx.mappings);
  prepareFallingBlocks(ir, ctx, ctx.sourceVersion ?? ctx.parser.options.version);
  const item = itemCommandRejection(ir, ctx.mappings);
  if (item) return {status: "unsupported", issues: [{severity: "unsupported", message: item}]};
  const sign = compileSignPlacement(ir.command, ctx);
  if (sign) {
    if ("reason" in sign) ed.unsupported(sign.reason);
    else {
      ed.unsupported("看板の文の配置にはランタイムが必要");
      sign.warnings.forEach(warning => ed.warn(warning));
    }
    return { status: "unsupported", issues: ed.issues };
  }
  const container = compileContainerPlacement(ir.command, ctx);
  if (container) {
    if ("reason" in container) ed.unsupported(container.reason);
    else {
      ed.unsupported("容器の中身の配置にはランタイムが必要");
      container.warnings.forEach(warning => ed.warn(warning));
    }
    return { status: "unsupported", issues: ed.issues };
  }
  for (const step of ir.context) {
    checkExecuteStep(step.kind, step.nodes, ed);
    for (const warning of executeSummonWarnings({source: "", context: [step]})) ed.unsupported(warning);
  }
  if (ir.command) {
    const handler = Object.hasOwn(COMMANDS, ir.command.name) ? COMMANDS[ir.command.name] : undefined;
    if (!handler) ed.unsupported(`${ir.command.name} の書き換えは未対応`);
    else {
      if (!ed.failed) handler(ir.command.nodes, head, ctx, ed, ir);
      const volume = volumeIssue(ir.command, delegated);
      if (volume) ed[volume.severity === "warning" ? "warn" : "unsupported"](volume.message);
      // The runtime runs these commands; what it loses is reported with the block.
      for (const warning of [...itemCommandWarnings(ir), ...blockItemWarnings(ir)]) ed.unsupported(warning);
    }
  }
  if (ed.failed) return { status: "unsupported", issues: ed.issues };
  for (const step of ir.context) {
    const [what, position, block] = step.nodes;
    if ((step.kind === "if" || step.kind === "unless") && what?.name === "block" && block?.value?.kind === "block") {
      const text = rewriteBlockCondition(step.kind, ed.source.slice(position!.start, position!.end), block.value, ctx, ed);
      if (text !== undefined) ed.replace(block.start, block.end, text);
    } else for (const node of step.nodes) rewriteNode(node, ctx, ed);
  }
  const filters = delegated && ir.command?.name === "fill" ? fillFilters(ir.command.nodes, ctx, ed) : undefined;
  if (ed.failed) return { status: "unsupported", issues: ed.issues };
  const copied = delegated && ir.command?.name === "clone" ? cloneFilters(ir.command.nodes, ctx) : undefined;
  // rewriteFill accepts nothing after the filter, so each command ends with its own. BE takes the mode of a clone before it.
  if (filters ?? copied) ed.replace(arg(ir.command!.nodes, "filter")!.start, ed.source.length, "");
  for (const node of ir.command?.nodes ?? []) rewriteNode(node, ctx, ed);
  if (ed.failed) return { status: "unsupported", issues: ed.issues };
  let command = ed.result().slice(start);
  if (command.startsWith("/")) command = command.slice(1);
  if (filters) command = filters.map(filter => command + filter).join("\n");
  if (copied) {
    const nodes = ir.command!.nodes, mode = nodes[nodes.indexOf(arg(nodes, "filter")!) + 1]?.name ?? "normal";
    command = copied.map(filter => `${command}${mode} ${filter}`).join("\n");
  }
  return { status: ed.changed ? "rewritten" : "unchanged", command, issues: ed.issues };
}
