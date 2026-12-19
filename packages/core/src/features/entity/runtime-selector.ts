import type { ArgumentValue } from "../../command/arguments.ts";

/** Selector arguments that BE cannot express, but the runtime evaluates (#690). */
const runtimeArguments = new Set(["nbt", "advancements", "predicate"]);

/** Whether a delegated command's target needs the runtime's selection because BE has no form for the selector. */
export function needsRuntimeSelection(value: ArgumentValue | undefined): boolean {
  if (value?.kind !== "selector") return false;
  const {variable, arguments: args} = value.selector;
  if (args.some(({key, value}) => runtimeArguments.has(key) || (key === "type" && value.kind === "resource" && value.tag))) return true;
  // BE picks at random only with `@r`, which Java and BE limit to players (#948).
  return variable !== "r" && args.some(({key}) => key === "limit")
    && args.some(({key, value}) => key === "sort" && value.kind === "string" && value.value === "random");
}
