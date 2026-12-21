// Entities and block entity data of a structure template, for LOAD structure blocks (#1067).
import {
  child, componentStackSpec, displayModel, paintingSize, containerId, isItemLoss, lecternBlockEntity, legacyDisplayItem, legacyDisplayModelData, literalItemsRejection, nbt, nbtItemBlocks, prepareDisplay, serializeStorage, textFormatFor,
  type ItemMapping, type Losses, type MappingLookup, type NbtCompound, type NbtTag, type PaintingFacing, type StackSpec, type StructureSpec, type TemplateContainer, type TemplateContents, type TemplateEntity, type TemplatePainting,
} from "@je2be/core";
import { savedLock } from "./container-locks.ts";
import { isSingleStack, planItem, restoreItem } from "./item-restore.ts";
import { entityCollector } from "./placed-entities.ts";
import { bedrockContainerTables } from "./saved-blocks.ts";

/** `lost`: a gimmick can depend on it. `approximated`: the look or a detail differs. */
export interface ContentIssue { kind: "lost" | "approximated"; reason: string; /** About an entity, which a LOAD block can ignore. */ entity?: true }
export interface TemplateBlock { pos: [number, number, number]; name: string; states: Record<string, string>; nbt?: NbtCompound | undefined }
/** An item frame of a template, which Bedrock keeps as a block (#1196). `rotation` is Java's `ItemRotation`, 0 to 7. */
export interface TemplateFrame { pos: [number, number, number]; glow: boolean; facing: number; rotation: number; dropChance: number; item?: NbtCompound }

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

/** Keys of a frame that the load sets again, that Bedrock's frame block keeps, or that have no effect on a frame at rest. */
const frameKeys = new Set(["id", "Pos", "Rotation", "Motion", "UUID", "block_pos", "TileX", "TileY", "TileZ", "Facing", "ItemRotation", "Item", "ItemDropChance",
  "Air", "Fire", "fall_distance", "FallDistance", "OnGround", "PortalCooldown"]);
/** Saved values of a frame that Bedrock's frame block has no place for. They change the look or what players can do. */
const frameLooks: Record<string, string> = {
  Invisible: "BE の額縁は見えなくできない", Fixed: "BE の額縁は固定できず、プレイヤーが壊したりアイテムを回したりできる",
  Tags: "BE の額縁はブロックでタグを持たず、tag= で選べない", CustomName: "BE の額縁は名前を持たない", Invulnerable: "BE の額縁は壊されるのを止められない",
};
/** Yaw and pitch of a frame by `Facing`, as Java saves them. */
const frameAngles: readonly [yaw: number, pitch: number][] = [[0, 90], [0, -90], [180, 0], [0, 0], [90, 0], [-90, 0]];
const airs = new Set(["minecraft:air", "minecraft:cave_air", "minecraft:void_air"]);

/** The frame block of a template. Bedrock saves `ItemRotation` in degrees and turns it the other way when it mirrors. */
export function frameBlock({pos, glow, facing, rotation, dropChance, item}: TemplateFrame, mirrored: boolean): StructureSpec["blocks"][number] {
  return {
    pos, name: glow ? "minecraft:glow_frame" : "minecraft:frame", states: {facing_direction: facing, item_frame_map_bit: false, item_frame_photo_bit: false},
    blockEntity: nbt.compound({
      id: nbt.string(glow ? "GlowItemFrame" : "ItemFrame"), ItemDropChance: nbt.float(dropChance),
      ...(item && {Item: item, ItemRotation: nbt.float((mirrored ? -rotation : rotation) * 45)}),
    }),
  };
}

/** Collects the contents of one template. Every reason is listed once with the number of places. */
export class TemplateContentReader {
  private readonly counts = new Map<string, {issue: ContentIssue; count: number}>();
  private readonly containers: TemplateContainer[] = [];
  private readonly paintings: TemplatePainting[] = [];
  private readonly frames: {frame: TemplateFrame; center: [number, number, number]; payload: NbtCompound}[] = [];
  private readonly frameDisplays: TemplateEntity[] = [];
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
    const type = string(child(payload, "id"))?.replace(/^minecraft:/, "");
    if (type === "painting") { this.painting(payload, pos); return; }
    if (type === "item_frame" || type === "glow_item_frame") { this.frame(payload, pos, type); return; }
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

