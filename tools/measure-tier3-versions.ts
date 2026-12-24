// 旧版の作品を Tier3 で検証する方式を、対象にできる関数の数で比べる（#1374）。
// 使い方: node tools/measure-tier3-versions.ts <展開した Java ワールド> [--details <リポジトリ外の出力.json>]
// 作品の版と固定版の Java サーバーに関数を丸ごと読ませ、受理された数を出す。関数は実行しない。
// 標準出力は件数だけ。--details には関数の ID が入るので、リポジトリに置かない。
// 数えるのは「記録に使う文が読めて、旧形式の値が残らない」ことで、実行結果の一致は確かめない。
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { parseArgs } from "node:util";
import { JavaServer } from "@je2be/bridge";
import { fixedJavaVersion, grammarRoot, JavaWorld, loadGrammarTree, loadJavaGrammars, readJavaValidationContext, type JavaGrammarInstallation } from "@je2be/converter";
import { CommandParser, normalizeCommandIR, toCommandIR, type ArgumentValue, type CommandIR, type NbtTag, type ParsedNode } from "@je2be/core";

type Path = Extract<ArgumentValue, { kind: "nbtPath" }>["path"];
type Selector = Extract<ArgumentValue, { kind: "selector" }>["selector"];
type Range = Extract<ArgumentValue, { kind: "range" }>["range"];

// ---- 正規化した値を 26.3 の文に戻す。変わった引数にだけ使う ----

const bare = (s: string): string => /^[A-Za-z0-9_]+$/.test(s) ? s : JSON.stringify(s);

function snbt(t: NbtTag): string {
  switch (t.type) {
    case "byte": return `${t.value}b`;
    case "short": return `${t.value}s`;
    case "int": return `${t.value}`;
    case "long": return `${t.value}L`;
    case "float": return `${t.value}f`;
    case "double": return `${t.value}d`;
    case "string": return JSON.stringify(t.value);
    case "byteArray": return `[B;${[...t.value].map(v => `${v}b`).join(",")}]`;
    case "intArray": return `[I;${[...t.value].join(",")}]`;
    case "longArray": return `[L;${[...t.value].map(v => `${v}L`).join(",")}]`;
    case "list": return `[${t.value.map(snbt).join(",")}]`;
    case "compound": return `{${[...t.value].map(([k, v]) => `${bare(k)}:${snbt(v)}`).join(",")}}`;
  }
}

const range = (r: Range): string => r.min !== undefined && r.min === r.max ? `${r.min}` : `${r.min ?? ""}..${r.max ?? ""}`;

function nbtPath(path: Path): string {
  return path.map((n, i) => n.kind === "key" ? `${i ? "." : ""}${bare(n.key)}`
    : n.kind === "index" ? `[${n.index}]` : n.kind === "all" ? "[]" : n.compound ? snbt(n.filter) : `[${snbt(n.filter)}]`).join("");
}

function selector(s: Selector): string {
  const args = s.arguments.map(({ key, negated, value: v }) => {
    const text = v.kind === "range" ? range(v.range) : v.kind === "resource" ? `${v.tag ? "#" : ""}${v.id}` : v.kind === "nbt" ? snbt(v.value)
      : v.kind === "scores" ? `{${Object.entries(v.scores).map(([k, r]) => `${k}=${range(r)}`).join(",")}}`
      : v.kind === "advancements" ? undefined : `${v.value}`;
    if (text === undefined) throw new Error("advancements= を文に戻せない");
    return `${key}=${negated ? "!" : ""}${v.kind === "string" && v.value ? bare(text) : text}`;
  });
  return `@${s.variable}${args.length ? `[${args.join(",")}]` : ""}`;
}

