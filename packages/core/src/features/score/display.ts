import type { NbtTag } from "../../nbt/nbt.ts";
import type { ParsedNode } from "../../command/parser.ts";
import { plainText, toRawText } from "../text/rawtext.ts";

/** Static component subset which can be used as a BE objective label. */
export function scoreDisplayText(nodes: ParsedNode[], name: string): string | undefined {
  const value = nodes.find(node => node.name === name && node.kind === "argument")?.value;
  if (value?.kind !== "text") return undefined;
  return staticScoreDisplayText(value.value);
}

export function staticScoreDisplayText(value: NbtTag): string | undefined {
  const rendered = toRawText(value, {selector: () => ({ok: false, message: "dynamic scoreboard display text"})});
  return rendered.issues.length ? undefined : plainText(rendered.rawtext);
}

export const scoreDisplayLoss = "BE keeps numeric scores and holder identities; per-score display names, hearts, number formats and team-colored sidebars cannot be projected by the scoreboard API (#386).";
