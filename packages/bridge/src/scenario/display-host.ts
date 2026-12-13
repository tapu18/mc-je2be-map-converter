// An in-memory host holding display NBT, and the Java 1.20.4 commands both it and the real server run (#890).
import {
  executeCommand, nbt, normalizeCommandIR, prepareDisplay, RuntimeState, setIrTextFormat, toCommandIR,
  type CommandParser, type ExecutionHost, type NbtCompound, type NbtTag, type RuntimeEntity,
} from "@je2be/core";
import type { EntityField } from "@je2be/core/host";
import type { Scenario } from "./types.ts";

export interface Held { entity: RuntimeEntity; uuid?: [number, number, number, number]; display?: NbtCompound; fields: Map<EntityField, NbtTag> }

export function displayWorld() {
  const held = new Map<string, Held>();
  const add = (type: string, position: [number, number, number], initial: NbtCompound) => {
    const id = String(held.size + 1), tags = initial.value.get("Tags"), uuid = initial.value.get("UUID"), name = initial.value.get("CustomName");
    const entry: Held = {
      entity: {id, type, position, rotation: [0, 0], dimension: "minecraft:overworld", eyeHeight: 0, tags: tags?.type === "list" ? tags.value.map(tag => String(tag.value)) : []},
      fields: new Map(name ? [["CustomName", name]] : []),
    };
    if (uuid?.type === "intArray") entry.uuid = [...uuid.value] as [number, number, number, number];
    held.set(id, entry);
    return entry;
  };
  const host: ExecutionHost = {
    entities: () => [...held.values()].map(entry => entry.entity),
    readBlock: () => undefined,
    summonDisplay: (_dimension, position, type, initial, textFormat) => {
      const display = prepareDisplay(type, initial, textFormat);
      add(type, position, initial).display = display;
      return {success: true, result: 1};
    },
    entityUuid: id => held.get(id)?.uuid,
    readDisplayNbt: id => held.get(id)?.display,
    readEntityField: (id, key) => {
      const entry = held.get(id)!;
      const value = key === "Tags" ? nbt.list("string", entry.entity.tags.map(nbt.string)) : entry.display?.value.get(key) ?? entry.fields.get(key);
      return value ? {value} : {};
    },
    writeEntityFields: (id, update) => {
      const entry = held.get(id)!;
      if (update.display) entry.display = update.display;
      if (update.tags) entry.entity = {...entry.entity, tags: update.tags};
      if (update.name?.component) entry.fields.set("CustomName", update.name.component);
      return {success: true, result: 1};
    },
    writeEntityTransform: (id, {rotation}) => {
      const entry = held.get(id)!;
      if (rotation) entry.entity = {...entry.entity, rotation};
      return {success: true, result: 1};
    },
    runNative: (command) => {
      const [targets, , tag] = command.nodes;
      if (command.name !== "tag" || targets?.value?.kind !== "selector") return {success: false, error: "not delegated here"};
      return {success: true, result: tag ? 1 : 0};
    },
  };
  return {add, state: new RuntimeState(host), held};
}