function text(v: ArgumentValue): string {
  switch (v.kind) {
    case "nbt": return snbt(v.value);
    case "nbtPath": return nbtPath(v.path);
    case "selector": return selector(v.selector);
    case "text": return snbt(v.value);
    case "resource": return `${v.tag ? "#" : ""}${v.id}`;
    case "particle": return `${v.id}${v.options ? snbt(v.options) : ""}`;
    case "item": return `${v.id}${v.components.length ? `[${v.components.map(c => `${c.removed ? "!" : ""}${c.key}${c.value ? `=${snbt(c.value)}` : ""}`).join(",")}]` : ""}`;
    case "itemPredicate": return `${v.tag ? "#" : ""}${v.id}${v.alternatives.length ? `[${v.alternatives.map(group =>
      group.map(t => `${t.negated ? "!" : ""}${t.key}${t.op ? `${t.op}${snbt(t.value!)}` : ""}`).join("|")).join(",")}]` : ""}`;
    case "block": {
      const states = Object.entries(v.states).map(([k, s]) => `${k}=${s}`).join(",");
      return `${v.tag ? "#" : ""}${v.id}${states ? `[${states}]` : ""}${v.nbt ? snbt(v.nbt) : ""}`;
    }
    case "coordinates": return v.coordinates.map(c => `${{ absolute: "", relative: "~", local: "^" }[c.kind]}${c.kind !== "absolute" && !c.value ? "" : c.value}`).join(" ");
    default: throw new Error(`${v.kind} を文に戻せない`);
  }
}

// ---- 1 行の分類 ----

/** 1 個の指定。固定版は旧形式の `Count:1b` を無視して 1 個にするので、書き方の差だけなら意味は変わらない */
const isDefaultCount = (key: string, tag: NbtTag): boolean => (key === "Count" || key === "count") && tag.value === 1;

const plain = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => typeof v === "bigint" ? `${v}L`
  : v instanceof Map ? [...v].filter(([k, t]) => !isDefaultCount(k as string, t as NbtTag)) : ArrayBuffer.isView(v) ? Array.from(v as Int8Array, String) : v) ?? "";

function nodesOf(ir: CommandIR): ParsedNode[] {
  return [...ir.context.flatMap(step => step.nodes), ...(ir.command?.nodes ?? []), ...(ir.command?.run ? nodesOf(ir.command.run) : [])];
}

/** 見た目と音だけのコマンド。相手のプレイヤーがいなくても、観測するスコアやブロックは変わらない */
const DISPLAY = new Set(["tellraw", "title", "playsound", "stopsound", "particle"]);
const playerNodes = (ir: CommandIR): ParsedNode[] => [...ir.context.flatMap(step => step.nodes), ...(!ir.command || DISPLAY.has(ir.command.name) ? [] : ir.command.nodes), ...(ir.command?.run ? playerNodes(ir.command.run) : [])];

const hasKey = (value: unknown, keys: ReadonlySet<string>): boolean =>
  value instanceof Map ? [...value].some(([k, v]) => keys.has(k as string) || hasKey(v, keys))
    : Array.isArray(value) ? value.some(v => hasKey(v, keys))
    : !!value && typeof value === "object" && !ArrayBuffer.isView(value) && ("kind" in value && value.kind === "key" && "key" in value && keys.has(value.key as string) || Object.values(value).some(v => hasKey(v, keys)));

/** 旧形式のアイテムが残るか。`Count:1b` だけなら、固定版が無視しても既定の 1 個で同じになる */
function oldStack(value: unknown): boolean {
  if (value instanceof Map) return value.has("tag") || value.has("Count") && !isDefaultCount("Count", value.get("Count") as NbtTag) || [...value.values()].some(oldStack);
  if (Array.isArray(value)) return value.some(oldStack);
  return !!value && typeof value === "object" && !ArrayBuffer.isView(value) && ("kind" in value && value.kind === "key" && "key" in value && (value.key === "tag" || value.key === "Count") || Object.values(value).some(oldStack));
}
const TEXT_EVENTS = new Set(["clickEvent", "hoverEvent"]);

interface Line {
  text: string;
  /** 正規化で値が変わった引数の種類 */
  changed: string[];
  failed?: string;
  /** 正規化の後も旧形式のアイテム（tag・1 個でない Count）が残る */
  leftover: boolean;
  textEvent: boolean;
  calls: string[];
  /** 演出以外で @a・@p・@r を使う。偽プレイヤーがいないと、働いたときの結果を記録できない */
  player: boolean;
}