  /** Java puts the frame into the block of its position; Bedrock keeps it as a block with the item (#1196). */
  private frame(payload: NbtCompound, pos: NbtTag, type: string): void {
    const label = "minecraft:" + type, [x, y, z] = list(pos).map(tag => Number(tag.value));
    if (x === undefined || y === undefined || z === undefined || ![x, y, z].every(Number.isFinite)) { this.report("lost", `${label}: 位置を読み取れない`, true); return; }
    const facing = Number(child(payload, "Facing")?.value ?? 0), rotation = Number(child(payload, "ItemRotation")?.value ?? 0);
    if (![0, 1, 2, 3, 4, 5].includes(facing)) { this.report("lost", `${label}: 向きを読み取れない`, true); return; }
    for (const [key, value] of payload.value) {
      if (!frameKeys.has(key) && !frameLooks[key] && hasValue(value)) this.report("lost", `${label} の ${key}`, true);
    }
    const chance = Number(child(payload, "ItemDropChance")?.value ?? 1);
    this.frames.push({center: [x, y, z], payload, frame: {pos: [Math.floor(x), Math.floor(y), Math.floor(z)], glow: type === "glow_item_frame", facing,
      rotation: (rotation % 8 + 8) % 8, dropChance: Number.isFinite(chance) ? chance : 1}});
  }

  /**
   * A display that shows the item of a frame whose block holds another block, which stays usable (#1203). It has the place and
   * the tags of the frame, so that commands select it as in Java. Undefined when no model shows the item.
   */
  private frameDisplay({frame: {facing, rotation}, center: [x, y, z], payload}: typeof this.frames[number], item: NbtCompound, label: string): TemplateEntity | undefined {
    const type = "minecraft:item_display", format = this.json ? "json" : "snbt", old = legacyDisplayModelData(legacyDisplayItem(nbt.compound({item})));
    const flat = displayModel(type, prepareDisplay(type, old, format)).model?.size[2] === 0;
    // A sprite stands upright, because the models do not follow the pitch.
    if (flat && facing < 2) return;
    // A plate as wide as a frame and thinner than the base of a lever, on the face that holds the frame. It looks the same from
    // both sides, so it needs no pitch, and the mirrored facing of Java does not matter.
    const thin = facing < 2 ? 1 : 2, scale = [0, 1, 2].map(axis => nbt.float(axis !== thin ? 0.75 : flat ? 1 : 0.125));
    const display = prepareDisplay(type, nbt.compound(new Map([...old.value, ["transformation", nbt.compound({
      translation: nbt.list("float", [0, 0, 0].map(nbt.float)), scale: nbt.list("float", scale),
      left_rotation: nbt.list("float", [0, 0, 0, 1].map(nbt.float)), right_rotation: nbt.list("float", [0, 0, 0, 1].map(nbt.float)),
    })]])), format);
    const {model, warnings} = displayModel(type, display);
    if (!model) return;
    for (const warning of warnings) this.report("approximated", `${label} の中のアイテム: ${warning}`, true);
    if (rotation % (flat ? 8 : 2)) this.report("approximated", `${label} の ItemRotation: 表示エンティティの板では回さない`, true);
    const tags = list(child(payload, "Tags")).flatMap(tag => tag.type === "string" && tag.value.length > 0 && tag.value.length < 256 ? [tag.value] : []);
    if (tags.length !== list(child(payload, "Tags")).length) this.report("approximated", `${label} の Tags: 空または長すぎるタグを省略`, true);
    const [yaw, pitch] = frameAngles[facing]!;
    return {type: "je2be:item_display", pos: {x, y, z}, rot: {x: pitch, y: yaw}, tags, persistent: true, equipment: [], displayNbt: serializeStorage(display), frame: true};
  }

