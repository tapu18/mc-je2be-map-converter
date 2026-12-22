import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, selectRuntimeEntities, type ExecutionContext } from "../../runtime/context.ts";
import type { ExecutionResult } from "../../runtime/index.ts";
import { equalNbt } from "../../runtime/nbt-mutation.ts";
import { invalidCapability, type CapabilityInput, type CapabilityResult } from "../capability.ts";
import { commandText, commandTextRejection } from "../text/nbt-text.ts";
import { bossbarColors, bossbarStyles, type Bossbar } from "./state.ts";

/** The warning for a bar, given where it is added. */
export const bossbarDisplayLoss = "bossbar: BE にカスタムボスバーがないため、アクションバーの文字で近似する";

type ArgumentNode<K> = ParsedNode & {value: Extract<NonNullable<ParsedNode["value"]>, {kind: K}>};
const withKind = <K extends NonNullable<ParsedNode["value"]>["kind"]>(node: ParsedNode | undefined, kind: K): ArgumentNode<K> | undefined =>
  node?.value?.kind === kind ? node as ArgumentNode<K> : undefined;

/** Why the runtime cannot run a `bossbar` line, judged from the line alone. */
function rejection({command}: CommandIR): string | undefined {
  if (command?.name !== "bossbar") return "not a bossbar command";
  const text = command.nodes.map(node => withKind(node, "text")).find(node => node);
  const problem = text && commandTextRejection(text.value);
  if (problem) return `name: ${problem}`;
  const targets = command.nodes[2]?.name === "players" && command.nodes[3];
  return targets && !entityTarget(targets.value) ? "players: unsupported selector" : undefined;
}

const fail = (error: string): ExecutionResult => ({success: false, error});
const ok = (result: number): ExecutionResult => ({success: true, result});
const unchanged = fail("nothing changed");

/** Names of the online players `targets` selects, or of every online player. Selecting none is not an error. */
function playerNames(state: RuntimeState, context: ExecutionContext, targets?: ParsedNode): Set<string> | Extract<ExecutionResult, {success: false}> {
  const target = targets ? entityTarget(targets.value) : entityTarget({kind: "selector", selector: {variable: "a", arguments: []}});
  if (!state.host || !target) return {success: false, error: "unsupported entity selection"};
  const entities = selectRuntimeEntities(state, context, target);
  if (!Array.isArray(entities)) return entities;
  return new Set(entities.flatMap(({type, name}) => type === "minecraft:player" && name !== undefined ? [name] : []));
}

function change(state: RuntimeState, id: string, bar: Readonly<Bossbar>, nodes: ParsedNode[], context: ExecutionContext): ExecutionResult {
  const [,, field, argument] = nodes;
  const apply = (next: Partial<Bossbar>, result = 0): ExecutionResult => {
    state.bossbars.update(id, bar, next);
    return ok(result);
  };
  switch (field?.name) {
    case "value": case "max": {
      const number = withKind(argument, "number")?.value.value;
      if (number === undefined) break;
      return bar[field.name] === number ? unchanged : apply({[field.name]: number}, number);
    }
    case "visible": {
      const visible = withKind(argument, "bool")?.value.value;
      if (visible === undefined) break;
      return bar.visible === visible ? unchanged : apply({visible});
    }
    case "color": {
      const color = bossbarColors.find(name => name === argument?.name);
      if (!color) break;
      return bar.color === color ? unchanged : apply({color});
    }
    case "style": {
      const style = bossbarStyles.find(name => name === argument?.name);
      if (!style) break;
      return bar.style === style ? unchanged : apply({style});
    }
    case "name": {
      const text = withKind(argument, "text");
      if (!text) break;
      const name = commandText(state, text.value, context);
      if ("error" in name) return fail(name.error);
      return equalNbt(bar.name, name.text) ? unchanged : apply({name: name.text});
    }
    case "players": {
      const players = argument ? playerNames(state, context, argument) : new Set<string>();
      if (!(players instanceof Set)) return players;
      // A player who left is still on the bar, so removing only such players is a change with the result 0.
      if (players.size === bar.players.size && [...players].every(name => bar.players.has(name))) return unchanged;
      return apply({players}, players.size);
    }
  }
  return fail("unsupported bossbar form");
}

/**
 * `bossbar` (#949). BE has neither the command nor an API for custom boss bars: the runtime keeps their state, and the
 * host shows them approximately. Results measured on Java 26.3: docs/findings/05-コマンドの意味の違い/949-bossbar.md.
 */
export const bossbarRuntime = {
  assess(input: CapabilityInput): CapabilityResult {
    if (input.status === "invalid") return invalidCapability(input);
    const reason = rejection(input.ir);
    if (reason) return {status: "unsupported", reason, warnings: [], requiredContext: []};
    return {status: "runtime", reason: "bossbar", warnings: input.ir.command!.nodes[0]?.name === "add" ? [bossbarDisplayLoss] : [], requiredContext: []};
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext): ExecutionResult {
    const {nodes} = ir.command!, {bossbars} = state;
    const [operation, target, field] = nodes;
    if (operation?.name === "list") return ok(bossbars.bars.size);
    const id = withKind(target, "resource")?.value.id;
    if (id === undefined) return fail("unsupported bossbar form");
    if (operation?.name === "add") {
      if (bossbars.get(id)) return fail("bossbar exists");
      const text = withKind(nodes[2], "text");
      const name = text && commandText(state, text.value, context);
      if (!name || "error" in name) return fail(name?.error ?? "unsupported bossbar form");
      bossbars.add(id, name.text);
      return ok(bossbars.bars.size);
    }
    const bar = bossbars.get(id);
    if (!bar) return fail("unknown bossbar");
    if (operation?.name === "remove") {
      bossbars.remove(id);
      return ok(bossbars.bars.size);
    }
    if (operation?.name === "set") return change(state, id, bar, nodes, context);
    switch (field?.name) {
      case "value": case "max": return ok(bar[field.name]);
      case "visible": return ok(bar.visible ? 1 : 0);
      case "players": {
        if (!bar.players.size) return ok(0);
        const online = playerNames(state, context);
        return online instanceof Set ? ok([...online].filter(name => bar.players.has(name)).length) : online;
      }
    }
    return fail("unsupported bossbar form");
  },
};