function readLine(source: string, parser: CommandParser, version: string): Line {
  const line: Line = { text: source, changed: [], leftover: false, textEvent: false, calls: [], player: false };
  if (source.startsWith("$")) return { ...line, failed: "マクロ" };
  const parsed = parser.parse(source);
  if (!parsed.ok) return { ...line, failed: "文法" };
  const before = toCommandIR(source, parsed.nodes);
  for (const n of parsed.nodes) if (n.parser === "minecraft:function" && n.value?.kind === "resource") line.calls.push(`${n.value.tag ? "#" : ""}${n.value.id}`);
  line.player = playerNodes(before).some(n => n.value?.kind === "selector" && ["a", "p", "r"].includes(n.value.selector.variable));
  line.textEvent = hasKey(parsed.nodes.filter(n => n.value?.kind === "text"), TEXT_EVENTS);
  const result = normalizeCommandIR(before, version);
  if (!result.ok) return { ...line, failed: result.reason };
  const old = new Map(nodesOf(before).map(n => [n.start, n]));
  const edits: { start: number; end: number; text: string }[] = [];
  for (const n of nodesOf(result.ir)) {
    const from = old.get(n.start);
    if (n.value?.kind !== "text" && oldStack(n.value)) line.leftover = true;
    // 粒子の値は 1.20.4 の文でも 1.20.5 の形で読むので、値ではなく文で比べる
    if (!from || !n.value || from.kind === "literal" || n.value.kind !== "particle" && plain({ ...from.value, legacyCount: undefined, nbtText: undefined }) === plain({ ...n.value, legacyCount: undefined, nbtText: undefined })) continue;
    const after = text(n.value), written = source.slice(n.start, n.end);
    if (after === written || after === `minecraft:${written}`) continue;
    line.changed.push(n.value.kind);
    edits.push({ start: n.start, end: n.end, text: after });
  }
  for (const e of edits.sort((a, b) => b.start - a.start)) line.text = line.text.slice(0, e.start) + e.text + line.text.slice(e.end);
  return line;
}

// ---- パック ----

const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(join(dir, e.name)) : e.isFile() ? [join(dir, e.name)] : []);
const functionId = (pack: string, file: string): string | undefined => {
  const m = /^data\/([^/]+)\/functions?\/(.+)\.mcfunction$/.exec(relative(pack, file));
  return m ? `${m[1]}:${m[2]}` : undefined;
};
/** 1.21 で単数形になった定義のディレクトリ */
const RENAMED = [["functions", "function"], ["advancements", "advancement"], ["loot_tables", "loot_table"], ["predicates", "predicate"], ["recipes", "recipe"],
  ["structures", "structure"], ["item_modifiers", "item_modifier"], ["tags/functions", "tags/function"], ["tags/blocks", "tags/block"], ["tags/items", "tags/item"], ["tags/entity_types", "tags/entity_type"]] as const;

