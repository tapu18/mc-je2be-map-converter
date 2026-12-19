import type { EntitySelector, SelectorValue } from "../command/arguments.ts";
import { deserializeCommandIR } from "../command/ir-codec.ts";
import type { CommandIR, ExecuteStep, ParsedNode } from "../command/parser.ts";
import { clickText } from "../features/text/click.ts";
import type { RuntimeState } from "./command.ts";

/*
 * Static judgement of `execute on target` and `on attacker` (#1064). The runtime resolves them for interactions, from
 * the recorded clicks. Stable Script API has neither relation for mobs, so a line whose executor is not known to be
 * an interaction stays in the conversion report.
 */

/** What can execute a line, as a set of bits. */
export type ExecutorKinds = number;
export const executorKinds = {
  /** The server or a command block: no executor, so every relation is empty. */
  none: 1,
  interaction: 2,
  player: 4,
  /** An entity whose type is fixed and is neither of the above. */
  other: 8,
  /** An entity whose type the line does not say. */
  unknown: 16,
} as const;
const {none, interaction, player, other, unknown} = executorKinds;

export type ClickRelation = "target" | "attacker";
export const clickRelationError = (relation: ClickRelation): string => `unsupported execute on ${relation} (stable Script API)`;

/** `resolved`: the runtime answers as Java does. `unresolved`: it depends on the entity. `unsupported`: no executor can be resolved. */
export function judgeClickRelation(relation: ClickRelation, kinds: ExecutorKinds): "resolved" | "unresolved" | "unsupported" {
  // Java players have no attack target, but they do have a last attacker.
  const supported = none | interaction | (relation === "target" ? player : 0);
  if (!(kinds & ~supported)) return "resolved";
  return kinds & (supported | unknown) ? "unresolved" : "unsupported";
}

const interactionType = (id: string) => id === "minecraft:interaction";
/** Only interactions store these keys. */
const hasClickRecord = (value: SelectorValue) => value.kind === "nbt" && value.value.type === "compound"
  && ["interaction", "attack"].some(key => (value.value.value as Map<string, unknown>).has(key));

function selectorKinds(selector: EntitySelector, executor: ExecutorKinds): ExecutorKinds {
  let kinds: ExecutorKinds = selector.variable === "s" ? executor & ~none
    : selector.variable === "e" || selector.variable === "n" ? unknown : player;
  for (const {key, negated, value} of selector.arguments) {
    if (key === "type" && value.kind === "resource" && !value.tag) {
      const type = interactionType(value.id) ? interaction : value.id === "minecraft:player" ? player : other;
      // `type=!x` only rules out one type, which the unknown part still cannot express.
      kinds = negated ? type === other ? kinds : kinds & ~type : kinds & (type | unknown) ? type : 0;
    } else if (key === "nbt" && !negated && hasClickRecord(value)) kinds = kinds & (interaction | unknown) ? interaction : 0;
  }
  return kinds;
}

function entityKinds(node: ParsedNode | undefined, executor: ExecutorKinds): ExecutorKinds {
  return node?.value?.kind === "selector" ? selectorKinds(node.value.selector, executor) : unknown;
}

const isSelf = (node: ParsedNode | undefined): node is ParsedNode => node?.value?.kind === "selector" && node.value.selector.variable === "s";

/** The executors after one step. Conditions on `@s` narrow them. `open` marks nodes a macro value can change. */
function afterStep(step: ExecuteStep, kinds: ExecutorKinds, open: (node: ParsedNode) => boolean): ExecutorKinds {
  const [first, second, third, fourth] = step.nodes;
  if (step.kind === "as") return !first || open(first) ? unknown : entityKinds(first, kinds);
  if (step.kind === "summon") return first?.value?.kind === "resource" && !open(first) ? interactionType(first.value.id) ? interaction : other : unknown;
  if (step.kind === "on") {
    if (first?.name === "target" || first?.name === "attacker") {
      // Clicks are made by players; a mob's relations can be any entity.
      return kinds & interaction ? player | (kinds & (other | unknown) ? unknown : 0) : kinds & (other | unknown | player) ? unknown : 0;
    }
    return kinds & ~none ? unknown : 0;
  }
  if (step.kind !== "if" && step.kind !== "unless" || step.nodes.some(open)) return kinds;
  if (first?.name === "entity" && isSelf(second)) {
    if (step.kind === "if") return entityKinds(second, kinds);
    const args = second.value?.kind === "selector" ? second.value.selector.arguments : [];
    const [type] = args;
    if (args.length !== 1 || type?.key !== "type" || type.value.kind !== "resource" || type.value.tag) return kinds;
    if (interactionType(type.value.id)) return type.negated ? (kinds & none) | (kinds & (interaction | unknown) ? interaction : 0) : kinds & ~interaction;
  }
  if (step.kind === "if" && first?.name === "data" && second?.name === "entity" && isSelf(third) && fourth?.value?.kind === "nbtPath") {
    const [key] = fourth.value.path;
    if (key?.kind === "key" && (key.key === "interaction" || key.key === "attack")) return kinds & (interaction | unknown) ? interaction : 0;
  }
  return kinds;
}

export type RelationSite = {relation: ClickRelation; verdict: "unresolved" | "unsupported"};
/** A function or tag a line calls, with what executes it. `id` is undefined when a macro value names it; `matches` tells which IDs it can be. */
type Call = {kinds: ExecutorKinds; id: string; tag: boolean} | {kinds: ExecutorKinds; matches: (id: string) => boolean};

/** The executors after some steps of a line without macro values. */
export const executorAfter = (steps: readonly ExecuteStep[], entry: ExecutorKinds): ExecutorKinds =>
  steps.reduce((kinds, step) => afterStep(step, kinds, () => false), entry);

