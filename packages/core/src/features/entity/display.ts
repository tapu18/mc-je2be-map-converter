import type { TextFormat } from "../../command/arguments.ts";
import { irTextFormat } from "../../command/ir-codec.ts";
import type { CommandIR } from "../../command/parser.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import { resolvePosition } from "../../runtime/context.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import type { ExecutionContext, Position } from "../../runtime/context.ts";
import type { CapabilityInput, CapabilityResult } from "../capability.ts";
import { decodeComponent, parseComponent } from "../text/component.ts";
import { toRawText } from "../text/rawtext.ts";
import { anyTextSource, resolveComponent, runtimeTextSource, UnresolvableText, type TextSource } from "../text/resolve.ts";

import { displayFields, isDisplayType } from "./display-schema.ts";
import { displayPassenger } from "./passenger.ts";
const vector = (values: number[]) => nbt.list("float", values.map(n => nbt.float(Math.fround(n))));
const number = (tag: NbtTag | undefined, fallback: number) => typeof tag?.value === "bigint" ? Number(tag.value)
  : tag && typeof tag.value === "number" && Number.isFinite(tag.value) ? tag.value : fallback;
/** Java's `intValue` of a numeric tag: a long wraps, a float is floored and saturates. */
const integer = (tag: NbtTag | undefined, fallback: number) => typeof tag?.value === "bigint" ? Number(BigInt.asIntN(32, tag.value))
  : Math.max(-2147483648, Math.min(2147483647, Math.floor(number(tag, fallback))));

/** 1.21.5+ wraps each element of a mixed-type list as `{"": value}` (same as `unwrapListElement` in java/world.ts). */
const unwrapListElement = (tag: NbtTag) => tag.type === "compound" && tag.value.size === 1 && tag.value.has("") ? tag.value.get("")! : tag;
const identity = {translation: [0,0,0], scale: [1,1,1], left_rotation: [0,0,0,1], right_rotation: [0,0,0,1]};
/** Numbers of a list, unwrapping the `{"": n}` elements of 1.21.5+ mixed-type lists; undefined unless all are finite. */
function numbers(tag: NbtTag, length: number): number[] | undefined {
  if (tag.type !== "list" || tag.value.length !== length) return;
  const values = tag.value.map(v => number(unwrapListElement(v), NaN));
  return values.every(Number.isFinite) ? values : undefined;
}

const round = Math.fround;

/** JOML's float arithmetic. Java normalizes both rotations every time it loads a display, so a value can keep changing by one ulp. */
function quaternion(tag: NbtTag): number[] | undefined {
  if (tag.type === "compound") {
    const angle = tag.value.get("angle"), axis = tag.value.get("axis");
    const vector = axis && numbers(axis, 3), turn = round(2 * Math.PI);
    if (!vector || typeof angle?.value !== "number" || !Number.isFinite(angle.value)) return;
    const given = round(angle.value), half = round(round((given < 0 ? round(turn + given % turn) : given) % turn) * 0.5);
    const sine = round(Math.sin(half)), cosine = round(Math.sqrt(round(1 - round(sine * sine))));
    return [...vector.map(n => round(round(n) * sine)), half >= Math.PI / 2 && half < 3 * Math.PI / 2 ? -cosine : cosine];
  }
  const values = numbers(tag, 4)?.map(round);
  if (!values) return;
  const [x, y, z, w] = values.map(n => round(n * n)) as [number, number, number, number];
  const length = round(x + round(y + round(z + w)));
  if (!length) throw Error("transformation: a rotation of length zero has no Java value that can be stored");
  const inverse = round(1 / round(Math.sqrt(length)));
  return values.map(n => round(n * inverse));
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
    if (!m) return transformation();
    if ([1,2,4,6,8,9,12,13,14].some(i => m[i] !== 0) || m[15] !== 1
      || m[0]! <= 0 || m[0] !== m[5] || m[0] !== m[10]) throw Error("transformation: matrix decomposition supports positive uniform scale and translation only");
    input = nbt.compound({translation: vector([m[3]!, m[7]!, m[11]!]), scale: vector([m[0]!, m[5]!, m[10]!])});
  }
  const source = input?.type === "compound" ? input.value : new Map<string, NbtTag>();
  const parts = Object.entries(identity).map(([key, fallback]) => {
    const part = source.get(key);
    return [key, part ? key.endsWith("_rotation") ? quaternion(part) : numbers(part, fallback.length) : fallback] as const;
  });
  const valid = parts.every(([, values]) => values);
  return nbt.compound(Object.fromEntries(parts.map(([key, values]) => [key, vector(valid ? values! : identity[key as keyof typeof identity])])));
}

