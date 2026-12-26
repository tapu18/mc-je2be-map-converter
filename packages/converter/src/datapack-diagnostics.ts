import { losesAdventureUse, losesItemEffect, type LineRejection, type MacroLineRejection } from "@je2be/core";

export type Diagnostic = { pack: string; path: string; reason: string; start?: number; end?: number; command?: string; error?: string };

/** Diagnostic reasons of lines the runtime rejects; the report maps each to a stable code (#624). */
export const lineRejectionReasons: Record<LineRejection["kind"], string> = {
  executeTarget: "execute on target unsupported",
  executeAttacker: "execute on attacker unsupported",
  dimension: "custom dimension unsupported",
  selectorNbt: "entity NBT selector unsupported",
  entityCondition: "entity NBT unsupported",
  entityStore: "entity NBT unsupported",
  entityNbt: "entity NBT unsupported",
  blockNbt: "block NBT unsupported",
  itemCondition: "item condition unsupported",
  selectorArgument: "selector argument unsupported",
  executeStep: "execute step unsupported",
  runtimeCommand: "runtime command unsupported",
};

/** Block conditions with a tag that is not defined, or that Bedrock's blocks cannot tell (#1275). */
export const blockTagReasons = {unsupported: "block tag condition unsupported", ambiguous: "block tag condition ambiguous"} as const;

/** Block conditions on states that Bedrock does not have (#1341). */
export const blockStateLost = "block state condition ambiguous";

/** The same for macro lines, including terminals only the converter judges on other lines (#808). */
export const macroRejectionReasons: Record<MacroLineRejection["kind"], string> = {
  ...lineRejectionReasons, itemCommand: "item command unsupported", lootCommand: "loot command unsupported", native: "native rewrite unsupported",
};

/** The report reason for a difference that the runtime's assessment of a supported line returns. */
export function approximationReason(command: string | undefined, warning: string): string {
  if (losesAdventureUse(warning)) return "summon item adventure use lost";
  if (command === "summon") return "summon NBT approximated";
  if (warning.startsWith("mannequin ")) return "mannequin NBT approximated";
  if (command === "scoreboard") return "score display approximated";
  if (command === "bossbar") return "bossbar display approximated";
  if (command === "spectate") return "spectator view approximated";
  if (command === "attribute") return "attribute without effect";
  if (command === "damage") return "damage cause approximated";
  if (command === "gamerule") return "game rule without effect";
  return losesItemEffect(warning) ? "item effect lost" : "item appearance approximated";
}
