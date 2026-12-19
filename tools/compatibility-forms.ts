// Command forms of docs/compatibility/commands.md: every executable form of the Java grammar, judged by the runtime's
// own capability checks with synthetic arguments (#744). No corpus input.
import { chainHostProfile, functionHostProfile, rewriteCommand, type CommandTreeNode, type HostProfile, type RewriteContext } from "@je2be/core";
import { executableShapes, executeModifiers, shapeProbes } from "./compatibility-inventory.ts";
import { runtimeCommandBreakdown, runtimeReasons } from "./runtime-coverage.ts";

type Path = { name: string; node: CommandTreeNode }[];
/** `reasons` are why values or the whole form are rejected; `note` is the rest of the text. */
export type FormVerdict = { state: "yes" | "some" | "no"; note: string; reasons: string[] };
export type FormRow = { form: string } & FormVerdict;
/** Reasons of a partly accepted form apply only to the rejected values. */
export const reasonsText = ({ state, reasons }: FormVerdict): string => reasons.length ? `${state === "some" ? "受け付けない理由: " : ""}${reasons.join("／")}` : "";
type Judged = { command: string; ok: boolean; route?: "core" | "host"; reason?: string };

/** Second values for arguments where the judgement depends on the value. Each is tried alone and all together. */
const alternatives: Record<string, string[]> = {
  "minecraft:nbt_path": ["Tags", "Pos[0]", "Items[0].count"],
  "minecraft:nbt_compound_tag": ['{Tags:["a"]}', "{Health:1f}", "{Items:[]}"],
  "minecraft:nbt_tag": ["[]"],
  "minecraft:block_state": ["minecraft:chest{Items:[]}", "minecraft:jukebox{RecordItem:{}}"],
  "minecraft:block_predicate": ["#minecraft:logs"],
  "minecraft:item_stack": ["minecraft:stone[custom_name=\"a\"]", "minecraft:stone[entity_data={id:\"pig\"}]"],
  "minecraft:item_predicate": ["minecraft:stone[custom_data~{a:1}]", "#minecraft:logs"],
  "minecraft:component": ['{storage:"a:b",nbt:"c"}'],
  "minecraft:loot_predicate": ["a:b"],
  "minecraft:score_holder": ["@s", "*"],
  "minecraft:objective_criteria": ["minecraft.mined:minecraft.stone", "health"],
  "minecraft:scoreboard_slot": ["sidebar.team.red"],
  "minecraft:particle": ["minecraft:dust{color:[1,0,0],scale:1}"],
  "minecraft:item_slot": ["weapon.mainhand"],
  "minecraft:dimension": ["a:b"], "minecraft:block_pos": ["~ ~ ~"], "minecraft:column_pos": ["~ ~"],
  "minecraft:heightmap": ["world_surface"],
  "minecraft:game_profile": ["Steve"],
};
const namedAlternatives: Record<string, string[]> = { integrity: ["0.5"], delta: ["1 1 1"], speed: ["1"], count: ["5"],
  // Cycles with nbt_path, so that the sixth pair reads an entity field into container items.
  sourcePath: ["Tags", "Pos[0]", "Items[0].count", "Tags", "Items[0].count", "Pos[0]"], timemarker: ["minecraft:day", "a:b"] };
const registryAlternatives: Record<string, string[]> = {
  "minecraft:entity_type": ["minecraft:item"], "minecraft:mob_effect": ["minecraft:luck"], "minecraft:recipe": ["a:b"],
};

function probes(path: Path): { text: string; changed: string[] }[] {
  const base = shapeProbes(path).commands[0];
  const options = path.map(({ name, node }) => node.type === "literal" ? []
    : namedAlternatives[name] ?? alternatives[node.parser ?? ""] ?? registryAlternatives[String(node.properties?.registry ?? "")] ?? []);
  const parts = path.map(({ name, node }, i) => node.type === "literal" ? name : shapeProbes([path[i]!]).commands[0] ?? options[i]![0]);
  if (parts.some(part => part === undefined)) return [];
  const list = [{ text: base ?? parts.join(" "), changed: [] as string[] }];
  const push = (changes: [number, string][]) => {
    const words = [...parts];
    for (const [i, value] of changes) words[i] = value;
    list.push({ text: words.join(" "), changed: changes.map(([, value]) => value) });
  };
  for (const [i, values] of options.entries()) for (const value of values) push([[i, value]]);
  const varied = options.flatMap((values, i) => values.length ? [i] : []);
  if (varied.length > 1) for (let k = 0; k < Math.max(...options.map(values => values.length)); k++) push(varied.map(i => [i, options[i]![k % options[i]!.length]!]));
  return list;
}

