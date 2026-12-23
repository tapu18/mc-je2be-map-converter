import type { EntitySelector, SelectorValue } from "../command/arguments.ts";
import { deserializeCommandIR } from "../command/ir-codec.ts";
import type { CommandIR, ExecuteStep, ParsedNode } from "../command/parser.ts";
import { canStopType } from "../features/entity/no-ai.ts";
import { clickText } from "../features/text/click.ts";
import type { RuntimeState } from "./command.ts";

/*
 * Static judgement of `execute on target` and `on attacker` (#1064), and of `NoAI`, which Bedrock has only for copper
 * golems and some other walking mobs (#1179, #1295). The runtime resolves them for interactions, from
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
  /** An entity whose type is fixed and is none of the named ones. */
  other: 8,
  /** An entity whose type the line does not say. */
  unknown: 16,
  copperGolem: 32,
  /** Another type whose `NoAI` Bedrock reproduces (features/entity/no-ai.ts). It stands for several types. */
  stoppable: 64,
} as const;
const {none, interaction, player, other, unknown, copperGolem, stoppable} = executorKinds;
/** Entities that are neither an interaction nor a player, as far as the line says. */
const mob = other | unknown | copperGolem | stoppable;
/** Entities whose `NoAI` Bedrock reproduces. */
const stops = copperGolem | stoppable;

export type ClickRelation = "target" | "attacker";
export const clickRelationError = (relation: ClickRelation): string => `unsupported execute on ${relation} (stable Script API)`;

/** `resolved`: the runtime answers as Java does. `unresolved`: it depends on the entity. `unsupported`: no executor can be resolved. */
export function judgeClickRelation(relation: ClickRelation, kinds: ExecutorKinds): "resolved" | "unresolved" | "unsupported" {
  // Java players have no attack target, but they do have a last attacker.
  const supported = none | interaction | (relation === "target" ? player : 0);
  if (!(kinds & ~supported)) return "resolved";
  return kinds & (supported | unknown) ? "unresolved" : "unsupported";
}

/**
 * The entity tags that only entities whose `NoAI` Bedrock reproduces can hold, with the kinds (`copperGolem`,
 * `stoppable`) that hold them, as far as the converter sees (stoppable-tags.ts).
 */
export type StoppableTags = ReadonlyMap<string, ExecutorKinds>;
const noTags: StoppableTags = new Map();

export const kindOfType = (id: string): ExecutorKinds => id === "minecraft:interaction" ? interaction : id === "minecraft:player" ? player
  : id === "minecraft:copper_golem" ? copperGolem : canStopType(id) ? stoppable : other;
/** Only interactions store these keys. */
const hasClickRecord = (value: SelectorValue) => value.kind === "nbt" && value.value.type === "compound"
  && ["interaction", "attack"].some(key => (value.value.value as Map<string, unknown>).has(key));

function selectorKinds(selector: EntitySelector, executor: ExecutorKinds, tags: StoppableTags): ExecutorKinds {
  let kinds: ExecutorKinds = selector.variable === "s" ? executor & ~none
    : selector.variable === "e" || selector.variable === "n" ? unknown : player;
  for (const {key, negated, value} of selector.arguments) {
    if (key === "type" && value.kind === "resource" && !value.tag) {
      const type = kindOfType(value.id);
      // `type=!x` only rules out one type, which the unknown part and the kinds of several types cannot express.
      kinds = negated ? type === other || type === stoppable ? kinds : kinds & ~type : kinds & (type | unknown) ? type : 0;
    } else if (key === "nbt" && !negated && hasClickRecord(value)) kinds = kinds & (interaction | unknown) ? interaction : 0;
    else if (key === "tag" && !negated && value.kind === "string" && kinds & unknown && tags.has(value.value)) kinds = tags.get(value.value)!;
  }
  return kinds;
}

function entityKinds(node: ParsedNode | undefined, executor: ExecutorKinds, tags: StoppableTags): ExecutorKinds {
  return node?.value?.kind === "selector" ? selectorKinds(node.value.selector, executor, tags) : unknown;
}

const isSelf = (node: ParsedNode | undefined): node is ParsedNode => node?.value?.kind === "selector" && node.value.selector.variable === "s";

/** The executors after one step. Conditions on `@s` narrow them. `open` marks nodes a macro value can change. */
function afterStep(step: ExecuteStep, kinds: ExecutorKinds, open: (node: ParsedNode) => boolean, tags: StoppableTags): ExecutorKinds {
  const [first, second, third, fourth] = step.nodes;
  if (step.kind === "as") return !first || open(first) ? unknown : entityKinds(first, kinds, tags);
  if (step.kind === "summon") return first?.value?.kind === "resource" && !open(first) ? kindOfType(first.value.id) : unknown;
  if (step.kind === "on") {
    if (first?.name === "target" || first?.name === "attacker") {
      // Clicks are made by players; a mob's relations can be any entity.
      return kinds & interaction ? player | (kinds & mob ? unknown : 0) : kinds & (mob | player) ? unknown : 0;
    }
    return kinds & ~none ? unknown : 0;
  }
  if (step.kind !== "if" && step.kind !== "unless" || step.nodes.some(open)) return kinds;
  if (first?.name === "entity" && isSelf(second)) {
    if (step.kind === "if") return entityKinds(second, kinds, tags);
    const args = second.value?.kind === "selector" ? second.value.selector.arguments : [];
    const [type] = args;
    if (args.length !== 1 || type?.key !== "type" || type.value.kind !== "resource" || type.value.tag) return kinds;
    const kind = kindOfType(type.value.id);
    if (kind === interaction || kind === copperGolem) return type.negated ? (kinds & none) | (kinds & (kind | unknown) ? kind : 0) : kinds & ~kind;
    // `stoppable` is several types, so ruling one out leaves it.
    if (kind === stoppable && type.negated) return (kinds & none) | (kinds & (kind | unknown) ? kind : 0);
  }
  if (step.kind === "if" && first?.name === "data" && second?.name === "entity" && isSelf(third) && fourth?.value?.kind === "nbtPath") {
    const [key] = fourth.value.path;
    if (key?.kind === "key" && (key.key === "interaction" || key.key === "attack")) return kinds & (interaction | unknown) ? interaction : 0;
  }
  return kinds;
}

