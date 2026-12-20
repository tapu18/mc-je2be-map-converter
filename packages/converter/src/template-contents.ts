// Entities and block entity data of a structure template, for LOAD structure blocks (#1067).
import {
  child, componentStackSpec, paintingSize, containerId, isItemLoss, lecternBlockEntity, legacyDisplayItem, literalItemsRejection, nbt, nbtItemBlocks, serializeStorage, textFormatFor,
  type ItemMapping, type Losses, type MappingLookup, type NbtCompound, type NbtTag, type PaintingFacing, type StackSpec, type TemplateContainer, type TemplateContents, type TemplatePainting,
} from "@je2be/core";
import { savedLock } from "./container-locks.ts";
import { entityCollector } from "./placed-entities.ts";
import { bedrockContainerTables } from "./saved-blocks.ts";

/** `lost`: a gimmick can depend on it. `approximated`: the look or a detail differs. */
export interface ContentIssue { kind: "lost" | "approximated"; reason: string; /** About an entity, which a LOAD block can ignore. */ entity?: true }
export interface TemplateBlock { pos: [number, number, number]; name: string; states: Record<string, string>; nbt?: NbtCompound | undefined }

const list = (tag: NbtTag | undefined): NbtTag[] => tag?.type === "list" ? tag.value : [];
const string = (tag: NbtTag | undefined): string | undefined => tag?.type === "string" ? tag.value : undefined;
const namespaced = (id: string): string => id.includes(":") ? id : "minecraft:" + id;
function hasValue(tag: NbtTag): boolean {
  if (tag.type === "compound") return tag.value.size > 0;
  if (tag.type === "list" || tag.type === "string") return tag.value.length > 0;
  return tag.type.endsWith("Array") || Number(tag.value) !== 0;
}

/** Keys without an effect after a load. Bedrock computes them again, or they only count the time of a running action. */
const ignored = new Set(["id", "x", "y", "z", "keepPacked", "LootTableSeed", "TransferCooldown", "last_interacted_slot", "OutputSignal", "Age", "CookingTimes", "CookingTotalTimes", "cooking_total_time", "lit_total_time", "CookTimeTotal"]);
/** Keys that change the look or a detail. Any other key can carry what a gimmick needs. */
const details = new Set(["CustomName", "components", "patterns", "Patterns", "sherds", "align_items_to_bottom", "cooking_time_spent", "lit_time_remaining", "BurnTime", "CookTime", "RecipesUsed", "bees", "Bees",
  "flower_pos", "is_waxed", "profile", "note_block_sound", "custom_name", "ExactTeleport"]);
/** The Bedrock block entity of each Java block that keeps a loot table. */
const lootEntities: [RegExp, string][] = [
  [/^minecraft:(?:trapped_|(?:[a-z]+_)*copper_)?chest$/, "Chest"], [/shulker_box$/, "ShulkerBox"], [/^minecraft:barrel$/, "Barrel"], [/^minecraft:hopper$/, "Hopper"],
  [/^minecraft:dispenser$/, "Dispenser"], [/^minecraft:dropper$/, "Dropper"], [/^minecraft:decorated_pot$/, "DecoratedPot"],
];

/** Text that a sign shows or runs. Java saves the empty lines of every sign. */
function signHasText(side: NbtTag | undefined): boolean {
  return ["messages", "filtered_messages"].flatMap(key => list(child(side, key))).some(line => {
    const text = line.type === "compound" && line.value.size === 1 ? line.value.get("") ?? line.value.get("text") ?? line : line;
    return text.type !== "string" || !["", '""', '{"text":""}'].includes(text.value);
  });
}

/** Keys of a painting that the load sets again or that have no effect on a painting at rest. */
const paintingKeys = new Set(["id", "Pos", "Rotation", "Motion", "UUID", "block_pos", "TileX", "TileY", "TileZ", "facing", "Facing", "variant", "Motive", "Tags",
  "Air", "Fire", "fall_distance", "FallDistance", "OnGround", "PortalCooldown"]);

/** Collects the contents of one template. Every reason is listed once with the number of places. */
export class TemplateContentReader {
  private readonly counts = new Map<string, {issue: ContentIssue; count: number}>();
  private readonly containers: TemplateContainer[] = [];
  private readonly paintings: TemplatePainting[] = [];
  private readonly entities: ReturnType<typeof entityCollector>;
  private readonly json: boolean;
  private readonly mappings: MappingLookup;

  constructor(mappings: MappingLookup, items: readonly ItemMapping[], dataVersion: number | undefined) {
    this.mappings = mappings;
    this.json = textFormatFor(dataVersion) === "json";
    this.entities = entityCollector(dataVersion, items, mappings, true);
  }

  private report(kind: ContentIssue["kind"], reason: string, entity?: true): void {
    const known = this.counts.get(kind + reason);
    if (known) known.count++;
    else this.counts.set(kind + reason, {issue: {kind, reason, ...(entity && {entity})}, count: 1});
  }