const target = "@e[type=item_display,limit=1]", sign = "@e[type=text_display,limit=1]", block = "@e[type=block_display,limit=1]";
/** Item tags, JSON text and block states as Java 1.20.4 writes them. */
const legacyCommands: Record<string, string> = {
  summon_item: 'summon item_display 8 -50 8 {item:{id:"minecraft:stick",Count:2b,tag:{CustomModelData:4,symbol:7}}}',
  model: `data get entity ${target} item.tag.CustomModelData`,
  count: `data get entity ${target} item.Count`,
  merge_model: `data modify entity ${target} item merge value {tag:{CustomModelData:5}}`,
  merge_same: `data modify entity ${target} item merge value {tag:{CustomModelData:5}}`,
  merged_symbol: `data get entity ${target} item.tag.symbol`,
  merged_model: `data get entity ${target} item.tag.CustomModelData`,
  set_model: `data modify entity ${target} item.tag.CustomModelData set value 6`,
  set_symbol: `data modify entity ${target} item.tag.symbol set value 8`,
  set_count: `data modify entity ${target} item.Count set value 3b`,
  new_model: `data get entity ${target} item.tag.CustomModelData`,
  new_symbol: `data get entity ${target} item.tag.symbol`,
  new_count: `data get entity ${target} item.Count`,
  if_symbol: `execute if data entity ${target} {item:{tag:{symbol:8}}}`,
  if_other: `execute if data entity ${target} {item:{tag:{symbol:7}}}`,
  if_model: `execute if data entity ${target} {item:{tag:{CustomModelData:6}}}`,
  root_merge: `data merge entity ${target} {start_interpolation:0,interpolation_duration:4,item:{tag:{symbol:9}}}`,
  root_symbol: `data get entity ${target} item.tag.symbol`,
  replace: `data modify entity ${target} item set value {id:"minecraft:apple",Count:1b,tag:{other:1}}`,
  replaced_other: `data get entity ${target} item.tag.other`,
  replaced_symbol: `data get entity ${target} item.tag.symbol`,
  summon_text: `summon text_display 10 -50 8 {text:'{"text":"a"}'}`,
  text_plain: `data modify storage p:d plain set from entity ${sign} text`,
  text_score: `data merge entity ${sign} {text:'["HP ",{"score":{"name":"#n","objective":"s"},"color":"red"}]'}`,
  text_scored: `data modify storage p:d scored set from entity ${sign} text`,
  text_style: `data modify entity ${sign} text set value '{"text":"b","bold":true,"extra":[{"text":"c"}]}'`,
  text_styled: `data modify storage p:d styled set from entity ${sign} text`,
  text_other: `data merge entity ${sign} {view_range:2f}`,
  text_kept: `data modify storage p:d kept set from entity ${sign} text`,
  text_string: `data modify storage p:d part set string entity ${sign} text 0 2`,
  summon_block: 'summon block_display 12 -50 8 {block_state:{Name:"minecraft:oak_log",Properties:{axis:"x"}}}',
  block_axis: `execute if data entity ${block} block_state.Properties{axis:"x"}`,
  block_set_axis: `data modify entity ${block} block_state.Properties.axis set value "z"`,
  block_new_axis: `execute if data entity ${block} block_state.Properties{axis:"z"}`,
  block_merge: `data merge entity ${block} {block_state:{Name:"minecraft:oak_log",Properties:{axis:"y"}}}`,
  block_merged_axis: `execute if data entity ${block} block_state.Properties{axis:"y"}`,
  block_merge_same: `data modify entity ${block} block_state merge value {Name:"minecraft:oak_log",Properties:{axis:"y"}}`,
  block_set: `data modify entity ${block} block_state set value {Name:"minecraft:stone"}`,
  block_set_same: `data modify entity ${block} block_state set value {Name:"minecraft:stone"}`,
  block_no_axis: `execute if data entity ${block} block_state.Properties.axis`,
  block_nameless: `data modify entity ${block} block_state set value {Properties:{axis:"x"}}`,
  block_air: `data modify entity ${block} block_state set value {Name:"minecraft:air"}`,
};
const setup = ["scoreboard objectives add r dummy", "scoreboard objectives add s dummy", "scoreboard players set #n s 3"];

export const displayLegacyScenario: Scenario = {
  description: "1.20.4 display NBT", setup, datapack: {functions: {}},
  actions: Object.entries(legacyCommands).map(([name, command]) => ({run: `execute store result score ${name} r run ${command}`})),
  observe: {scores: ["r"], storage: ["p:d"]},
};

/** Run the same commands, normalized from 1.20.4, in the runtime. */
export function displayLegacyState(parser: CommandParser) {
  const {state} = displayWorld();
  for (const line of [...setup, ...displayLegacyScenario.actions.flatMap(action => "run" in action ? [action.run] : [])]) {
    const parsed = parser.parse(line);
    if (!parsed.ok) throw Error(`${line}: ${parsed.error.message}`);
    const normalized = normalizeCommandIR(toCommandIR(line, parsed.nodes), "1.20.4");
    if (!normalized.ok) throw Error(`${line}: ${normalized.reason}`);
    setIrTextFormat(normalized.ir, "json");
    const result = executeCommand(state, normalized.ir);
    if ("error" in result && /unsupported/.test(result.error)) throw Error(`${line}: ${result.error}`);
  }
  return state;
}

/** Stored JSON texts as values: 1.20.4 orders their keys in its own way. */
export const parseTexts = (storage: Record<string, unknown>) => Object.fromEntries(Object.entries(storage).map(([key, value]) => {
  try { return [key, JSON.parse(String(value))]; } catch { return [key, value]; }
}));
