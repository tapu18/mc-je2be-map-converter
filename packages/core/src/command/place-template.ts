import type { ParsedNode } from "./parser.ts";

export interface PlaceTemplate {
  id: string;
  position: string;
  rotation: "none" | "clockwise_90" | "180" | "counterclockwise_90";
  mirror: "none" | "front_back" | "left_right";
}

/** Parse the subset whose placement is independent of Java's random source. */
export function placeTemplate(nodes: readonly ParsedNode[], source: string): PlaceTemplate | { reason: string } {
  const [, template, pos, rotation, mirror, integrity, , strict] = nodes;
  if (nodes[0]?.name !== "template") return {reason: "place template 以外の place は未対応"};
  if (template?.value?.kind !== "resource") return {reason: "構造物の ID を読み取れない"};
  if (integrity?.value?.kind === "number" && Math.fround(integrity.value.value) < 1) return {reason: "integrity < 1.0 のランダムなブロック欠落は未対応"};
  if (strict) return {reason: "place template の strict は未対応"};
  const angle = rotation?.value;
  const axis = mirror?.value;
  return {
    id: template.value.id,
    position: pos ? source.slice(pos.start, pos.end) : "~ ~ ~",
    rotation: angle?.kind === "word" && (angle.value === "clockwise_90" || angle.value === "180" || angle.value === "counterclockwise_90") ? angle.value : "none",
    mirror: axis?.kind === "word" && (axis.value === "front_back" || axis.value === "left_right") ? axis.value : "none",
  };
}