  entity(entry: NbtTag): void {
    const payload = child(entry, "nbt"), pos = child(entry, "pos");
    if (payload?.type !== "compound" || pos?.type !== "list") { this.report("lost", "読み取れないエンティティ", true); return; }
    if (string(child(payload, "id"))?.replace(/^minecraft:/, "") === "painting") { this.painting(payload, pos); return; }
    // Java gives every loaded entity a new UUID and takes the position from the template.
    const value = new Map([...payload.value, ["Pos", pos] as const]);
    for (const key of ["UUID", "UUIDMost", "UUIDLeast"]) value.delete(key);
    this.entities.collect(nbt.compound(value), "minecraft:overworld");
  }

  /** Java moves the painting to the template's position and keeps its variant, facing and tags (#1181). */
  private painting(payload: NbtCompound, pos: NbtTag): void {
    const [x, y, z] = list(pos).map(tag => Number(tag.value));
    // Java 1.21 renamed Motive and Facing. A variant of a data pack is a compound or a name outside the vanilla table.
    const variant = string(child(payload, "variant") ?? child(payload, "Motive")), facing = Number(child(payload, "facing")?.value ?? child(payload, "Facing")?.value ?? 0);
    if (x === undefined || y === undefined || z === undefined || ![x, y, z].every(Number.isFinite)) { this.report("lost", "minecraft:painting: 位置を読み取れない", true); return; }
    if (!variant || !paintingSize(variant)) { this.report("lost", `minecraft:painting: BE にない絵柄 ${variant ?? "(データパックの定義)"}`, true); return; }
    if (![0, 1, 2, 3].includes(facing)) { this.report("lost", "minecraft:painting: 壁の向きを読み取れない", true); return; }
    const tags = list(child(payload, "Tags")).flatMap(tag => tag.type === "string" && tag.value.length > 0 && tag.value.length < 256 ? [tag.value] : []);
    if (tags.length !== list(child(payload, "Tags")).length) this.report("approximated", "minecraft:painting の Tags: 空または長すぎるタグを省略", true);
    for (const [key, value] of payload.value) {
      if (paintingKeys.has(key) || !hasValue(value)) continue;
      // The runtime keeps Invulnerable only for entities with health, whose damage it can cancel.
      if (key === "Invulnerable") this.report("approximated", "minecraft:painting の Invulnerable: BE の絵画は体力を持たず、壊されるのを止められない", true);
      else this.report(key === "CustomName" ? "approximated" : "lost", `minecraft:painting の ${key}`, true);
    }
    const namespaced = variant.includes(":") ? variant : "minecraft:" + variant;
    this.paintings.push({pos: [x, y, z], variant: namespaced, facing: facing as PaintingFacing, tags});
  }

  /** The Bedrock block entity to put in the `.mcstructure`. The rest of the data is kept for the runtime. */
  block({pos, name, states, nbt: data = nbt.compound({})}: TemplateBlock): NbtCompound | undefined {
    const block = name.replace(/^minecraft:/, ""), done = new Set<string>();
    let saved: NbtCompound | undefined;
    if (containerId.test(name)) {
      this.container(pos, name, states, data);
      for (const key of ["Items", "LootTable", "lock", "Lock"]) done.add(key);
      saved = this.lootEntity(name, data);
    } else if (name === "minecraft:lectern") {
      saved = this.lectern(data);
      for (const key of ["Book", "Page"]) done.add(key);
    } else if (name === "minecraft:decorated_pot") {
      saved = this.pot(name, data);
      for (const key of ["item", "LootTable"]) done.add(key);
    } else if (/_sign$/.test(name)) {
      if (["front_text", "back_text"].some(side => signHasText(child(data, side)))) this.report("lost", `${block} の文字とクリック操作`);
      for (const key of ["front_text", "back_text"]) done.add(key);
    } else if (/_bed$/.test(name)) this.report("approximated", "ベッドの色");
    for (const [key, value] of data.value) {
      if (done.has(key) || ignored.has(key) || !hasValue(value)) continue;
      this.report(details.has(key) ? "approximated" : "lost", `${block} の ${key}`);
    }
    return saved;
  }

  private container(pos: TemplateContainer["pos"], name: string, states: Record<string, string>, data: NbtCompound): void {
    const block = name.replace(/^minecraft:/, ""), container: TemplateContainer = {pos};
    const lock = savedLock(data, this.json, this.mappings, () => ({name, properties: states}));
    if (lock && "reason" in lock) this.report("lost", `${block} の鍵: ${lock.reason}`);
    else if (lock) container.lock = lock;
    const table = string(child(data, "LootTable")), stacks = list(child(data, "Items"));
    if (states.type && states.type !== "single") {
      // Which half Bedrock puts first is unknown (#889).
      if (table || stacks.length) this.report("lost", `大きな ${block} の中身`);
      if (container.lock) this.containers.push(container);
      return;
    }
    if (table) container.table = namespaced(table);
    else {
      const items = nbt.compound({Items: nbt.list("compound", stacks.flatMap(stack => this.stack(stack, block) ?? []))});
      container.items = serializeStorage(items);
      if (this.json) container.json = true;
      const blocks = nbtItemBlocks(items, this.mappings);
      if (blocks) container.bedrockBlocks = blocks;
    }
    this.containers.push(container);
  }

