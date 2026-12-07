import type { TextFormat } from "../../command/arguments.ts";
import { irTextFormat } from "../../command/ir-codec.ts";
import type { CommandIR } from "../../command/parser.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { resolvePosition } from "../../runtime/context.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import type { ExecutionContext } from "../../runtime/context.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import { updateEntityField } from "../entity_nbt/fields.ts";

import { displayFields, isDisplayType } from "./display-schema.ts";
const vector = (values: number[]) => nbt.list("float", values.map(n => nbt.float(Math.fround(n))));
const number = (tag: NbtTag | undefined, fallback: number) => tag && typeof tag.value === "number" && Number.isFinite(tag.value) ? tag.value : fallback;

/** 1.21.5+ wraps each element of a mixed-type list as `{"": value}` (same as `unwrapListElement` in java/world.ts). */
const unwrapListElement = (tag: NbtTag) => tag.type === "compound" && tag.value.size === 1 && tag.value.has("") ? tag.value.get("")! : tag;
const identity = {translation: [0,0,0], scale: [1,1,1], left_rotation: [0,0,0,1], right_rotation: [0,0,0,1]};
/** Numbers of a list, unwrapping the `{"": n}` elements of 1.21.5+ mixed-type lists; undefined unless all are finite. */
function numbers(tag: NbtTag, length: number): number[] | undefined {
  if (tag.type !== "list" || tag.value.length !== length) return;
  const values = tag.value.map(v => number(unwrapListElement(v), NaN));
  return values.every(Number.isFinite) ? values : undefined;
}

/**
 * Java's serialized transformation. General matrix SVD is deliberately rejected, never exposed as a Java compound.
 * A part Java's codec cannot decode (wrong length, `{0:..}` compounds) drops the whole transformation to identity
 * while the entity is still summoned (1.20.6–26.3, scenarios/convert/display-summon-legacy).
 */
function transformation(tag?: NbtTag): NbtCompound {
  let input = tag;
  if (tag?.type === "list") {
    const m = numbers(tag, 16);
    if (!m || [1,2,4,6,8,9,12,13,14].some(i => m[i] !== 0) || m[15] !== 1
      || m[0]! <= 0 || m[0] !== m[5] || m[0] !== m[10]) throw Error("transformation: matrix decomposition supports positive uniform scale and translation only");
    input = nbt.compound({translation: vector([m[3]!, m[7]!, m[11]!]), scale: vector([m[0]!, m[5]!, m[10]!])});
  }
  if (input && input.type !== "compound") throw Error("transformation: expected a compound or matrix");
  const source = input?.value ?? new Map<string, NbtTag>();
  const parts = Object.entries(identity).map(([key, fallback]) => {
    const part = source.get(key);
    return [key, part ? numbers(part, fallback.length) : fallback] as const;
  });
  const valid = parts.every(([, values]) => values);
  return nbt.compound(Object.fromEntries(parts.map(([key, values]) => [key, vector(valid ? values! : identity[key as keyof typeof identity])])));
}

