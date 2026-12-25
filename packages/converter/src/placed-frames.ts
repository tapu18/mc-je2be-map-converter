// Saved item frames (#1416). Chunker writes them as blocks, which have no tags. The runtime puts the entity of a summoned frame
// (#1222) into the block, so that commands select the frame and read the whole item.
import {
  bannerData, child, componentStackSpec, legacyParts, nbt, prepareEntityInitialState, selectsUntaggedFrames, serializeStorage, textFormatFor,
  type MappingLookup, type NbtCompound, type NbtTag, type PlacedEntity, type SavedFrame, type StackSpec,
} from "@je2be/core";
import { visitSerializedCommands } from "./serialized-commands.ts";

/** `issues` count only when the frame gets its entity. */
export interface SavedFrameEntity { entity: PlacedEntity; issues: { type: string; dimension: string; uuid?: string; pos?: PlacedEntity["pos"]; field: string; reason: string }[] }

const list = (tag: NbtTag | undefined): NbtTag[] => tag?.type === "list" ? tag.value : [];
const namespaced = (id: string): string => id.includes(":") ? id : "minecraft:" + id;

/** The item as conditions read it. What the converted item loses is in the report of placed items; what no stack holds is left out here. */
function frameItem(tag: NbtTag | undefined, dataVersion: number | undefined, bedrockId: (id: string) => string | undefined, blocks: MappingLookup | undefined): SavedFrame["item"] | string {
  const id = child(tag, "id");
  if (id?.type !== "string" || namespaced(id.value) === "minecraft:air") return undefined;
  const java = namespaced(id.value), old = child(tag, "tag"), saved = child(tag, "components");
  const components = nbt.compound(new Map(saved?.type === "compound" ? saved.value : []));
  if (old?.type === "compound") {
    const { data, book, components: parts } = legacyParts(old, java);
    if (data) components.value.set("minecraft:custom_data", data);
    if (book) components.value.set("minecraft:written_book_content", book);
    for (const [key, value] of parts) components.value.set(key, value);
  }
  // The conversion of an old tag also parses its JSON texts.
  const json = old === undefined && textFormatFor(dataVersion) === "json";
  const read = (part: NbtCompound) => componentStackSpec(java, part, json, id => blocks?.placementRows(id).map(row => row.bedrock.id));
  const spec = read(nbt.compound(new Map([...components.value].filter(([key, value]) => typeof read(nbt.compound({ [key]: value })) !== "string"))));
  if (typeof spec === "string") return spec;
  const { customData, compared, ...rest }: StackSpec = spec;
  // The runtime makes a banner from its Java ID, as its colors share one Bedrock ID (#1468).
  const bedrock = bannerData(java) !== undefined ? java : bedrockId(rest.book ? "minecraft:writable_book" : java);
  if (!bedrock) return `額縁の中の ${java} を Script API で一意に扱える BE のアイテム ID がない`;
  const kept = new Map([...compared?.value ?? [], ...(customData ? [["minecraft:custom_data", customData] as const] : [])]);
  return { ...rest, id: bedrock, ...(kept.size && { components: serializeStorage(nbt.compound(kept)) }) };
}

/** The entity of a saved frame. Undefined when its direction cannot be read. */
export function savedFrame(source: NbtCompound, type: string, dimension: string, pos: PlacedEntity["pos"], uuid: string | undefined, dataVersion: number | undefined,
  bedrockId: (id: string) => string | undefined, blocks: MappingLookup | undefined): { entity: PlacedEntity; issues: [field: string, reason: string][] } | undefined {
  const facing = Number(child(source, "Facing")?.value ?? 0), turned = (Number(child(source, "ItemRotation")?.value ?? 0) % 8 + 8) % 8, issues: [string, string][] = [];
  if (![0, 1, 2, 3, 4, 5].includes(facing)) return undefined;
  const tags = list(child(source, "Tags")).flatMap(tag => {
    if (tag.type === "string" && tag.value.length > 0 && tag.value.length < 256) return [tag.value];
    issues.push(["Tags", "空または長すぎるタグを省略"]);
    return [];
  });
  const name = child(source, "CustomName"), { state, issues: problems } = prepareEntityInitialState(type, nbt.compound(name ? { CustomName: name } : {}), textFormatFor(dataVersion));
  for (const { field, reason } of problems) issues.push([field, reason]);
  const item = frameItem(child(source, "Item"), dataVersion, bedrockId, blocks);
  if (typeof item === "string") issues.push(["Item", item]);
  return {
    entity: {
      type: `je2be:${type.replace("minecraft:", "")}`, dimension, pos, rot: { x: 0, y: 0 }, ...(uuid && { uuid }), tags, persistent: true, equipment: [], scores: [],
      ...(state.name && { initialState: { name: state.name } }), savedFrame: { facing, ...(turned && { turned }), ...(typeof item === "object" && { item }) },
    }, issues,
  };
}

/** Whether a command selects frames without naming a tag. `sources` are the texts of the command blocks. */
export function selectsAllFrames(commands: unknown, sources: readonly string[]): boolean {
  if (sources.some(source => /type\s*=\s*"?(?:minecraft:)?(?:glow_)?item_frame/.test(source))) return true;
  let found = false;
  visitSerializedCommands(commands, serialized => !found && serialized.includes("item_frame"), (_command, _macro, ir) => { found ||= selectsUntaggedFrames(ir); });
  return found;
}