/** Follow the executor through a line, including `return run`. `clicked` are the serialized commands a player can click. */
export function followExecutor(ir: CommandIR, entry: ExecutorKinds): {sites: RelationSite[]; calls: Call[]; clicked: string[]} {
  const sites: RelationSite[] = [], calls: Call[] = [], clicked: string[] = [];
  const holes = ir.macro?.arguments ?? [];
  const holeAt = (node: ParsedNode) => holes.find(hole => hole.parts.some(part => typeof part !== "string") && hole.start < node.end && hole.end > node.start);
  const open = (node: ParsedNode) => holeAt(node) !== undefined;
  const call = (node: ParsedNode | undefined, kinds: ExecutorKinds) => {
    if (!node) return;
    const hole = holeAt(node);
    if (hole) {
      const pattern = new RegExp("^" + hole.parts.map(part => typeof part === "string" ? part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : ".*").join("") + "$", "s");
      calls.push({kinds, matches: id => pattern.test(id) || pattern.test(id.replace("minecraft:", ""))});
    } else if (node.value?.kind === "resource") calls.push({kinds, id: node.value.id, tag: node.value.tag});
  };
  let kinds = entry;
  for (let line: CommandIR | undefined = ir; line; line = line.command?.run) {
    for (const step of line.context) {
      const relation = step.kind === "on" ? step.nodes[0]?.name : undefined;
      if (relation === "target" || relation === "attacker") {
        const verdict = judgeClickRelation(relation, kinds);
        if (verdict !== "resolved") sites.push({relation, verdict});
      }
      if ((step.kind === "if" || step.kind === "unless") && step.nodes[0]?.name === "function") call(step.nodes[1], kinds);
      kinds = afterStep(step, kinds, open);
    }
    const {command} = line;
    if (command?.name === "function") call(command.nodes[0], kinds);
    // A scheduled function has no executor.
    else if (command?.name === "schedule" && command.nodes[0]?.name === "function") call(command.nodes[1], none);
    clicked.push(...clickText(line)?.choices.map(choice => choice.command) ?? []);
    for (const {value} of command?.nodes ?? []) if (value?.kind === "block" && value.sign?.clicks) {
      clicked.push(...[...value.sign.clicks.front, ...value.sign.clicks.back].map(choice => choice.command));
    }
  }
  return {sites, calls, clicked};
}

/** Necessary words of the lines that `followExecutor` finds a call or a click in. The others are not decoded (#936). */
const mayCall = (serialized: string): boolean => serialized.includes('"function"') || serialized.includes('"clicks"');

export type ExecutorEntry = {ir: CommandIR; kinds: ExecutorKinds};

/**
 * What can execute each function: the union over every call the pack and the given world commands make. A function that
 * nothing calls may still be run in a way the converter does not see, so its executor is unknown. Without `roots`
 * (the world's commands could not be read) that holds for every function.
 */
export function functionExecutors(state: RuntimeState, roots: readonly ExecutorEntry[] | undefined): Map<string, ExecutorKinds> {
  const result = new Map<string, ExecutorKinds>();
  const queue: string[] = [];
  const called = new Set<string>();
  const callers = new Map<string, CommandIR[]>();
  /** The lines of a function that may call another. Kept, because a function is followed again for each new executor. */
  const callLines = (id: string): CommandIR[] => {
    let lines = callers.get(id);
    if (!lines) callers.set(id, lines = [...state.functions.search(mayCall, [id])].map(([, line]) => line));
    return lines;
  };
  const enter = (id: string, kinds: ExecutorKinds) => {
    if (!state.functions.has(id)) return;
    const before = result.get(id);
    // Kinds of 0 mean the call never happens.
    if (!kinds || before !== undefined && (before | kinds) === before) return;
    result.set(id, (before ?? 0) | kinds);
    queue.push(id);
  };
  const targets = (call: Call): string[] => {
    if ("id" in call) return call.tag ? state.functionTags.get(call.id) ?? [] : [call.id];
    return [...[...state.functions.keys()].filter(call.matches), ...[...state.functionTags].flatMap(([id, ids]) => call.matches(`#${id}`) ? ids : [])];
  };
  const visit = (ir: CommandIR, kinds: ExecutorKinds) => {
    const {calls, clicked} = followExecutor(ir, kinds);
    for (const call of calls) for (const id of targets(call)) { called.add(id); enter(id, call.kinds); }
    // The player who clicks runs the command.
    for (const command of clicked) {
      const decoded = deserializeCommandIR(command);
      if (decoded.ok) visit(decoded.document.ir, player);
    }
  };
  const drain = () => {
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      for (const line of callLines(id)) visit(line, result.get(id)!);
    }
  };
  for (const tag of ["minecraft:load", "minecraft:tick"]) for (const id of state.functionTags.get(tag) ?? []) enter(id, none);
  for (const {reward} of state.advancements.definitions.values()) if (reward) enter(reward, player);
  for (const {ir, kinds} of roots ?? []) visit(ir, kinds);
  if (!roots) for (const id of state.functions.keys()) enter(id, unknown);
  drain();
  const ids = [...state.functions.keys()];
  // Find the callers among the functions nothing reached before treating the rest as entry points.
  for (const id of ids) if (!result.has(id)) for (const line of callLines(id)) visit(line, 0);
  for (const id of ids) if (!called.has(id)) enter(id, result.get(id) ?? unknown);
  drain();
  // Cycles that nothing outside them calls.
  for (const id of ids) if (!result.has(id)) { enter(id, unknown); drain(); }
  return result;
}