/** Normalize supported summon input, including absent fields, before any entity becomes selectable. */
export function prepareDisplay(type: string, input: NbtCompound, textFormat: TextFormat = "snbt") {
  const source = input.value;
  const result = nbt.compound({transformation: transformation(source.get("transformation"))});
  const out = result.value;
  for (const [key, fallback] of Object.entries({view_range:1, shadow_radius:0, shadow_strength:1, width:0, height:0})) out.set(key, nbt.float(Math.fround(number(source.get(key), fallback))));
  for (const [key, fallback] of Object.entries({interpolation_duration:0, teleport_duration:0, glow_color_override:-1})) out.set(key, nbt.int(key === "teleport_duration" ? Math.max(0, Math.min(59, Math.trunc(number(source.get(key), fallback)))) : Math.trunc(number(source.get(key), fallback))));
  const enumeration = (key: string, fallback: string, choices: string[]) => {
    const tag = source.get(key);
    out.set(key, nbt.string(tag?.type === "string" && choices.includes(tag.value) ? tag.value : fallback));
  };
  enumeration("billboard", "fixed", ["fixed", "vertical", "horizontal", "center"]);
  const brightness = source.get("brightness");
  if (brightness?.type === "compound" && ["block", "sky"].every(k => { const n = number(brightness.value.get(k), NaN); return n >= 0 && n <= 15; })) {
    out.set("brightness", nbt.compound(Object.fromEntries(["block", "sky"].map(k => [k, nbt.int(Math.trunc(number(brightness.value.get(k), 0)))]))));
  }
  if (type.endsWith(":text_display")) {
    const text = source.get("text") ?? nbt.string("");
    const update: Parameters<typeof updateEntityField>[0] = {};
    const normalized = source.has("text") ? updateEntityField(update, "CustomName", [{kind:"key", key:"CustomName"}], undefined, text, false, textFormat) : 0;
    if (typeof normalized === "string") throw Error(`text: ${normalized}`);
    out.set("text", update.name?.component ?? nbt.string(""));
    for (const [key, fallback] of Object.entries({background:1073741824, line_width:200})) out.set(key, nbt.int(Math.trunc(number(source.get(key), fallback))));
    out.set("text_opacity", nbt.byte((Math.trunc(number(source.get("text_opacity"), -1)) << 24) >> 24));
    for (const key of ["shadow", "see_through", "default_background"]) out.set(key, nbt.byte(number(source.get(key), 0) ? 1 : 0));
    enumeration("alignment", "center", ["left", "center", "right"]);
  } else if (type.endsWith(":item_display")) {
    const item = source.get("item");
    if (item?.type === "compound" && item.value.get("id")?.type === "string") {
      const count = Math.trunc(number(item.value.get("count"), 1));
      if (count > 0 && item.value.get("id")?.value !== "minecraft:air") out.set("item", nbt.compound(new Map([...item.value, ["count", nbt.int(count)]])));
    }
    enumeration("item_display", "none", ["none","thirdperson_lefthand","thirdperson_righthand","firstperson_lefthand","firstperson_righthand","head","gui","ground","fixed"]);
  } else {
    const block = source.get("block_state");
    if (block?.type === "string") out.set("block_state", block);
    else if (block?.type === "compound") {
      // Java 26.3 summons air for a compound without an `id` (even one with the older `Name`).
      const id = block.value.get("id");
      const properties = block.value.get("properties");
      out.set("block_state", id?.type !== "string" ? nbt.string("minecraft:air")
        : properties?.type === "compound" && properties.value.size ? nbt.compound({id, properties}) : id);
    } else out.set("block_state", nbt.string("minecraft:air"));
  }
  return result;
}

export function displayWarnings(type: string, initial: NbtCompound = nbt.compound({})): string[] {
  const warnings = ["display: typed NBT retained; interpolation, lighting, shadows, culling and Java text layout are not reproduced"];
  if (!type.endsWith(":text_display")) warnings.push("display: item/block model projection requires a generated resource pack and is not implemented");
  else warnings.push("display: TextPrimitive approximates static text, background, depth, rotation and uniform scale; opacity, alignment, line wrapping, quaternion rotations, nonuniform scale and directional billboards differ; shape capacity can prevent rendering");
  for (const key of initial.value.keys()) if (!["Tags", "Rotation", "UUID", "Pos", "width", "height", ...displayFields].includes(key)) warnings.push(`summon NBT 未対応キー: ${key}`);
  return warnings;
}
function input(ir: CommandIR) {
  const kind = ir.command?.nodes[0]?.value;
  if (ir.command?.name !== "summon" || kind?.kind !== "resource" || !isDisplayType(kind.id)) return;
  const raw = ir.command.nodes.find(n => n.value?.kind === "nbt")?.value;
  const initial = raw?.kind === "nbt" && raw.value.type === "compound" ? raw.value : nbt.compound({});
  return {type: kind.id, initial};
}
export const displayRuntime = {
  assess(value: CapabilityInput): CapabilityResult {
    const entry = value.status === "parsed" ? input(value.ir) : undefined;
    if (!entry) return {status:"unsupported",reason:"not a display summon",warnings:[],requiredContext:[]};
    try {
      prepareDisplay(entry.type, entry.initial, value.status === "parsed" ? irTextFormat(value.ir) : undefined);
      return {status:"runtime",reason:"display summon",warnings:displayWarnings(entry.type, entry.initial),requiredContext:[]};
    } catch (error) { return {status:"unsupported",reason:String(error),warnings:[String(error)],requiredContext:[]}; }
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext) {
    const entry = input(ir)!;
    const pos = ir.command!.nodes.find(n => n.value?.kind === "coordinates");
    return state.host?.summonDisplay?.(context.dimension, pos ? resolvePosition(pos, ir.source, context, state.host) : context.position,
      entry.type, entry.initial, irTextFormat(ir)) ?? {success:false as const,error:"display summon host is unavailable"};
  },
};