const JAPANESE = /[぀-ヿ㐀-鿿]/;
/** Reader-facing text of the coverage reasons that are too terse on their own. */
const reasonText: Partial<Record<keyof typeof runtimeReasons, string>> = {
  ...Object.fromEntries((["native", "nativeRandom", "nativeMove", "nativeBossbar", "nativeAttribute", "nativeDamage"] as const)
    .map(reason => [reason, "ランタイムにも BE コマンドにも実装がない"])),
  entityNbt: "エンティティの NBT のこの読み書きに未対応",
  blockNbt: "このブロック NBT に未対応",
  containerNbt: "このブロック NBT に未対応",
  blockRead: "ブロックのタグ・高さマップを条件に使えない",
  blockArguments: "ブロックの NBT 全体はマクロの引数にできない",
  execute: "この修飾句・条件をランタイムが実行できない",
  executeSummon: "この修飾句・条件をランタイムが実行できない",
  executeBossbar: "この修飾句・条件をランタイムが実行できない",
  score: "スコアボードのこの形に未対応",
  scoreDisplay: "スコアボードの表示設定のこの形に未対応",
  scoreObjective: "この評価基準・数値書式に未対応",
  scoreWildcard: "`*`（全保持者）に未対応",
  item: "このアイテム・条件・修飾子に未対応",
  summonType: "この種類を召喚できない",
  summonMannequin: "この種類を召喚できない",
};
/** Development wording that does not help a reader. */
const trim = (message: string) => message.replace(/（仮想 NBT 層 #\d+ の後）$/, "").replace(/(サウンドカテゴリ) .*?を指定/, "$1を指定").replace(/^(BE に対応のないパーティクル) .*/, "$1");
export const coverageReason = (reason: keyof typeof runtimeReasons): string => reasonText[reason] ?? runtimeReasons[reason][0];

function judge(command: string, context: RewriteContext, profile: HostProfile): Judged | undefined {
  const { verdict, shape } = runtimeCommandBreakdown(command, context, profile);
  if (!verdict.handled && verdict.reason === "blockNbt" && / compute /.test(command)) return { command, ok: false, reason: "compute（数値プロバイダー）に未対応" };
  if (verdict.handled) return { command, ok: true, route: verdict.route };
  if (verdict.reason === "syntax") return;
  const specific = verdict.reason.startsWith("native") || ["blockNbt", "containerNbt", "particle", "sound", "click", "templateArguments"].includes(verdict.reason) ? rewriteCommand(command, context) : undefined;
  if (shape?.rejection === "dimension") return { command, ok: false, reason: "BE にないディメンションは指定できない" };
  const message = specific?.status === "unsupported" ? specific.issues.find(issue => issue.severity === "unsupported" && JAPANESE.test(issue.message) && !/書き換えは未対応|未実装|^execute store は/.test(issue.message))?.message : undefined;
  return { command, ok: false, reason: message ? trim(message) : coverageReason(verdict.reason) };
}

const code = (text: string) => text.includes("`") ? `\`\` ${text} \`\`` : `\`${text}\``;
export function verdictOf(path: Path, context: RewriteContext, suffix = ""): FormVerdict | undefined {
  if (path[0]?.name === "execute" && path[1]?.name === "on" && ["attacker", "target"].includes(path[2]?.name ?? "")) {
    // Whether it runs depends on the executor, which a single line does not show (#1064).
    return { state: "some", note: "`interaction` だけ。`target` は最後に右クリック、`attacker` は最後に左クリックしたプレイヤーを選ぶ。モブの攻撃対象・最後の攻撃者は選べず、その行は失敗する", reasons: [] };
  }
  const template = path[0]?.name === "place" && path[1]?.name === "template";
  if (template) {
    // Probe the command form with a resolved, valid asset. Neither corpus analysis nor these probes read user packs.
    context = {...context, placeTemplate: ({position}) => ({command: `structure load je2be:probe ${position}`})};
  }
  const seen: (Judged & { changed: string[] })[] = [];
  let differs = false;
  for (const { text, changed } of probes(path)) {
    const judged = judge(text + suffix, context, functionHostProfile);
    const chain = judge(text + suffix, context, chainHostProfile);
    if (judged?.ok !== chain?.ok) differs = true;
    if (judged) seen.push({ ...judged, changed });
  }
  if (!seen.length) return;
  const accepted = seen.filter(one => one.ok), rejected = seen.filter(one => !one.ok);
  const tail = differs ? ["関数の行での判定。コマンドブロックでは異なる値がある"] : [];
  if (template && accepted.length) {
    return {state: "some", note: "変換可能なデータパック構造物が必要。BE の structure load に委譲",
      reasons: [...new Set(rejected.map(one => one.reason!))]};
  }
  const routes = [...new Set(accepted.map(one => one.route))];
  const route = routes.length === 2 ? "値によりランタイムまたは BE コマンド" : routes[0] === "core" ? "ランタイム" : "BE コマンド";
  if (!rejected.length) {
    const loss = new Set<string>();
    for (const one of accepted.filter(one => one.route === "host")) {
      const rewritten = rewriteCommand(one.command, context);
      if ("issues" in rewritten) for (const issue of rewritten.issues) if (issue.severity === "warning" && JAPANESE.test(issue.message)) loss.add(trim(issue.message));
    }
    return { state: "yes", note: [route, ...loss, ...tail].join("。"), reasons: [] };
  }
  const reasons = [...new Set(rejected.map(one => one.reason!))];
  if (!accepted.length) return { state: "no", note: tail.join(), reasons };
  // Name only values that decide alone; a rejected base value is the probe word itself.
  const single = (list: typeof seen) => [...new Set(list.filter(one => one.changed.length === 1).map(one => one.changed[0]!))];
  const bad = single(rejected), good = single(accepted);
  const baseOk = seen[0]!.ok;
  const values = good.length ? good : [...new Set(accepted[0]!.changed)];
  const example = baseOk ? `受け付けない値の例: ${bad.map(code).join("、")}` : `受け付ける値の例: ${values.map(code).join("、")}`;
  return { state: "some", note: [example, ...tail].join("。"), reasons };
}

interface Tree { verdict?: FormVerdict; children: Map<string, Tree> }
const token = (name: string, node: CommandTreeNode) => node.type === "literal" ? name : `<${name}>`;

function insert(root: Tree, path: Path, verdict: FormVerdict): void {
  let cursor = root;
  for (const { name, node } of path) {
    const key = token(name, node);
    let next = cursor.children.get(key);
    if (!next) cursor.children.set(key, next = { children: new Map() });
    cursor = next;
  }
  cursor.verdict = verdict;
}

/** Forms below a node. A subtree with one verdict becomes `…`, and siblings with equal subtrees are joined. */
function rowsOf(tree: Tree): FormRow[] {
  const groups = new Map<string, { names: string[]; rows: FormRow[] }>();
  for (const [name, child] of tree.children) {
    const rows = rowsOf(child), key = JSON.stringify(rows);
    const group = groups.get(key);
    if (group) group.names.push(name); else groups.set(key, { names: [name], rows });
  }
  const rows = [...(tree.verdict ? [{ form: "", ...tree.verdict }] : []),
    ...[...groups.values()].flatMap(({ names, rows }) => rows.map(row => ({ ...row, form: `${names.length > 1 ? `(${names.join("|")})` : names[0]}${row.form ? ` ${row.form}` : ""}` })))];
  const [first, ...rest] = rows;
  // A wholly rejected subtree is one row with every reason in it.
  if (first && rest.length && rows.every(row => row.state === "no" && !row.note)) {
    const reasons = [...new Set(rows.flatMap(row => row.reasons))];
    if (reasons.length <= 3) return [{ form: "…", state: "no", note: "", reasons }];
  }
  return first && rest.length && rest.every(row => row.state === first.state && row.note === first.note && String(row.reasons) === String(first.reasons)) ? [{ ...first, form: "…" }] : rows;
}

export interface CommandForms { name: string; aliases: string[]; state: FormVerdict["state"]; rows: FormRow[]; unjudged: string[] }

/** Forms by root command. `gamerule` has its own table and `execute` its modifiers. */
export function commandForms(context: RewriteContext): CommandForms[] {
  const root = context.parser.root, modifiers = executeModifiers(root);
  const trees = new Map<string, { tree: Tree; unjudged: string[] }>();
  for (const [id, path] of executableShapes(root)) {
    const name = path[0]!.name;
    if (modifiers.has(id) || name === "execute" || name === "gamerule") continue;
    let entry = trees.get(name);
    if (!entry) trees.set(name, entry = { tree: { children: new Map() }, unjudged: [] });
    const verdict = verdictOf(path, context);
    if (verdict) insert(entry.tree, path.slice(1), verdict);
    else entry.unjudged.push(path.map(({ name, node }) => token(name, node)).join(" "));
  }
  const aliases = new Map<string, string[]>();
  for (const [name, node] of Object.entries(root.children ?? {})) {
    const target = node.redirect?.length === 1 ? node.redirect[0]! : undefined;
    if (target) aliases.set(target, [...aliases.get(target) ?? [], name]);
  }
  return [...trees].sort(([a], [b]) => a < b ? -1 : 1).map(([name, { tree, unjudged }]) => {
    const rows = rowsOf(tree).map(row => ({ ...row, form: [name, row.form].filter(Boolean).join(" ") }));
    const states = new Set(rows.map(row => row.state));
    return { name, aliases: aliases.get(name) ?? [], state: states.size === 1 ? rows[0]!.state : "some", rows, unjudged };
  });
}

/** `execute` modifiers and conditions, judged in front of a command that is always accepted. */
export function executeForms(context: RewriteContext): FormRow[] {
  const tree: Tree = { children: new Map() };
  for (const path of executeModifiers(context.parser.root).values()) {
    if (path.length === 1) continue;
    const verdict = verdictOf(path, context, " run say a");
    if (!verdict) throw new Error(`No probe for ${path.map(step => step.name).join(" ")}`);
    insert(tree, path.slice(1), verdict);
  }
  return rowsOf(tree).map(row => ({ ...row, form: `execute ${row.form}`, note: row.state === "yes" ? row.note.replace(/^(ランタイム|BE コマンド)。?/, "") : row.note }));
}
