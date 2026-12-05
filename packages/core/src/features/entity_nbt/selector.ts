import type { EntitySelector } from "../../command/arguments.ts";
import type { CommandIR } from "../../command/parser.ts";
import { nbt, type NbtCompound } from "../../nbt/nbt.ts";
import type { ExecutionHost, RuntimeEntity } from "../../runtime/context.ts";
import { matchesNbt } from "../../runtime/nbt-path.ts";
import { matchVirtualEntityPath } from "./virtual.ts";

export function unsupportedSelectorNbt(selector: EntitySelector): string | undefined {
  for (const {value} of selector.arguments) {
    if (value.kind !== "nbt" || value.value.type !== "compound") continue;
    for (const [key, tag] of value.value.value) {
      if (["OnGround", "NoGravity", "interaction", "attack", "width", "height", "response"].includes(key)) continue;
      if (key !== "Item" && key !== "SelectedItem") return `unsupported entity NBT: nbt= cannot read ${key}. Supported fields are Item, SelectedItem, OnGround and armor stand NoGravity`;
      if (tag.type !== "compound") continue;
      for (const [name, field] of tag.value) {
        if (name === "id" || name === "count") continue;
        if (name === "components" && field.type === "compound" && field.value.size
          && [...field.value].every(([key, data]) => key === "minecraft:custom_data" && data.type === "compound")) continue;
        return `unsupported entity NBT: nbt= cannot read ${key}.${name}; only custom_data is supported under components`;
      }
    }
  }
}

/** Used at runtime and by the converter, including lines whose terminal runs in core. */
export function entitySelectorNbtRejection(ir: CommandIR): string | undefined {
  for (const {value} of [...ir.context.flatMap(step => step.nodes), ...(ir.command?.nodes ?? [])]) {
    if (value?.kind !== "selector") continue;
    const reason = unsupportedSelectorNbt(value.selector);
    if (reason) return reason;
  }
  if (ir.command?.run) return entitySelectorNbtRejection(ir.command.run);
}

/** Read only the projected fields used by this predicate. Ordinary absence is a non-match. */
export function matchesEntityNbt(host: ExecutionHost | undefined, entity: RuntimeEntity, pattern: NbtCompound): boolean | string {
  const root = nbt.compound({});
  for (const key of ["OnGround", "NoGravity"]) {
    if (!pattern.value.has(key)) continue;
    const field = matchVirtualEntityPath(host, entity, [{kind: "key", key}]);
    if (!field.ok) return field.error;
    if (field.values[0]) root.value.set(key, field.values[0]);
  }
  if (entity.type === "minecraft:interaction") for (const key of ["interaction", "attack", "width", "height", "response"]) {
    if (!pattern.value.has(key)) continue;
    const field = matchVirtualEntityPath(host, entity, [{kind: "key", key}]);
    if (!field.ok) return field.error;
    if (field.values[0]) root.value.set(key, field.values[0]);
  }
  for (const [name, type] of [["Item", "minecraft:item"], ["SelectedItem", "minecraft:player"]] as const) {
    const item = pattern.value.get(name);
    if (item?.type !== "compound" || entity.type !== type) continue;
    const stack = nbt.compound({});
    // A serialized stack always has a count. Use it also to check Item:{}.
    for (const key of item.value.size ? item.value.keys() : ["count"]) {
      const field = matchVirtualEntityPath(host, entity, [{kind: "key", key: name}, {kind: "key", key}]);
      if (!field.ok) return field.error;
      if (field.values[0]) stack.value.set(key, field.values[0]);
    }
    if (stack.value.size) root.value.set(name, stack);
  }
  return matchesNbt(root, pattern);
}