const namespaced = (id: string) => id.includes(":") ? id : `minecraft:${id}`;

/** Java's item stack codec for the fields the runtime holds. Unknown components stay as written. */
function itemStack(tag: NbtTag | undefined): NbtCompound | undefined {
  const id = tag?.type === "compound" ? tag.value.get("id") : undefined;
  if (tag?.type !== "compound" || id?.type !== "string" || namespaced(id.value) === "minecraft:air") return;
  const value = new Map(tag.value).set("id", nbt.string(namespaced(id.value)));
  const count = Math.trunc(number(value.get("count"), 1));
  value.set("count", nbt.int(count >= 1 && count <= 99 ? count : 1));
  const components = value.get("components");
  if (components?.type === "compound") {
    const named = new Map<string, NbtTag>();
    // A key written in full wins over its short form.
    for (const [key, data] of components.value) {
      const name = key.startsWith("!") ? `!${namespaced(key.slice(1))}` : namespaced(key);
      if (name === key || !components.value.has(name)) named.set(name, data);
    }
    const model = named.get("minecraft:custom_model_data"), floats = model?.type === "compound" ? model.value.get("floats") : undefined;
    if (model?.type === "compound" && floats?.type === "list") {
      named.set("minecraft:custom_model_data", nbt.compound(new Map([...model.value, ["floats", nbt.list("float", floats.value.map(n => nbt.float(round(number(unwrapListElement(n), 0)))))]])));
    }
    if (named.size) value.set("components", nbt.compound(named));
    else value.delete("components");
  }
  return nbt.compound(value);
}

/** Undefined where Java keeps the previous text. Throws, naming the key, for components the runtime cannot hold. */
export function displayText(tag: NbtTag, textFormat: TextFormat, source?: TextSource): NbtTag | undefined {
  const parsed = parseComponent(tag, textFormat);
  if (!parsed) throw Error("text: expected a JSON text component");
  const component = decodeComponent(parsed);
  if (!component) return;
  let text = component;
  if (source) {
    try {
      text = resolveComponent(component, source);
    } catch (error) {
      if (error instanceof UnresolvableText) return;
      throw error;
    }
  }
  const {rawtext, issues} = toRawText(text, {selector: () => ({ok: false, message: "unresolved selector"})});
  const unsupported = issues.find(issue => issue.severity === "unsupported")?.message;
  if (unsupported) throw Error(`text: ${unsupported}`);
  if (rawtext.rawtext.some(part => part.score)) throw Error("text: unresolved score");
  return text;
}

/**
 * Normalize the NBT Java loads into a display, including absent fields. `previous` is the display's own NBT for an
 * update: an invalid or removed text leaves the old one. `source` resolves the scores and selectors of the text.
 */
export function prepareDisplay(type: string, input: NbtCompound, textFormat: TextFormat = "snbt", {previous, source: texts}: {previous?: NbtCompound; source?: TextSource} = {}) {
  const source = input.value;
  const result = nbt.compound({transformation: transformation(source.get("transformation"))});
  const out = result.value;
  for (const [key, fallback] of Object.entries({view_range:1, shadow_radius:0, shadow_strength:1, width:0, height:0})) out.set(key, nbt.float(Math.fround(number(source.get(key), fallback))));
  for (const [key, fallback] of Object.entries({interpolation_duration:0, teleport_duration:0, glow_color_override:-1})) out.set(key, nbt.int(key === "teleport_duration" ? Math.max(0, Math.min(59, integer(source.get(key), fallback))) : integer(source.get(key), fallback)));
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
    const text = source.get("text");
    out.set("text", (text && displayText(text, textFormat, texts)) ?? previous?.value.get("text") ?? nbt.string(""));
    for (const [key, fallback] of Object.entries({background:1073741824, line_width:200})) out.set(key, nbt.int(integer(source.get(key), fallback)));
    out.set("text_opacity", nbt.byte((integer(source.get("text_opacity"), -1) << 24) >> 24));
    for (const key of ["shadow", "see_through", "default_background"]) out.set(key, nbt.byte(number(source.get(key), 0) ? 1 : 0));
    enumeration("alignment", "center", ["left", "center", "right"]);
  } else if (type.endsWith(":item_display")) {
    const item = itemStack(source.get("item"));
    if (item) out.set("item", item);
    enumeration("item_display", "none", ["none","thirdperson_lefthand","thirdperson_righthand","firstperson_lefthand","firstperson_righthand","head","gui","ground","fixed"]);
  } else {
    const block = source.get("block_state");
    if (block?.type === "string") out.set("block_state", nbt.string(namespaced(block.value)));
    else if (block?.type === "compound") {
      // Java 26.3 summons air for a compound without an `id` (even one with the older `Name`).
      const given = block.value.get("id");
      const id = given?.type === "string" ? nbt.string(namespaced(given.value)) : given;
      const properties = block.value.get("properties");
      out.set("block_state", id?.type !== "string" ? nbt.string("minecraft:air")
        : properties?.type === "compound" && properties.value.size ? nbt.compound({id, properties}) : id);
    } else out.set("block_state", nbt.string("minecraft:air"));
  }
  return result;
}

