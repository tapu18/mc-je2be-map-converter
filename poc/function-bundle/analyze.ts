// Runs of consecutive delegated lines in a converted world (#1631). Prints counts only, never names or commands of the work.
// node poc/function-bundle/analyze.ts <converted world> [<report.json of `profile:tick --modes unchanged`>]
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { RuntimeState, terminalRoute } from "../../packages/core/src/runtime/command.ts";
import { loadDatapacks, type Datapacks } from "../../packages/core/src/runtime/datapacks.ts";
import { isRuntimeSetblock } from "../../packages/core/src/runtime/world.ts";
import { deserializeCommandIR } from "../../packages/core/src/command/ir-codec.ts";
import { lostFacingFilter } from "../../packages/core/src/host.ts";
import type { CommandIR } from "../../packages/core/src/command/parser.ts";

const [world, report] = process.argv.slice(2);
if (!world) throw Error("usage: analyze.ts <converted world> [<unchanged report.json>]");
const packs = join(world, "behavior_packs");
const scripts = readdirSync(packs).map(name => join(packs, name, "scripts")).find(dir => { try { return readdirSync(dir).includes("datapacks.js"); } catch { return false; } });
if (!scripts) throw Error("no converted pack");
const load = async (name: string) => await import(`data:text/javascript;base64,${readFileSync(join(scripts, name)).toString("base64")}`) as Record<string, unknown>;
const state = new RuntimeState();
loadDatapacks(state, (await load("datapacks.js")).datapacks as Datapacks);
const data = await load("data.js");
const native = new Map(data.nativeCommands as [string, string][]);

const contextOnly = new Set(["align", "anchored", "as", "at", "facing", "in", "on", "positioned", "rotated", "summon"]);
const blockWrites = new Set(["fill", "clone", "setblock"]);
/** What bounds a run. `free`: nothing around the command. `selected`: `tag … add|remove`, which the runtime does without Bedrock's command (#1506). `tracked`: the runtime follows what it wrote or moved. */
type Kind = "free" | "selected" | "tracked" | "context" | "none";
function hasScores(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if ((value as { kind?: unknown }).kind === "selector") {
    const { selector } = value as { selector?: { arguments?: { name?: string }[] } };
    if (selector?.arguments?.some(({ name }) => name === "scores")) return true;
  }
  return Object.values(value).some(hasScores);
}
/** The runtime picks the blocks by a facing that Bedrock does not keep (#1341), or remembers the facing that the line writes. */
const remembered = new Set((data.rememberedBlocks as { types?: [string, string][] } | undefined)?.types?.map(([id]) => id));
let selected = 0, placed = 0;
function facing(command: NonNullable<CommandIR["command"]>): boolean {
  if (lostFacingFilter(command) !== undefined) { selected++; return true; }
  const block = command.nodes.find(node => node.kind === "argument" && node.name === "block")?.value;
  if (block?.kind === "block" && remembered.has(block.id)) { placed++; return true; }
  return false;
}
function classify(line: CommandIR): [kind: Kind, command: string] {
  const { command, context } = line, name = command?.name ?? "";
  if (!command || line.source.startsWith("$") || hasScores(line)) return ["none", name];
  if (command.name === "return" || command.name === "function" || terminalRoute(line).kind !== "world") return ["none", name];
  // The runtime writes a plain `setblock` through the block API. A bundle would need its Bedrock command.
  if (!native.has(line.source) && !isRuntimeSetblock(command)) return ["none", name];
  // These count or select in the runtime, or have work after them that depends on each result.
  if (["kill", "clear", "effect", "summon", "gamerule", "place"].includes(name)) return ["none", name];
  if (blockWrites.has(name) && facing(command)) return ["none", name];
  if (context.some(step => !contextOnly.has((step as { kind: string }).kind))) return ["none", name];
  if (context.length) return ["context", name];
  if (name === "tag") return ["selected", name];
  return [blockWrites.has(name) || name === "tp" || name === "teleport" ? "tracked" : "free", name];
}

