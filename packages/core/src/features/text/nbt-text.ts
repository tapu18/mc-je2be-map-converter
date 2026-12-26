// The `nbt` components of tellraw and title (#840): the runtime reads the values, and BE shows them as rawtext.
import { ARGUMENT_PARSERS, readSelector, type ArgumentValue, type NbtPathNode } from "../../command/arguments.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import { CommandSyntaxError, StringReader } from "../../command/reader.ts";
import { rewriteSelectorString } from "../../command/rewrite-ir.ts";
import { rewriteRuntimeNative } from "../../command/runtime-native.ts";
import { authoredTextPath, readTextPath } from "../../command/text-nbt-paths.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, selectRuntimeEntities, type ExecutionContext } from "../../runtime/context.ts";
import { getNbtPath } from "../../runtime/nbt-path.ts";
import { blockPosition } from "../../runtime/world.ts";
import { blockPathRejection } from "../block_nbt/capability.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import { invalidCapability } from "../capability.ts";
import { noAiRejection } from "../entity_nbt/fields.ts";
import { canStopType } from "../entity/no-ai.ts";
import { endsAtLegacyCount, readLegacyCount } from "../item/legacy-count.ts";
import { equipmentTargetRejection, matchVirtualEntityPath, unsupportedEntityPath } from "../entity_nbt/virtual.ts";
import { componentChildren, normalizeComponent, unwrapElement, withChildren } from "./component.ts";
import { profileText } from "./components.ts";
import { interpretNbt } from "./nbt-decode.ts";
import { compactText, prettyRuns } from "./nbt-format.ts";
import { toRawText } from "./rawtext.ts";
import { mapComponent, resolveComponent, runtimeTextSource, UnresolvableText } from "./resolve.ts";

type TextValue = Extract<ArgumentValue, {kind: "text"}>;
/** Java resolves components nested in interpreted values up to this depth. */
const MAX_DEPTH = 100;

/** The text of a tellraw or title with an nbt component. */
function nbtTextNode(ir: CommandIR): (ParsedNode & {value: TextValue}) | undefined {
  const command = ir.command;
  if (command?.name !== "tellraw" && command?.name !== "title") return;
  const node = command.nodes.find((n): n is ParsedNode & {value: TextValue} => n.value?.kind === "text");
  return node && profileText(node.value.value).kinds.has("nbt") ? node : undefined;
}

type Source = {kind: "storage"; id: string} | {kind: "entity"; target: ArgumentValue} | {kind: "block"; position: ParsedNode; text: string};
type Reference = {source: Source; path: NbtPathNode[]; pathText: string};
const stringOf = (tag: NbtTag | undefined) => tag?.type === "string" ? tag.value : undefined;

function whole<T>(text: string, parse: (reader: StringReader) => T): T | undefined {
  const reader = new StringReader(text);
  try {
    const value = parse(reader);
    return reader.canRead() ? undefined : value;
  } catch (error) {
    if (error instanceof CommandSyntaxError) return;
    throw error;
  }
}

function reference(component: NbtCompound): Reference | string {
  const pathText = stringOf(component.value.get("nbt")) ?? "";
  const path = readTextPath(pathText);
  if (!path) return `invalid NBT path ${pathText}`;
  const [entity, block, storage] = ["entity", "block", "storage"].map(key => stringOf(component.value.get(key)));
  if (entity !== undefined) {
    const selector = entity.startsWith("@") ? whole(entity, readSelector) : undefined;
    if (entity.startsWith("@") && !selector) return `invalid selector ${entity}`;
    return {source: {kind: "entity", target: selector ? {kind: "selector", selector} : {kind: "name", value: entity}}, path, pathText};
  }
  if (block !== undefined) {
    const value = whole(block, reader => ARGUMENT_PARSERS["minecraft:block_pos"]!(reader, undefined, {textFormat: "snbt"}));
    if (!value) return `invalid block position ${block}`;
    return {source: {kind: "block", text: block, position: {kind: "argument", name: "pos", parser: "minecraft:block_pos", start: 0, end: block.length, value}}, path, pathText};
  }
  if (storage !== undefined) return {source: {kind: "storage", id: storage.includes(":") ? storage : `minecraft:${storage}`}, path, pathText};
  return "nbt component without a source";
}