/** 読み込みだけを見るため、load・tick から動く処理を外したコピーを作る */
function copyPack(source: string, target: string, grammar: Pick<JavaGrammarInstallation, "packFormat" | "source">, rewrite?: (id: string, body: string) => string): void {
  cpSync(source, target, { recursive: true });
  for (const name of ["load", "tick"]) for (const dir of ["functions", "function"]) rmSync(join(target, "data/minecraft/tags", dir, `${name}.json`), { force: true });
  if (rewrite) for (const file of files(target)) {
    const id = functionId(target, file);
    if (id) writeFileSync(file, rewrite(id, readFileSync(file, "utf8")));
  }
  if (grammar.source.functionDirectory === "function") {
    for (const ns of readdirSync(join(target, "data"))) for (const [from, to] of RENAMED) {
      const dir = join(target, "data", ns, from);
      if (statSync(dir, { throwIfNoEntry: false })?.isDirectory()) renameSync(dir, join(target, "data", ns, to));
    }
    // 旧形式の定義が 1 つでも読めないと固定版は起動しない。関数の判定に要る ID と条件の名前だけを残す
    for (const file of files(target)) {
      const kind = /^data\/[^/]+\/(advancement|predicate|loot_table|recipe|item_modifier)\//.exec(relative(target, file))?.[1];
      if (kind === "advancement") {
        const { criteria = {} } = JSON.parse(readFileSync(file, "utf8")) as { criteria?: object };
        writeFileSync(file, JSON.stringify({ criteria: Object.fromEntries(Object.keys(criteria).map(name => [name, { trigger: "minecraft:impossible" }])) }));
      } else if (kind === "predicate") writeFileSync(file, JSON.stringify({ type: "minecraft:random_chance", chance: 1 }));
      else if (kind === "loot_table") writeFileSync(file, "{}");
      else if (kind) rmSync(file);
      // 1.21.9 の改名。1 つでも知らないブロックがあるとタグごと読めず、使う関数も読めない
      else if (rewrite && /\/tags\/block\//.test(file)) writeFileSync(file, readFileSync(file, "utf8").replaceAll('"minecraft:chain"', '"minecraft:iron_chain"'));
    }
    const meta = join(target, "pack.mcmeta");
    const old = JSON.parse(readFileSync(meta, "utf8")) as { pack: object };
    writeFileSync(meta, JSON.stringify({ ...old, pack: { description: "je2be", min_format: grammar.packFormat, max_format: grammar.packFormat } }));
  }
}

/** パックを読ませ、読み込めなかった関数と、関数以外の読み込みエラーを返す */
async function load(pack: string, builtin: string[], runtime?: JavaGrammarInstallation): Promise<{ failed: Map<string, string>; other: string[]; seconds: number }> {
  const from = Date.now();
  const java = await JavaServer.start({ datapacks: [pack], initialEnabledPacks: [...builtin, "file/pack"], forceload: [0, 0, 15, 15], ...(runtime ? { runtime } : {}) });
  try {
    if (!(await java.exec("datapack list enabled")).includes("file/pack")) throw new Error("パックが有効にならない");
    const failed = new Map<string, string>(), other: string[] = [];
    java.log.forEach((line, i) => {
      const id = /Failed to load function ([a-z0-9_.-]+:[a-z0-9_./-]+)/.exec(line)?.[1];
      if (id) failed.set(id, [line, ...java.log.slice(i + 1, i + 3)].find(l => l.includes("Whilst parsing"))?.replace(/^.*Whilst parsing command on line \d+: /, "") ?? line);
      else if (/\/ERROR\]/.test(line)) other.push(line);
    });
    return { failed, other, seconds: (Date.now() - from) / 1000 };
  } finally { await java.stop(); }
}

/** 片方が失敗しても、もう片方のサーバーが止まるのを待ってから失敗する */
async function both<T>(a: Promise<T>, b: Promise<T>): Promise<[T, T]> {
  await Promise.allSettled([a, b]);
  return Promise.all([a, b]);
}

const count = (values: Iterable<string>): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const v of values) out[v] = (out[v] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort((a, b) => b[1] - a[1]));
};

const { values: options, positionals } = parseArgs({ allowPositionals: true, options: { details: { type: "string" } } });
if (positionals.length !== 1) throw new Error("usage: node tools/measure-tier3-versions.ts <Java ワールド> [--details <出力.json>]");
const world = positionals[0]!;
const dataVersion = new JavaWorld(world).dataVersion();
const grammar = loadJavaGrammars(grammarRoot).find(g => g.dataVersion === dataVersion);
if (!grammar) throw new Error(`DataVersion ${dataVersion} の版がない。npm run setup:grammars -- <版> を実行する`);
const fixed = { packFormat: (JSON.parse(readFileSync("tools/servers.json", "utf8")) as { java: { packFormat: number } }).java.packFormat, source: { ...grammar.source, functionDirectory: "function" as const } };
const parser = new CommandParser(loadGrammarTree(grammar), grammar);
const packs = readdirSync(join(world, "datapacks"), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => join(world, "datapacks", e.name));
if (packs.length !== 1) throw new Error("展開済みのパックが 1 つのワールドだけを扱う");
const pack = packs[0]!;

const functions = new Map<string, Line[]>();
const tags = new Map<string, string[]>();
for (const file of files(pack)) {
  const id = functionId(pack, file);
  if (id) functions.set(id, readFileSync(file, "utf8").split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith("#")).map(l => readLine(l, parser, grammar.version)));
  const tag = /^data\/([^/]+)\/tags\/functions?\/(.+)\.json$/.exec(relative(pack, file));
  if (tag) tags.set(`#${tag[1]}:${tag[2]}`, (JSON.parse(readFileSync(file, "utf8")) as { values: (string | { id: string })[] }).values.map(v => typeof v === "string" ? v : v.id));
}

/** 組み込みパックの有効順。実験的パックがなければ、それで増えるブロックなどを使う関数は作品の版でも読めない */
const builtin = readJavaValidationContext(world).packOrder.flatMap(p => "builtin" in p ? [p.builtin] : []);

