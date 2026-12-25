import { deserializeStorage, serializeStorage } from "../../command/ir-codec.ts";
import { nbt, type NbtCompound, type NbtTag } from "../../nbt/nbt.ts";

// Java components of a stackable item, kept in its lore (#981). Bedrock refuses dynamic properties on stackable items
// and stacks only items with equal lore. Saved in worlds: docs/runtime-architecture.md. Measured in
// docs/findings/04-Script-API/966-stackable-item-data.md.

/** The dynamic property with the Java components of an item that does not stack. */
export const itemComponentsProperty = "je2be:item_components";

/** The parts of a Script API `RawMessage` that lore can have. */
export interface RawLore { rawtext?: RawLore[]; text?: string; translate?: string; with?: string[] | RawLore }

/** A translation key without placeholders, so that the client does not print the arguments, which hold the data. */
const carrier = "§r";
/**
 * Bedrock measures a raw line by its JSON text with a line end, and refuses more than 1,000 characters or 100 lines. It puts
 * every line into a `rawtext` first, also one that is a `rawtext` already (measured on BDS 1.26.71.1, #1468).
 */
const lineLimit = 1000, lineCount = 100;

const length = (parts: RawLore[]) => JSON.stringify({rawtext: [{rawtext: parts}]}).length + 1;
const hidden = (data: string): RawLore => ({translate: carrier, with: [data]});
const parts = (line: RawLore): RawLore[] => line.rawtext ?? [line];

function hiddenText(part: RawLore): string | undefined {
  if (part.translate !== carrier || !part.with) return;
  return Array.isArray(part.with) ? part.with.join("") : (part.with.rawtext ?? []).map(({text}) => text ?? "").join("");
}

/** Equal data must give equal text, or Bedrock would not stack the items. Java ignores the order of keys. */
function sorted(tag: NbtTag): NbtTag {
  if (tag.type === "compound") {
    return nbt.compound(Object.fromEntries([...tag.value].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => [key, sorted(value)])));
  }
  return tag.type === "list" ? {...tag, value: tag.value.map(sorted)} as NbtTag : tag;
}

/** Splits the lore into the lines the map wrote and the stored components. */
export function splitLore(lore: readonly RawLore[]): {lines: (RawLore | string)[]; components: NbtCompound} {
  const lines: (RawLore | string)[] = [];
  let data = "";
  for (const line of lore) {
    const all = parts(line), visible = all.filter(part => hiddenText(part) === undefined);
    for (const part of all) data += hiddenText(part) ?? "";
    // A line that only holds data was added for it.
    if (all.length && !visible.length) continue;
    const [only] = visible;
    lines.push(visible.length === 1 && only?.text !== undefined ? only.text : visible.length === all.length ? line : {rawtext: visible});
  }
  return {lines, components: data ? deserializeStorage(data) : nbt.compound({})};
}

/** The lore with the components behind its last line. What does not fit there goes to further lines. */
export function joinLore(lines: readonly (RawLore | string)[], components: NbtCompound): (RawLore | string)[] {
  if (!components.value.size) return [...lines];
  const result = [...lines], last = result.at(-1);
  let line = last === undefined ? [] : typeof last === "string" ? [{text: last}] : parts(last);
  let chunk = "", room = lineLimit - length([...line, hidden("")]);
  const flush = () => {
    if (!chunk) return;
    if (line.length) result.pop();
    result.push({rawtext: [...line, hidden(chunk)]});
  };
  for (const char of serializeStorage(sorted(components) as NbtCompound)) {
    const size = JSON.stringify(char).length - 2;
    if (size > room) {
      flush();
      line = [];
      chunk = "";
      room = lineLimit - length([hidden("")]);
    }
    chunk += char;
    room -= size;
  }
  flush();
  if (result.length > lineCount) {
    throw Error(`unsupported item data: the lore and the custom data need ${result.length} lines, more than Bedrock's ${lineCount}`);
  }
  return result;
}

/** A lore line as the item NBT of a world holds it (poc/terrain-converter/container-items.servers.test.ts). */
export const savedLoreLine = (line: RawLore | string): string => typeof line === "string" ? line : JSON.stringify({rawtext: [line]}) + "\n";
