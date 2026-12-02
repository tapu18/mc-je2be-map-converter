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
      if (key === "OnGround") continue;
      if (key !== "Item") return `unsupported entity NBT: nbt= cannot read ${key}. Supported fields are Item.id, Item.count and OnGround`;
      if (tag.type !== "compound") continue;
      for (const name of tag.value.keys()) {
        if (name !== "id" && name !== "count") return `unsupported entity NBT: nbt= cannot read Item.${name}. The dropped stack projection exposes id and count`;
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
  if (pattern.value.has("OnGround")) {
    const field = matchVirtualEntityPath(host, entity, [{kind: "key", key: "OnGround"}]);
    if (!field.ok) return field.error;
    if (field.values[0]) root.value.set("OnGround", field.values[0]);
  }
  const item = pattern.value.get("Item");
  if (item?.type === "compound" && entity.type === "minecraft:item") {
    const stack = nbt.compound({});
    // A serialized stack always has a count. Use it also to check Item:{}.
    for (const key of item.value.size ? item.value.keys() : ["count"]) {
      const field = matchVirtualEntityPath(host, entity, [{kind: "key", key: "Item"}, {kind: "key", key}]);
      if (!field.ok) return field.error;
      if (field.values[0]) stack.value.set(key, field.values[0]);
    }
    if (stack.value.size) root.value.set("Item", stack);
  }
  return matchesNbt(root, pattern);
}
