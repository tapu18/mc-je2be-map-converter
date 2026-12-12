import type { ArgumentValue } from "../../command/arguments.ts";

/** Selector arguments that BE cannot express, but the runtime evaluates (#690). */
const runtimeArguments = new Set(["nbt", "advancements", "predicate"]);

/** Whether a delegated command's target needs the runtime's selection because BE has no form for the selector. */
export function needsRuntimeSelection(value: ArgumentValue | undefined): boolean {
  return value?.kind === "selector" && value.selector.arguments.some(({key, value}) =>
    runtimeArguments.has(key) || (key === "type" && value.kind === "resource" && value.tag));
}
