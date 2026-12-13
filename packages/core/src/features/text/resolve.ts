// Java resolves the scores and selectors of a display's text when its NBT is loaded, and stores the result (#890).
import { readSelector } from "../../command/arguments.ts";
import { CommandSyntaxError, StringReader } from "../../command/reader.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";
import type { RuntimeState } from "../../runtime/command.ts";
import { entityTarget, findEntity, scoreHolder, selectRuntimeEntities, type ExecutionContext, type RuntimeEntity } from "../../runtime/context.ts";
import { componentChildren, componentList, componentStyle, normalizeComponent, unwrapElement, withChildren } from "./component.ts";

/** Java logs the failure and keeps the previous text. */
export class UnresolvableText extends Error {}

type Target = NonNullable<ReturnType<typeof entityTarget>>;
export interface TextSource {
  /** The display does not exist yet: its own scores are unset, and its name cannot be read. */
  summoning?: boolean;
  select(target: Target): readonly RuntimeEntity[];
  score(holder: string | RuntimeEntity, objective: string): number | undefined;
  /** The name Java shows for an entity, and its Java UUID when the host holds one. */
  name(entity: RuntimeEntity): {name: NbtTag; uuid?: readonly number[]};
}

function selectorTarget(source: string, field: string): Target {
  const reader = new StringReader(source);
  let selector;
  try {
    selector = readSelector(reader);
  } catch (error) {
    if (error instanceof CommandSyntaxError) throw new UnresolvableText(error.message);
    throw error;
  }
  if (reader.canRead()) throw new UnresolvableText("trailing data after a selector");
  const target = entityTarget({kind: "selector", selector});
  if (!target) throw Error(`${field}: the selector ${source} is not supported`);
  return target;
}

const stringOf = (tag: NbtTag | undefined) => tag?.type === "string" ? tag.value : "";

function uuidString(uuid: readonly number[]): string {
  const hex = uuid.map(part => (part >>> 0).toString(16).padStart(8, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

function entityName(entity: RuntimeEntity, source: TextSource): NbtTag {
  const {name, uuid} = source.name(entity);
  if (!uuid) return name;
  const styled = name.type === "compound" ? new Map(name.value) : new Map([["text", name]]);
  styled.set("insertion", nbt.string(uuidString(uuid)));
  styled.set("hover_event", nbt.compound({
    action: nbt.string("show_entity"), id: nbt.string(entity.type), uuid: {type: "intArray", value: Int32Array.from(uuid)}, name,
  }));
  return nbt.compound(styled);
}

/**
 * Replace contents through a component, its children and its translation arguments. `content` returns what a component
 * shows, or undefined to keep its own content; `resolve` maps a component it refers to, such as a separator.
 */
export function mapComponent(tag: NbtTag, content: (component: NbtCompound, resolve: (part: NbtTag) => NbtTag) => NbtTag | undefined): NbtTag {
  if (tag.type !== "compound") return tag;
  const resolve = (part: NbtTag) => mapComponent(normalizeComponent(unwrapElement(part)), content);
  const children = componentChildren(tag).map(resolve);
  const shown = content(tag, resolve);
  if (!shown) {
    const own = new Map(tag.value), args = own.get("with");
    if (args?.type === "list") own.set("with", componentList(args.value.map(resolve)));
    return withChildren(nbt.compound(own), children);
  }
  // The component's own style wins over the style of what it resolved to.
  const merged = new Map([...(shown.type === "compound" ? shown.value : new Map([["text", shown]])), ...componentStyle(tag)]);
  return normalizeComponent(withChildren(nbt.compound(merged), [...componentChildren(shown), ...children]));
}

/** Replace the scores and selectors of a decoded component. Throws `UnresolvableText` where Java gives up. */
export const resolveComponent = (tag: NbtTag, source: TextSource): NbtTag => mapComponent(tag, (component, resolve) => resolvedContent(component, source, resolve));

function resolvedContent(tag: NbtCompound, source: TextSource, resolve: (part: NbtTag) => NbtTag): NbtTag | undefined {
  const score = tag.value.get("score"), selector = tag.value.get("selector");
  if (score?.type === "compound" && !tag.value.has("text") && !tag.value.has("translate")) {
    const name = stringOf(score.value.get("name"));
    let holder: string | RuntimeEntity | undefined = name;
    if (name.startsWith("@") || name === "*") {
      const found = source.select(selectorTarget(name === "*" ? "@s" : name, "text.score"));
      if (found.length > 1) throw new UnresolvableText("only one entity is allowed");
      holder = found[0];
    }
    const value = holder === undefined ? undefined : source.score(holder, stringOf(score.value.get("objective")));
    return nbt.string(value === undefined ? "" : String(value));
  }
  if (selector && !tag.value.has("text") && !tag.value.has("translate")) {
    const target = selectorTarget(stringOf(selector), "text.selector");
    if (source.summoning && target.kind === "selector" && target.selector.variable === "s") throw Error("text.selector: @s is not supported in the text of a summoned display");
    const names = source.select(target).map(entity => entityName(entity, source));
    const separator = tag.value.get("separator");
    const between = separator ? resolve(separator) : nbt.compound({color: nbt.string("gray"), text: nbt.string(", ")});
    return names.length === 1 ? names[0]! : withChildren(nbt.string(""), names.flatMap((name, index) => index ? [between, name] : [name]));
  }
}

/** Read scores and entities from the runtime. `executor` is the display itself, absent while it is being summoned. */
export function runtimeTextSource(state: RuntimeState, context: Pick<ExecutionContext, "position" | "dimension" | "executor">): TextSource {
  const {host} = state;
  const full: ExecutionContext = {rotation: [0, 0], anchor: "feet", ...context};
  return {
    summoning: context.executor === undefined,
    select(target) {
      const found = selectRuntimeEntities(state, full, target);
      if (!Array.isArray(found)) throw Error(`text: ${found.error}`);
      return found;
    },
    score: (holder, objective) => state.scores.get(typeof holder === "string" ? holder : scoreHolder(holder), objective),
    name(entity) {
      const uuid = host?.entityUuid?.(entity.id);
      const custom = entity.type === "minecraft:player" ? undefined : host?.readEntityField?.(entity.id, "CustomName");
      const name = entity.type === "minecraft:player" ? nbt.string(entity.name ?? "")
        : custom && "value" in custom && custom.value ? custom.value
          : nbt.compound({translate: nbt.string(`entity.${entity.type.replace(":", ".")}`)});
      return {name, ...(uuid && {uuid})};
    },
  };
}

/** For lines judged before they run: every supported score and selector resolves to some text. */
export const anyTextSource: TextSource = {select: () => [], score: () => 0, name: () => ({name: nbt.string("")})};

export const displayTextSource = (state: RuntimeState, id: string): TextSource | undefined => {
  const entity = findEntity(state.host, id);
  return entity && runtimeTextSource(state, {position: entity.position, dimension: entity.dimension, executor: id});
};