const named = (value: {value: ReadonlyMap<string, unknown>}) => value.value.has("NoAI");
/** Whether the nodes from `index` on, which follow an entity, name its `NoAI`. */
function namesNoAi(nodes: readonly ParsedNode[], index: number): boolean {
  const value = nodes[index]?.value;
  if (value?.kind === "nbt") return value.value.type === "compound" && named(value.value);
  if (value?.kind !== "nbtPath") return false;
  const [first] = value.path;
  if (first?.kind === "key") return first.key === "NoAI";
  if (first?.kind !== "filter" || first.filter.type !== "compound") return false;
  // `data modify entity @s {} merge value {NoAI:1b}` writes to the root.
  return named(first.filter) || nodes.slice(index + 1).some(({value}) => value?.kind === "nbt" && value.value.type === "compound" && named(value.value));
}
/** The kinds of each entity whose `NoAI` a step or command names. */
function noAiTargets(nodes: readonly ParsedNode[], kinds: ExecutorKinds, open: (node: ParsedNode) => boolean, tags: StoppableTags): ExecutorKinds[] {
  return nodes.flatMap((node, index): ExecutorKinds[] => {
    // Only the literal `entity`: the entity type argument of `summon` is also named `entity`.
    const before = nodes[index - 1];
    if (node.kind !== "argument" || before?.kind !== "literal" || before.name !== "entity" || !namesNoAi(nodes, index + 1)) return [];
    return [open(node) ? unknown : entityKinds(node, kinds, tags)];
  });
}
/** The verdict on an entity whose `NoAI` is named, or none when Bedrock reproduces it for every kind it can be. */
const noAiVerdict = (target: ExecutorKinds): Verdict[] => !(target & ~(stops | none)) ? [] : [target & (stops | unknown) ? "unresolved" : "unsupported"];

/** `unresolved`: it depends on the entity that runs the line. `unsupported`: no entity can run it. */
type Verdict = "unresolved" | "unsupported";
export type RelationSite = {relation: ClickRelation; verdict: Verdict};
/** A function or tag a line calls, with what executes it. `id` is undefined when a macro value names it; `matches` tells which IDs it can be. */
type Call = {kinds: ExecutorKinds; id: string; tag: boolean} | {kinds: ExecutorKinds; matches: (id: string) => boolean};

/** The executors after some steps of a line without macro values. */
export const executorAfter = (steps: readonly ExecuteStep[], entry: ExecutorKinds): ExecutorKinds =>
  steps.reduce((kinds, step) => afterStep(step, kinds, () => false, noTags), entry);

/**
 * Follow the executor through a line, including `return run`. `noAi` are the entities whose `NoAI` the line names and
 * Bedrock may lack, and `clicked` the serialized commands a player can click.
 */
export function followExecutor(ir: CommandIR, entry: ExecutorKinds, tags: StoppableTags = noTags): {sites: RelationSite[]; noAi: Verdict[]; noAiTargets: ExecutorKinds; calls: Call[]; clicked: string[]} {
  const noAi: Verdict[] = [];
  let targets: ExecutorKinds = 0;
  const name = (found: ExecutorKinds[]) => found.forEach(target => { targets |= target; noAi.push(...noAiVerdict(target)); });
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
      name(noAiTargets(step.nodes, kinds, open, tags));
      kinds = afterStep(step, kinds, open, tags);
    }
    const {command} = line;
    if (command) name(noAiTargets(command.nodes, kinds, open, tags));
    if (command?.name === "function") call(command.nodes[0], kinds);
    // A scheduled function has no executor.
    else if (command?.name === "schedule" && command.nodes[0]?.name === "function") call(command.nodes[1], none);
    clicked.push(...clickText(line)?.choices.map(choice => choice.command) ?? []);
    for (const {value} of command?.nodes ?? []) if (value?.kind === "block" && value.sign?.clicks) {
      clicked.push(...[...value.sign.clicks.front, ...value.sign.clicks.back].map(choice => choice.command));
    }
  }
  return {sites, noAi, noAiTargets: targets, calls, clicked};
}

/** Necessary words of the lines that `followExecutor` finds a call or a click in. The others are not decoded (#936). */
const mayCall = (serialized: string): boolean => serialized.includes('"function"') || serialized.includes('"clicks"');

export type ExecutorEntry = {ir: CommandIR; kinds: ExecutorKinds};

/**
 * What can execute each function: the union over every call the pack and the given world commands make. A function that
 * nothing calls may still be run in a way the converter does not see, so its executor is unknown. Without `roots`
 * (the world's commands could not be read) that holds for every function.
 */
export function functionExecutors(state: RuntimeState, roots: readonly ExecutorEntry[] | undefined, tags: StoppableTags = noTags): Map<string, ExecutorKinds> {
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
    const {calls, clicked} = followExecutor(ir, kinds, tags);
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