const levels: Record<string, ReadonlySet<Kind>> = {
  "strict: no tracking": new Set(["free", "selected"]),
  "one tracking for the run": new Set(["free", "selected", "tracked"]),
  "also execute without conditions": new Set(["free", "selected", "tracked", "context"]),
  "one tracking, Bedrock commands of today only": new Set(["free", "tracked"]),
};
/** Lengths of the runs in each function, by level. */
const runs = new Map<string, Record<string, number[]>>(), size = new Map<string, number>(), commands: Record<string, Record<string, number>> = {};
let total = 0;
const stepKinds = new Set<string>();
for (const [id, lines] of state.functions) {
  size.set(id, lines.length); total += lines.length;
  const kinds = lines.map(line => { for (const step of line.context) stepKinds.add((step as { kind: string }).kind); return classify(line); });
  const found: Record<string, number[]> = {};
  for (const [level, accepted] of Object.entries(levels)) {
    const lengths: number[] = [];
    let length = 0;
    for (const [kind, name] of [...kinds, ["none", ""] as const]) {
      if (accepted.has(kind)) { length++; const count = commands[level] ??= {}; count[name] = (count[name] ?? 0) + 1; }
      else { if (length) lengths.push(length); length = 0; }
    }
    found[level] = lengths;
  }
  runs.set(id, found);
}

/** Functions that the tick tag, or a command block, can reach. A button's block counts too, so this is an upper bound. */
const chains = Object.values(data.chains as Record<string, { blocks: { command: string }[] }>).flatMap(({ blocks }) => blocks)
  .flatMap(({ command }) => { const decoded = deserializeCommandIR(command); return decoded.ok ? [decoded.document.ir] : []; });
const reached = new Set<string>(), queue = [...state.functionTags.get("minecraft:tick") ?? []];
const visit = (command: CommandIR["command"]): void => {
  if (command?.run) visit(command.run.command);
  const target = command && ["function", "schedule"].includes(command.name) ? command.nodes.find(node => node.value?.kind === "resource")?.value : undefined;
  if (target?.kind === "resource") queue.push(...target.tag ? state.functionTags.get(target.id) ?? [] : [target.id]);
};
for (const line of chains) visit(line.command);
while (queue.length) {
  const id = queue.pop()!;
  if (reached.has(id)) continue;
  reached.add(id);
  for (const line of state.functions.get(id) ?? []) visit(line.command);
}

const buckets = [[1, 1], [2, 4], [5, 9], [10, 49], [50, 199], [200, Infinity]] as const;
function table(weight: (id: string) => number) {
  return Object.fromEntries(Object.keys(levels).map(level => {
    const lengths = [...runs].flatMap(([id, found]) => found[level]!.map(length => [length, weight(id)] as const)).filter(([, w]) => w > 0);
    const sum = (list: typeof lengths, value: (length: number) => number) => +list.reduce((n, [length, w]) => n + w * value(length), 0).toFixed(1);
    return [level, { lines: sum(lengths, n => n), linesInRunsOf2OrMore: sum(lengths.filter(([n]) => n > 1), n => n), savedCalls: sum(lengths, n => n - 1), longest: Math.max(0, ...lengths.map(([n]) => n)),
      runs: Object.fromEntries(buckets.map(([from, to]) => { const inside = lengths.filter(([n]) => n >= from && n <= to); return [`${from}-${to}`, [sum(inside, () => 1), sum(inside, n => n)]]; })) }];
  }));
}
const out: Record<string, unknown> = { functions: size.size, lines: total, delegateTable: native.size, steps: [...stepKinds].sort(), facing: { selected, placed }, commands, all: table(() => 1),
  /** The function with the most lines in runs. */
  largest: (() => {
    const level = "one tracking for the run", [id, found] = [...runs].sort(([, a], [, b]) => b[level]!.reduce((n, l) => n + l, 0) - a[level]!.reduce((n, l) => n + l, 0))[0]!;
    return { lines: size.get(id), runs: found[level] };
  })(),
  reached: { functions: reached.size, lines: [...reached].reduce((n, id) => n + (size.get(id) ?? 0), 0), ...table(id => reached.has(id) ? 1 : 0) } };
if (report) {
  type Run = { mode: string; player: boolean; observation: { profile?: { unchanged?: { ticks: number; functions: Record<string, number[]> } } } };
  const recorded = JSON.parse(readFileSync(report, "utf8")) as Run[] | { runs: Run[] };
  out.perTick = (Array.isArray(recorded) ? recorded : recorded.runs).filter(run => run.observation.profile?.unchanged).map(({ player, observation }) => {
    const { ticks, functions } = observation.profile!.unchanged!, ran = new Map<string, number>();
    for (const [key, [count]] of Object.entries(functions)) if (key.startsWith("strict ")) { const id = key.split(" ")[1]!; ran.set(id, (ran.get(id) ?? 0) + count!); }
    const missing = [...ran.keys()].filter(id => !size.has(id)).length;
    // Calls per tick, if every call ran all lines of the function.
    return { player, missing, functions: ran.size, lines: [...ran.values()].reduce((n, count) => n + count, 0) / ticks, ...table(id => (ran.get(id) ?? 0) / ticks / (size.get(id) || 1)) };
  });
}
console.log(JSON.stringify(out, null, 1));