const work = mkdtempSync(join(tmpdir(), "je2be-tier3-versions-"));
try {
  const dirs = Object.fromEntries(["source", "raw", "normalized"].map(name => [name, join(work, name, "pack")])) as Record<"source" | "raw" | "normalized", string>;
  for (const d of Object.values(dirs)) mkdirSync(join(d, ".."), { recursive: true });
  copyPack(pack, dirs.source, grammar);
  copyPack(pack, dirs.raw, fixed);
  copyPack(pack, dirs.normalized, fixed, id => functions.get(id)!.map(l => l.text).join("\n") + "\n");
  // メモリは 7 GB 程度なので、同時に動かすのは 2 台まで
  const [source, raw] = await both(load(dirs.source, builtin, grammar), load(dirs.raw, ["vanilla"]));
  // 作品が有効にしていた組み込みパックを付けない場合とも比べる
  const [vanilla, normalized] = await both(load(dirs.source, ["vanilla"], grammar), load(dirs.normalized, ["vanilla"]));

  const lines = [...functions.values()].flat();
  const legacy = (l: Line): boolean => l.changed.length > 0 || !!l.failed && !["マクロ", "文法"].includes(l.failed) || l.leftover;
  /** 呼び出し先まで含めて条件を満たす関数。記録には依存も写すので、1 つでも外れれば検証できない */
  const closed = (ok: (id: string) => boolean): string[] => {
    const bad = new Set([...functions.keys()].filter(id => !ok(id)));
    for (let size = -1; size !== bad.size;) {
      size = bad.size;
      for (const [id, body] of functions) {
        const targets = body.flatMap(l => l.calls).flatMap(function expand(c): string[] { return c.startsWith("#") ? (tags.get(c) ?? []).flatMap(expand) : [c]; });
        if (targets.some(t => bad.has(t))) bad.add(id);
      }
    }
    return [...functions.keys()].filter(id => !bad.has(id));
  };
  const table = {
    source: (id: string) => !source.failed.has(id),
    sourceVanillaPacks: (id: string) => !vanilla.failed.has(id),
    rawLoads: (id: string) => !raw.failed.has(id),
    raw: (id: string) => !raw.failed.has(id) && !functions.get(id)!.some(legacy),
    normalizedLoads: (id: string) => !normalized.failed.has(id),
    normalized: (id: string) => !normalized.failed.has(id) && !functions.get(id)!.some(l => l.failed || l.leftover),
  };
  const withoutPlayer = (id: string): boolean => !functions.get(id)!.some(l => l.player);
  const rows = Object.fromEntries(Object.entries(table).map(([name, ok]) => {
    const all = closed(ok);
    return [name, { own: [...functions.keys()].filter(ok).length, withCallees: all.length, linesWithCallees: all.reduce((n, id) => n + functions.get(id)!.length, 0), withoutPlayers: closed(id => ok(id) && withoutPlayer(id)).length }];
  }));
  console.log(JSON.stringify({
    version: grammar.version, fixed: fixedJavaVersion, builtinPacks: builtin, functions: functions.size, lines: lines.length, rows,
    legacyLines: lines.filter(legacy).length,
    legacyFunctions: [...functions.values()].filter(body => body.some(legacy)).length,
    changedValues: count(lines.flatMap(l => l.changed)),
    normalizationFailures: count(lines.flatMap(l => l.failed ?? [])),
    leftoverLines: lines.filter(l => l.leftover).length,
    textEventLines: lines.filter(l => l.textEvent).length,
    loadErrors: Object.fromEntries(Object.entries({ source, vanilla, raw, normalized }).map(([name, r]) => [name, { functions: r.failed.size, other: r.other.length, seconds: r.seconds }])),
  }, null, 2));
  if (options.details) writeFileSync(options.details, JSON.stringify({
    failed: Object.fromEntries(Object.entries({ source, vanilla, raw, normalized }).map(([name, r]) => [name, { functions: [...r.failed], other: r.other }])),
    problems: [...functions].flatMap(([id, body]) => body.filter(l => legacy(l) || l.failed).map(l => ({ id, ...l }))),
  }, null, 2));
} finally { rmSync(work, { recursive: true, force: true }); }
