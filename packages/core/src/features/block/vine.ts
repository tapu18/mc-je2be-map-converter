// The stem and the tip of a growing vine (#1569). Java has a block for each. Bedrock has one block for both, and its age tells
// nothing: any stem keeps the age that it had as a tip. What tells is whether the vine goes on in the direction in which it grows.
import type { Block } from "../../runtime/context.ts";

const vines = [
  { java: "minecraft:kelp", bedrock: ["minecraft:kelp"], dy: 1 },
  { java: "minecraft:twisting_vines", bedrock: ["minecraft:twisting_vines"], dy: 1 },
  { java: "minecraft:weeping_vines", bedrock: ["minecraft:weeping_vines"], dy: -1 },
  // With berries the stem and the tip have an ID each, but a stem keeps its own when the tip is cut off.
  { java: "minecraft:cave_vines", bedrock: ["minecraft:cave_vines", "minecraft:cave_vines_body_with_berries", "minecraft:cave_vines_head_with_berries"], dy: -1 },
] as const;

/** `tip` or `stem` of a vine, or undefined for any other Java block. */
export function vinePart(javaId: string): "tip" | "stem" | undefined {
  for (const { java } of vines) if (javaId === java) return "tip"; else if (javaId === `${java}_plant`) return "stem";
}

/** Where a Bedrock vine goes on, and the blocks that go on with it. */
export function vineGrowth(bedrockId: string): { dy: 1 | -1; ids: readonly string[] } | undefined {
  const vine = vines.find(({ bedrock }) => (bedrock as readonly string[]).includes(bedrockId));
  return vine && { dy: vine.dy, ids: vine.bedrock };
}

/** The Java blocks that a Bedrock vine stands for, from those that match its states. */
export function vineCandidates(candidates: readonly Block[], goesOn: boolean): readonly Block[] {
  const part = candidates.filter(({ id }) => vinePart(id) === (goesOn ? "stem" : "tip"));
  return part.length ? part : candidates;
}
