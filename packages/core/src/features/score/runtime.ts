import { scoreDisplayText } from "./display.ts";
import type { CommandIR, ParsedNode } from "../../command/parser.ts";
import { eventCriterion, type Scoreboard, type ScoreOperation } from "../../runtime/scores.ts";
import type { ExecutionResult } from "../../runtime/index.ts";

const fail = (error: string): ExecutionResult => ({ success: false, error });
const ok = (result: number): ExecutionResult => ({ success: true, result });
const text = (nodes: ParsedNode[], name: string): string | undefined => {
  const v = nodes.find(n => n.kind === "argument" && n.name === name)?.value;
  return v && (v.kind === "name" || v.kind === "word" || v.kind === "string") ? v.value : undefined;
};
const number = (nodes: ParsedNode[], name: string): number | undefined => {
  const v = nodes.find(n => n.kind === "argument" && n.name === name)?.value;
  return v?.kind === "number" ? v.value : undefined;
};

/** Execute the single-holder scoreboard forms. Selector holders are expanded by the registration. Other forms fail explicitly. */
export function executeScoreCommand(scores: Scoreboard, command: NonNullable<CommandIR["command"]>): ExecutionResult {
  if (command.name !== "scoreboard") return fail("unsupported command");
  const nodes = command.nodes;
  const group = nodes[0]?.name, op = nodes[1]?.name;
  if (group === "objectives") {
    const objective = text(nodes, "objective");
    if (op === "setdisplay") {
      const slot = text(nodes, "slot");
      if (!slot || (objective !== undefined && !scores.objectives.has(objective))) return fail("unknown objective or display slot");
      if (scores.displaySlots.get(slot) === objective) return fail("display slot unchanged");
      if (objective === undefined) scores.displaySlots.delete(slot); else scores.displaySlots.set(slot, objective);
      return ok(0);
    }
    if (!objective) return fail("unsupported objective");
    if (op === "modify" && nodes.some(node => node.name === "displayname")) {
      const label = scoreDisplayText(nodes, "displayName");
      if (label === undefined || !scores.objectives.has(objective)) return fail("unsupported display name or unknown objective");
      scores.displayNames.set(objective, label);
      return ok(0);
    }
    const criterion = text(nodes, "criteria");
    if (op === "add" && (criterion === "dummy" || criterion === "trigger" || eventCriterion(criterion))) return scores.addObjective(objective, criterion, scoreDisplayText(nodes, "displayName")) ? ok(1) : fail("objective exists");
    if (op === "remove") return scores.removeObjective(objective) ? ok(1) : fail("unknown objective");
    return fail("unsupported objective operation");
  }
  if (group !== "players") return fail("unsupported scoreboard operation");
  const holder = text(nodes, "targets") ?? text(nodes, "target");
  const objective = text(nodes, "objective") ?? text(nodes, "targetObjective");
  if (!holder || holder === "*") return fail("unsupported score holder");
  // Java succeeds with 1 per holder even when nothing was set, and fails only for an unknown objective.
  if (op === "reset") {
    if (objective !== undefined && !scores.objectives.has(objective)) return fail("unknown objective");
    scores.reset(holder, objective);
    return ok(1);
  }
  if (!objective) return fail("missing objective");
  if (op === "display" && nodes.some(node => node.name === "name" && node.kind === "literal")) {
    if (!scores.objectives.has(objective)) return fail("unknown objective");
    const label = scoreDisplayText(nodes, "name");
    if (nodes.some(node => node.kind === "argument" && node.name === "name") && label === undefined) return fail("unsupported display name");
    if (scores.get(holder, objective) === undefined) scores.set(holder, objective, 0);
    const names = scores.playerNames.get(objective)!;
    if (label === undefined) names.delete(holder); else names.set(holder, label);
    return ok(1);
  }
  if (op === "enable") {
    const enabled = scores.triggers.get(objective);
    if (!enabled || enabled.has(holder)) return fail("trigger enable failed");
    if (scores.get(holder, objective) === undefined) scores.set(holder, objective, 0);
    enabled.add(holder); return ok(1);
  }
  if (op === "get") { const value = scores.get(holder, objective); return value === undefined ? fail("score missing") : ok(value); }
  if (op === "operation") {
    const source = text(nodes, "source"), sourceObjective = text(nodes, "sourceObjective"), operator = text(nodes, "operation");
    if (!source || source === "*" || !sourceObjective || !operator || !["=", "+=", "-=", "*=", "/=", "%=", "<", ">", "><"].includes(operator)) return fail("unsupported score operation");
    const result = scores.operation(holder, objective, operator as ScoreOperation, source, sourceObjective);
    return result === undefined ? fail("score operation failed") : ok(result);
  }
  const value = number(nodes, "score");
  if (value === undefined) return fail("missing score");
  if (op === "set") return scores.set(holder, objective, value) ? ok(value) : fail("score set failed");
  if (op === "add" || op === "remove") {
    const result = scores.change(holder, objective, value, op === "remove");
    return result === undefined ? fail("score change failed") : ok(result);
  }
  return fail("unsupported player operation");
}
