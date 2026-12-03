import { eventCriterion } from "../../runtime/scores.ts";
import { entityTarget } from "../../runtime/context.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import { invalidCapability } from "../capability.ts";

/** Decide whether the score runtime supports this command's parsed form. */
export function assessScore(input: CapabilityInput): CapabilityResult {
  if (input.status === "invalid") return invalidCapability(input);
  const command = input.ir.command;
  const nodes = command?.nodes ?? [];
  const text = (name: string) => {
    const v = nodes.find(n => n.kind === "argument" && n.name === name)?.value;
    return v && (v.kind === "name" || v.kind === "word" || v.kind === "string") ? v.value : undefined;
  };
  const group = nodes[0]?.name, op = nodes[1]?.name;
  let supported = command?.name === "trigger";
  if (command?.name === "scoreboard" && group === "objectives") {
    const criterion = text("criteria");
    supported = !!text("objective") && (op === "remove" || (op === "add" && (criterion === "dummy" || criterion === "trigger" || eventCriterion(criterion) !== undefined)));
  } else if (command?.name === "scoreboard" && group === "players") {
    const holder = text("targets") ?? text("target");
    const objective = text("objective") ?? text("targetObjective");
    const selection = nodes.find(n => n.name === "target" || n.name === "targets")?.value;
    const selected = selection?.kind === "selector" && !!entityTarget(selection);
    if (selected || (holder && holder !== "*")) {
      if (op === "reset" || (op === "enable" && objective)) supported = true;
      else if (objective && op === "get") supported = true;
      else if (objective && op === "operation") {
        const source = text("source"), operator = text("operation");
        const sourceTarget = entityTarget(nodes.find(n => n.name === "source")?.value);
        const self = sourceTarget?.kind === "selector" && sourceTarget.selector.variable === "s";
        supported = ((!!source && source !== "*") || self) && !!text("sourceObjective") && !!operator && ["=", "+=", "-=", "*=", "/=", "%=", "<", ">", "><"].includes(operator);
      } else if (objective && ["set", "add", "remove"].includes(op ?? "")) {
        supported = nodes.some(n => n.name === "score" && n.value?.kind === "number");
      }
    }
  }
  return { status: supported ? "runtime" : "unsupported", reason: supported ? "score runtime" : "unsupported score form", warnings: [], requiredContext: [] };
}
