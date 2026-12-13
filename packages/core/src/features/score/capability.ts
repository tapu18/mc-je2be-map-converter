import { scoreDisplayText, scoreDisplayLoss } from "./display.ts";
import { eventCriterion } from "../../runtime/scores.ts";
import { entityTarget } from "../../runtime/context.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import { invalidCapability } from "../capability.ts";

/** Why the form is unsupported. The converter's report tells the causes apart by this text (#838). */
function unsupportedForm(group: string | undefined, op: string | undefined, text: (name: string) => string | undefined, displayName: boolean): string {
  if (op === "modify" || op === "display" || op === "setdisplay") return scoreDisplayLoss;
  const form = "unsupported score form";
  if (group === "players" && ["targets", "target", "source"].some(name => text(name) === "*")) return `${form}: holder * in players ${op}`;
  if (group === "objectives" && op === "add") {
    const criterion = text("criteria");
    if (criterion !== undefined && !supportedCriterion(criterion)) return `${form}: criterion ${criterion}`;
    if (displayName) return `${form}: display name is not plain static text`;
  }
  return form;
}

const supportedCriterion = (criterion: string | undefined) => criterion === "dummy" || criterion === "trigger" || eventCriterion(criterion) !== undefined;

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
    if (op === "setdisplay") supported = !!text("slot") && ["sidebar", "list", "below_name"].includes(text("slot")!);
    else if (op === "modify") supported = nodes.some(n => n.name === "displayname") && scoreDisplayText(nodes, "displayName") !== undefined;
    else supported = !!text("objective") && (op === "remove" || (op === "add" && supportedCriterion(text("criteria")))) && (!nodes.some(n => n.name === "displayName") || scoreDisplayText(nodes, "displayName") !== undefined);
  } else if (command?.name === "scoreboard" && group === "players") {
    const holder = text("targets") ?? text("target");
    const objective = text("objective") ?? text("targetObjective");
    const selection = nodes.find(n => n.name === "target" || n.name === "targets")?.value;
    const selected = selection?.kind === "selector" && !!entityTarget(selection);
    if (selected || (holder && holder !== "*")) {
      if (op === "display" && objective) supported = nodes.some(n => n.name === "name" && n.kind === "literal") && (!nodes.some(n => n.kind === "argument" && n.name === "name") || scoreDisplayText(nodes, "name") !== undefined);
      else if (op === "reset" || (op === "enable" && objective)) supported = true;
      else if (objective && op === "get") supported = true;
      else if (objective && op === "operation") {
        const source = text("source"), operator = text("operation");
        const sourceTarget = entityTarget(nodes.find(n => n.name === "source")?.value);
        const selectedSource = sourceTarget?.kind === "selector";
        supported = ((!!source && source !== "*") || selectedSource) && !!text("sourceObjective") && !!operator && ["=", "+=", "-=", "*=", "/=", "%=", "<", ">", "><"].includes(operator);
      } else if (objective && ["set", "add", "remove"].includes(op ?? "")) {
        supported = nodes.some(n => n.name === "score" && n.value?.kind === "number");
      }
    }
  }
  return { status: supported ? "runtime" : "unsupported", reason: supported ? "score runtime" : unsupportedForm(group, op, text, nodes.some(n => n.name === "displayName")), warnings: op === "display" ? [scoreDisplayLoss] : [], requiredContext: [] };
}