function referenceRejection({source, path, pathText}: Reference): string | undefined {
  if (source.kind === "entity") {
    if (!entityTarget(source.target)) return "the entity selector is not supported";
    // What runs the command is not followed here, so only `type=` tells a mob Bedrock can stop (#1179, #1295).
    const {target} = source, first = path[0];
    if (first?.kind === "key" && first.key === "NoAI" && !(target.kind === "selector" && target.selector.arguments.some(({key, negated, value}) =>
      key === "type" && !negated && value.kind === "resource" && !value.tag && canStopType(value.id)))) return noAiRejection;
    return unsupportedEntityPath(path, authoredTextPath(pathText)) ?? equipmentTargetRejection(path, source.target);
  }
  return source.kind === "block" ? blockPathRejection(path) : undefined;
}

/** Thrown through the component walk; `resolveNbtText` turns it into the command's failure. */
class Unreadable extends Error {}

function readReference(state: RuntimeState, context: ExecutionContext, component: NbtCompound, format: TextValue["format"]): NbtTag[] {
  const found = reference(component);
  if (typeof found === "string") throw new Unreadable(found);
  const reason = referenceRejection(found);
  if (reason) throw new Unreadable(reason);
  const {source, path} = found;
  if (source.kind === "storage") return getNbtPath(state.storage.get(source.id), path);
  if (source.kind === "block") {
    if (!state.host?.readBlockNbt) throw new Unreadable("no block entity data exposed by the host");
    // Java shows nothing for a position without block entity data.
    const root = state.host.readBlockNbt(context.dimension, blockPosition(source.position, source.text, context, state.host));
    if (root && "success" in root) throw new Unreadable(root.error);
    const values = root ? getNbtPath(root, path) : [];
    return endsAtLegacyCount(path) ? values.map(readLegacyCount) : values;
  }
  const entities = selectRuntimeEntities(state, context, entityTarget(source.target)!);
  if (!Array.isArray(entities)) throw new Unreadable(entities.error);
  return entities.flatMap(entity => {
    const matches = matchVirtualEntityPath(state.host, entity, path, format);
    if (!matches.ok) throw new Unreadable(matches.error);
    return matches.values;
  });
}

/** Replace the nbt components of a text by what they show. Scores and selectors stay for BE's rawtext. */
function resolveText({value, format, nbtText}: TextValue, read: (component: NbtCompound) => NbtTag[]): NbtTag {
  const resolve = (text: NbtTag, depth: number): NbtTag => mapComponent(text, (component, part) => {
    if (!component.value.has("nbt") || ["text", "translate", "score", "selector", "keybind"].some(key => component.value.has(key))) return;
    if (depth > MAX_DEPTH) return nbt.string("");
    const flag = (key: string) => { const tag = component.value.get(key); return typeof tag?.value === "number" && tag.value !== 0; };
    const shown = read(component).map(unwrapElement).flatMap((tag): NbtTag[] => {
      if (flag("interpret")) {
        const interpreted = interpretNbt(tag, format === "json");
        return interpreted ? [resolve(interpreted, depth + 1)] : [];
      }
      if (nbtText === "compact") return [nbt.string(compactText(tag, format === "json"))];
      return [nbt.compound({text: nbt.string(""), extra: nbt.list("compound", prettyRuns(tag, flag("plain")).map(({text, color}) =>
        nbt.compound({text: nbt.string(text), ...(color && {color: nbt.string(color)})})))})];
    });
    const [first, ...rest] = shown;
    if (!first) return nbt.string("");
    if (!rest.length) return first;
    const separator = component.value.get("separator");
    const between = separator ? part(separator) : nbt.string(", ");
    // Java appends the other values to the first one, so they inherit its style.
    return withChildren(first, [...componentChildren(first), ...rest.flatMap(next => [between, next])]);
  });
  return resolve(normalizeComponent(value), 0);
}

const replaceText = (ir: CommandIR, node: ParsedNode, value: TextValue): CommandIR => ({
  ...ir, command: {...ir.command!, nodes: ir.command!.nodes.map(other => other === node ? {...node, value} : other)},
});

/** The chat line of a clickable tellraw, or why BE cannot show it. */
export function clickChat(value: NbtTag, hints: readonly string[]): {chat: string} | {reason: string} {
  const {rawtext, issues} = toRawText(value, {selector: rewriteSelectorString});
  const problems = issues.filter(issue => issue.severity === "unsupported").map(issue => issue.message);
  if (problems.length) return {reason: problems.join("; ")};
  return {chat: "tellraw @s " + JSON.stringify({rawtext: [...rawtext.rawtext, ...hints.map(hint => ({text: "\n" + hint}))]})};
}