  /** The Bedrock stack of a frame, with what `give` keeps of the components (#906). */
  private frameItem(tag: NbtCompound, label: string): NbtCompound | undefined {
    const stack = this.stack(tag, label, true), id = string(child(stack, "id"));
    if (!stack || !id) return;
    const bedrock = this.mappings.scriptItem(namespaced(id));
    if (!bedrock) { this.report("lost", `${label} の中の ${id}: BE で一意に扱えるアイテム ID がない`, true); return; }
    const components = child(stack, "components");
    const spec = componentStackSpec(namespaced(id), components?.type === "compound" ? components : nbt.compound({}), this.json, () => undefined);
    if (typeof spec === "string") { this.report("lost", `${label} の中の ${id}: ${spec}`, true); return; }
    const {id: _id, amount: _amount, damage, name: _name, lore: _lore, unbreakable: _unbreakable, canBreak: _canBreak, canPlaceOn: _canPlaceOn, customData: _data, compared: _compared, ...rest} = spec;
    for (const key of Object.keys(rest)) this.report("lost", `${label} の中の ${id} の ${key}: 構造物の額縁では復元しない`, true);
    const {components: kept, ...restore} = planItem(stack, id, this.json, this.mappings).restore;
    // The runtime keeps the components of a stack of one item in a dynamic property of the pack, whose module is not known yet.
    if (kept && isSingleStack(bedrock)) this.report("lost", `${label} の中の ${id}: 1 個しか重ねられないアイテムの成分（custom_data など）は構造物の額縁では復元しない`, true);
    // A frame holds one item.
    const item = nbt.compound({Name: nbt.string(bedrock), Count: nbt.byte(1), Damage: nbt.short(0), WasPickedUp: nbt.byte(0), ...(damage && {tag: nbt.compound({Damage: nbt.int(damage)})})});
    restoreItem(item, kept && !isSingleStack(bedrock) ? {...restore, components: kept} : restore, "");
    return item;
  }

  /**
   * The frame blocks to put into the template at the places that `blocks` leaves empty or fills with air. Bedrock holds one
   * block in a place, so a display shows the item of a frame in the place of another block (#1203), and a second frame is reported.
   */
  frameBlocks(size: readonly number[], blocks: ReadonlyMap<string, string>): TemplateFrame[] {
    const placed = new Map<string, TemplateFrame>(), shown = new Set<string>();
    for (const source of this.frames) {
      const {frame, payload} = source, tag = child(payload, "Item"), item = tag?.type === "compound" && tag.value.size ? tag : undefined;
      const key = frame.pos.join(" "), block = blocks.get(key), label = frame.glow ? "minecraft:glow_item_frame" : "minecraft:item_frame";
      if (frame.pos.some((n, axis) => n < 0 || n >= size[axis]!)) this.report("lost", `${label}: 構造物の範囲の外にある`, true);
      else if (placed.has(key)) this.report("lost", `${label}: 1 ブロックに複数の額縁があり、BE では 1 個だけ置く`, true);
      else if (block && !airs.has(block)) {
        const place = `${key} ${frame.facing}`, display = item && !shown.has(place) ? this.frameDisplay(source, item, label) : undefined;
        if (shown.has(place)) this.report("lost", `${label}: 1 ブロックの同じ面に複数の額縁があり、BE では 1 個だけ表示する`, true);
        else if (!display) this.report("lost", `${label}: ${block} と同じブロックにあり、BE では置けない${item ? `。中の ${string(child(item, "id"))} は表示エンティティでも描けない` : ""}`, true);
        else {
          shown.add(place);
          this.frameDisplays.push(display);
          this.report("approximated", `${label}: ${block} と同じブロックにあり、中の ${string(child(item, "id"))} だけを表示エンティティの板で見せる。枠は出ず、type= で額縁として選べず、プレイヤーは中身を取れない`, true);
        }
      } else {
        for (const [field, look] of Object.entries(frameLooks)) {
          const value = child(payload, field);
          if (value && hasValue(value)) this.report("approximated", `${label} の ${field}: ${look}`, true);
        }
        const stack = item && this.frameItem(item, label);
        placed.set(key, stack ? {...frame, item: stack} : frame);
      }
    }
    return [...placed.values()];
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
  private stack(tag: NbtTag, block: string, entity?: true): NbtCompound | undefined {
    const stack = child(legacyDisplayItem(nbt.compound({item: tag})), "item"), id = string(child(stack, "id"));
    if (stack?.type !== "compound" || !id) { this.report("lost", `${block} の読み取れないアイテム`, entity); return; }
    const losses: Losses = {looks: [], effects: []};
    const rejected = literalItemsRejection(nbt.list("compound", [stack]), this.mappings, this.json, losses);
    if (rejected) { this.report("lost", `${block} の中の ${id}: ${rejected}`, entity); return; }
    for (const look of losses.looks) this.report("approximated", `${block} の中の ${id}: ${look}`, entity);
    for (const effect of losses.effects) this.report(isItemLoss(effect) ? "approximated" : "lost", `${block} の中の ${id}: ${effect}`, entity);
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
        entities: [...entities.map(({dimension: _dimension, uuid: _uuid, scores: _scores, ...entity}) => entity), ...this.frameDisplays], containers: this.containers,
        ...(this.paintings.length && {paintings: this.paintings}),
      },
      issues: [...this.counts.values()].map(({issue, count}) => ({...issue, reason: `${issue.reason}（${count} 件）`})),
    };
  }
}