  /** A stack with item components, or undefined when the runtime cannot make it. */
  private stack(tag: NbtTag, block: string): NbtCompound | undefined {
    const stack = child(legacyDisplayItem(nbt.compound({item: tag})), "item"), id = string(child(stack, "id"));
    if (stack?.type !== "compound" || !id) { this.report("lost", `${block} の読み取れないアイテム`); return; }
    const losses: Losses = {looks: [], effects: []};
    const rejected = literalItemsRejection(nbt.list("compound", [stack]), this.mappings, this.json, losses);
    if (rejected) { this.report("lost", `${block} の中の ${id}: ${rejected}`); return; }
    for (const look of losses.looks) this.report("approximated", `${block} の中の ${id}: ${look}`);
    for (const effect of losses.effects) this.report(isItemLoss(effect) ? "approximated" : "lost", `${block} の中の ${id}: ${effect}`);
    return stack;
  }

  private spec(tag: NbtCompound, block: string): StackSpec | undefined {
    const stack = this.stack(tag, block), components = child(stack, "components");
    if (!stack) return;
    const spec = componentStackSpec(namespaced(string(child(stack, "id"))!), components?.type === "compound" ? components : nbt.compound({}), this.json, () => undefined);
    return typeof spec === "string" ? undefined : spec;
  }

  private lectern(data: NbtCompound): NbtCompound | undefined {
    const tag = child(data, "Book");
    if (tag?.type !== "compound") return;
    const book = this.spec(tag, "lectern")?.book;
    if (!book?.pages.length) { this.report("lost", "lectern の Book"); return; }
    const written = list(child(child(child(tag, "components"), "minecraft:written_book_content"), "pages")).length;
    const page = Number(child(data, "Page")?.value ?? 0);
    if (page && written !== book.pages.length) this.report("approximated", "lectern の開いたページ");
    return lecternBlockEntity({...book, generation: 0, page: Math.max(0, Math.min(page, book.pages.length - 1))});
  }

  private pot(name: string, data: NbtCompound): NbtCompound | undefined {
    const tag = child(data, "item");
    if (tag?.type !== "compound") {
      const saved = this.lootEntity(name, data), table = string(child(data, "LootTable"));
      if (table && !saved) this.report("lost", `decorated_pot の LootTable: ${table}`);
      return saved;
    }
    const spec = this.spec(tag, "decorated_pot"), id = spec && this.mappings.scriptItem(spec.id);
    if (!spec || !id) return;
    // A block entity holds no data of the pack, and the runtime cannot write into a pot.
    const {id: _id, amount: _amount, name: custom, lore, damage, ...rest} = spec;
    for (const key of Object.keys(rest)) this.report("lost", `decorated_pot の中の ${spec.id} の ${key}`);
    const amount = Number(child(tag, "count")?.value ?? child(tag, "Count")?.value ?? 1);
    const display = {...(custom !== undefined && {Name: nbt.string(custom)}), ...(lore?.length && {Lore: nbt.list("string", lore.map(nbt.string))})};
    const extra = {...(Object.keys(display).length && {display: nbt.compound(display)}), ...(damage && {Damage: nbt.int(damage)})};
    return nbt.compound({id: nbt.string("DecoratedPot"), item: nbt.compound({
      Name: nbt.string(id), Count: nbt.byte(amount), Damage: nbt.short(0), WasPickedUp: nbt.byte(0),
      ...(Object.keys(extra).length && {tag: nbt.compound(extra)}),
    })});
  }

  /** Bedrock rolls its own tables by itself, when the container is opened. */
  private lootEntity(name: string, data: NbtCompound): NbtCompound | undefined {
    const table = string(child(data, "LootTable")), id = lootEntities.find(([pattern]) => pattern.test(name))?.[1];
    if (!table || !id || !bedrockContainerTables.has(namespaced(table))) return;
    return nbt.compound({id: nbt.string(id), LootTable: nbt.string(`loot_tables/${namespaced(table).slice("minecraft:".length)}.json`), LootTableSeed: nbt.int(0)});
  }

  result(): {contents: TemplateContents; issues: ContentIssue[]} {
    const {entities, report} = this.entities.result();
    for (const {type, field, reason} of report.skipped) this.report("lost", field === "type" ? `${type}: ${reason}` : `${type} の ${field}: ${reason}`, true);
    for (const {type, field, reason} of report.fields) this.report("approximated", `${type} の ${field}: ${reason}`, true);
    return {
      contents: {
        entities: entities.map(({dimension: _dimension, uuid: _uuid, scores: _scores, ...entity}) => entity), containers: this.containers,
        ...(this.paintings.length && {paintings: this.paintings}),
      },
      issues: [...this.counts.values()].map(({issue, count}) => ({...issue, reason: `${issue.reason}（${count} 件）`})),
    };
  }
}