function referenceProblem(value: NbtTag): string | undefined {
  let problem: string | undefined;
  mapComponent(normalizeComponent(value), component => {
    if (!component.value.has("nbt")) return;
    const found = reference(component);
    problem ??= typeof found === "string" ? found : referenceRejection(found);
    return nbt.string("");
  });
  return problem;
}

/** The entity paths that the text of a line shows, with the argument that holds it. */
export function textEntityReads(ir: CommandIR): {node: ParsedNode; target: ArgumentValue; path: NbtPathNode[]}[] {
  return (ir.command?.nodes ?? []).flatMap(node => {
    const reads: {node: ParsedNode; target: ArgumentValue; path: NbtPathNode[]}[] = [];
    if (node.value?.kind === "text") mapComponent(normalizeComponent(node.value.value), component => {
      const found = component.value.has("nbt") ? reference(component) : undefined;
      if (typeof found === "object" && found.source.kind === "entity") reads.push({node, target: found.source.target, path: found.path});
      return found === undefined ? undefined : nbt.string("");
    });
    return reads;
  });
}

/** Why the runtime cannot show a text with nbt components, judged from the line alone. */
function rejection(ir: CommandIR, node: ParsedNode & {value: TextValue}): string | undefined {
  const problem = referenceProblem(node.value.value);
  if (problem) return `nbt text component: ${problem}`;
  // The rest of the line must be one that BE can show.
  const text = resolveText(node.value, () => []);
  if (node.value.clicks) {
    const chat = clickChat(text, []);
    return "reason" in chat ? chat.reason : undefined;
  }
  const native = rewriteRuntimeNative(replaceText(ir, node, {...node.value, value: text}).command!, ir.source);
  if (native.status === "invalid") return native.message;
  if (native.status === "unsupported") return native.issues.filter(issue => issue.severity === "unsupported").map(issue => issue.message).join("; ");
}

/** Whether the text's clicks were left to the click diagnostics: a macro line, or one whose chat BE cannot show. */
const withoutClicks = (ir: CommandIR, value: TextValue) => ir.command!.name === "tellraw" && !value.clicks && profileText(value.value).styles.has("click");

export const nbtTextRuntime = {
  /** A line this family is responsible for, whether or not it can run it. */
  owns(ir: CommandIR): boolean {
    const node = nbtTextNode(ir);
    return node !== undefined && !withoutClicks(ir, node.value);
  },
  assess(input: CapabilityInput): CapabilityResult {
    if (input.status === "invalid") return invalidCapability(input);
    const node = nbtTextNode(input.ir);
    if (!node || withoutClicks(input.ir, node.value)) return {status: "unsupported", reason: "not a text with nbt components", warnings: [], requiredContext: []};
    const requiredContext = [...profileText(node.value.value).nbtSources].map(source => source === "storage" ? "storage" : source === "entity" ? "entityNbt" : "blockNbt");
    const reason = rejection(input.ir, node);
    return reason ? {status: "unsupported", reason, warnings: [], requiredContext} : {status: "runtime", reason: "nbt text component", warnings: [], requiredContext};
  },
};

/** The line with its nbt components replaced by their current values. A line without any is returned as it is. */
export function resolveNbtText(state: RuntimeState, ir: CommandIR, context: ExecutionContext): CommandIR | {error: string} {
  const node = nbtTextNode(ir);
  if (!node) return ir;
  try {
    const value = resolveText(node.value, component => readReference(state, context, component, node.value.format));
    const {clicks} = node.value;
    if (!clicks) return replaceText(ir, node, {...node.value, value});
    const chat = clickChat(value, clicks.hints ?? []);
    return "reason" in chat ? {error: chat.reason} : replaceText(ir, node, {...node.value, value, clicks: {...clicks, ...chat}});
  } catch (error) {
    if (error instanceof Unreadable) return {error: error.message};
    throw error;
  }
}

/** Why the runtime cannot resolve a text that a command stores, judged from the line alone. */
export const commandTextRejection = (value: TextValue): string | undefined => referenceProblem(value.value);

/** A text with its nbt components, scores and selectors replaced by what they show now, as Java stores it. */
export function commandText(state: RuntimeState, value: TextValue, context: ExecutionContext): {text: NbtTag} | {error: string} {
  try {
    const text = resolveText(value, component => readReference(state, context, component, value.format));
    return {text: normalizeComponent(resolveComponent(text, {...runtimeTextSource(state, context), summoning: false}))};
  } catch (error) {
    if (error instanceof Unreadable) return {error: `unsupported nbt text component: ${error.message}`};
    if (error instanceof UnresolvableText) return {error: error.message};
    throw error;
  }
}