/** Why a value written to a display field in a command cannot be held, naming the field. */
export function displayValueRejection(key: string, tag: NbtTag, textFormat: TextFormat): string | undefined {
  try {
    if (key === "transformation") transformation(tag);
    else if (key === "text") displayText(tag, textFormat, anyTextSource);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export function displayWarnings(type: string, initial: NbtCompound = nbt.compound({}), textFormat?: TextFormat): string[] {
  const warnings = ["display: typed NBT retained; interpolation, lighting, shadows, culling and Java text layout are not reproduced"];
  if (type.endsWith(":text_display")) warnings.push("display: TextPrimitive approximates static text, background, depth, rotation and uniform scale; opacity, alignment, line wrapping, quaternion rotations, nonuniform scale and directional billboards differ; shape capacity can prevent rendering");
  for (const key of initial.value.keys()) if (!["Tags", "Rotation", "UUID", "Pos", "OnGround", "width", "height", "Passengers", ...displayFields].includes(key)) warnings.push(`summon NBT 未対応キー: ${key}`);
  return [...warnings, ...displayPassenger(initial, textFormat).warnings];
}
export function displaySummonInput(ir: CommandIR) {
  const kind = ir.command?.nodes[0]?.value;
  if (ir.command?.name !== "summon" || kind?.kind !== "resource" || !isDisplayType(kind.id)) return;
  const raw = ir.command.nodes.find(n => n.value?.kind === "nbt")?.value;
  const initial = raw?.kind === "nbt" && raw.value.type === "compound" ? raw.value : nbt.compound({});
  return {type: kind.id, initial};
}
export const displayRuntime = {
  assess(value: CapabilityInput): CapabilityResult {
    const entry = value.status === "parsed" ? displaySummonInput(value.ir) : undefined;
    if (!entry) return {status:"unsupported",reason:"not a display summon",warnings:[],requiredContext:[]};
    const textFormat = value.status === "parsed" ? irTextFormat(value.ir) : undefined;
    try {
      prepareDisplay(entry.type, entry.initial, textFormat, {source: anyTextSource});
      return {status:"runtime",reason:"display summon",warnings:displayWarnings(entry.type, entry.initial, textFormat),requiredContext:[]};
    } catch (error) { return {status:"unsupported",reason:String(error),warnings:[String(error)],requiredContext:[]}; }
  },
  execute(state: RuntimeState, ir: CommandIR, context: ExecutionContext) {
    const entry = displaySummonInput(ir)!;
    const pos = ir.command!.nodes.find(n => n.value?.kind === "coordinates");
    let initial = entry.initial, textFormat = irTextFormat(ir);
    const {passenger} = displayPassenger(initial, textFormat);
    const text = entry.type.endsWith(":text_display") ? initial.value.get("text") : undefined;
    if (text) {
      // Java resolves the text before it moves the new entity to the command's position: at its `Pos`, or else the origin (#1358).
      let resolved: NbtTag | undefined;
      try {
        const own = initial.value.get("Pos");
        const position = (own && numbers(own, 3) || [0, 0, 0]) as Position;
        resolved = displayText(text, textFormat, runtimeTextSource(state, {position, dimension: context.dimension}));
      } catch (error) {
        return {success: false as const, error: error instanceof Error ? error.message : String(error)};
      }
      initial = nbt.compound(new Map([...initial.value, ["text", resolved ?? nbt.string("")]]));
      textFormat = "snbt";
    }
    return state.host?.summonDisplay?.(context.dimension, pos ? resolvePosition(pos, ir.source, context, state.host) : context.position,
      entry.type, initial, textFormat, passenger) ?? {success:false as const,error:"display summon host is unavailable"};
  },
};
