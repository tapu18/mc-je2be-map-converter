// 接続クライアントで、作業台・持ち物の 2x2・レシピ本のクラフトを行う（#1633）。使い方は docs/findings/04-Script-API/1633-recipe-crafted.md。
import { setTimeout as delay } from "node:timers/promises";
import { ProtocolClient } from "../protocol-client.ts";

type Slot = {container: string; slot: number};
type Held = {stack: number; count: number};
export const table = {x: 8, y: -60, z: 10};
const inventory = (slot: number): Slot => ({container: "hotbar_and_inventory", slot});
export const cursor: Slot = {container: "cursor", slot: 0};
/** The first cell of the 2x2 grid of the inventory and of the 3x3 grid of a table. */
export const gridStart = {hand: 28, table: 32};
const cell = (slot: number): Slot => ({container: "crafting_input", slot});
const key = ({container, slot}: Slot) => `${container}:${slot}`;

export class CraftClient extends ProtocolClient {
  readonly #slots: Map<string, Held>;
  readonly #recipes: Map<string, number>;
  readonly #answers: Map<number, any>;
  #request = -1;
  readonly #window: {open?: {window_id: unknown; window_type: unknown}};
  readonly #runtime: {id: bigint; block?: number};

  constructor(name: string) {
    const slots = new Map<string, Held>(), recipes = new Map<string, number>(), answers = new Map<number, any>();
    const window: {open?: any} = {}, runtime: {id: bigint; block?: number} = {id: 0n};
    const set = (slot: number, item: any) => {
      if (item.network_id) slots.set(key(inventory(slot)), {stack: item.stack_id ?? 0, count: item.count});
      else slots.delete(key(inventory(slot)));
    };
    super(name, 0, (packet, data) => {
      if (packet === "start_game") runtime.id = data.runtime_entity_id;
      else if (packet === "crafting_data") for (const list of [data.shaped_recipes, data.shapeless_recipes]) for (const recipe of list) recipes.set(recipe.recipe_id, recipe.network_id);
      else if (packet === "inventory_content" && data.window_id === "inventory") data.input.forEach((item: any, slot: number) => set(slot, item));
      else if (packet === "inventory_slot" && data.window_id === "inventory") set(data.slot, data.item);
      // A change that a script or a command made arrives as a transaction.
      else if (packet === "inventory_content" && Number.isInteger(Number(data.window_id))) data.input.forEach((item: any, slot: number) => { if (item.network_id) slots.set(key({container: "container", slot}), {stack: item.stack_id ?? 0, count: item.count}); });
      else if (packet === "inventory_transaction") { for (const {source_type, window_id, slot, new_item} of data.transaction.actions) if (source_type === "container" && Number(window_id) === 0) set(slot, new_item); }
      else if (packet === "container_open") window.open = {window_id: data.window_id, window_type: data.window_type};
      else if (packet === "update_block" && data.position.x === table.x && data.position.y === table.y && data.position.z === table.z && data.layer === 0) runtime.block = data.block_runtime_id;
      else if (packet === "item_stack_response") for (const response of data.responses) {
        for (const {slot_type, slots: changed} of response.containers ?? []) for (const {slot, count, item_stack_id} of changed) {
          const at = key({container: slot_type.container_id, slot});
          if (count) slots.set(at, {stack: item_stack_id, count});
          else slots.delete(at);
        }
        answers.set(response.request_id, response);
      }
    });
    this.#slots = slots; this.#recipes = recipes; this.#answers = answers; this.#window = window; this.#runtime = runtime;
  }

  #info(at: Slot, stack = this.#slots.get(key(at))?.stack ?? 0) {
    return {slot_type: {container_id: at.container}, slot: at.slot, stack_id: stack};
  }
  async #send(actions: (id: number) => object[]): Promise<string> {
    const id = this.#request -= 2;
    this.queue("item_stack_request", {requests: [{request_id: id, actions: actions(id).map(action => ({...action, legacy_type_id: legacyType[(action as {type_id: string}).type_id]})), custom_names: [], cause: "chat_public"}]});
    for (let i = 0; i < 60 && !this.#answers.has(id); i++) await delay(50);
    return this.#answers.get(id)?.status ?? "no answer";
  }
  /** Move items as a click does: `take` to the cursor, `place` anywhere else. */
  move(from: Slot | number, to: Slot | number, count: number): Promise<string> {
    const [source, destination] = [from, to].map(at => typeof at === "number" ? inventory(at) : at) as [Slot, Slot];
    return this.#send(() => [{type_id: destination === cursor ? "take" : "place", count, source: this.#info(source), destination: this.#info(destination)}]);
  }
  /** Take the result of the grid, `times` times. `to`: the cursor, or an inventory slot as a shift click does. */
  craft(recipe: string, cells: number[], to: Slot | number, {times = 1, result = 1} = {}): Promise<string> {
    const destination = typeof to === "number" ? inventory(to) : to;
    return this.#send(id => [
      {type_id: "craft_recipe", recipe_network_id: this.#recipe(recipe), times_crafted: times},
      ...cells.map(slot => ({type_id: "consume", count: times, source: this.#info(cell(slot))})),
      {type_id: destination === cursor ? "take" : "place", count: times * result, source: this.#info({container: "creative_output", slot: 50}, id), destination: this.#info(destination)},
    ]);
  }
  /** Throw the result out of the screen. */
  craftAndDrop(recipe: string, cells: number[], result: number): Promise<string> {
    return this.#send(id => [
      {type_id: "craft_recipe", recipe_network_id: this.#recipe(recipe), times_crafted: 1},
      ...cells.map(slot => ({type_id: "consume", count: 1, source: this.#info(cell(slot))})),
      {type_id: "drop", count: result, source: this.#info({container: "creative_output", slot: 50}, id), randomly: false},
    ]);
  }
  takeFromContainer(from: number, to: number, count: number, container = "container"): Promise<string> {
    const held = this.#slots.get(key({container: "container", slot: from}));
    if (held) this.#slots.set(key({container, slot: from}), held);
    return this.move({container, slot: from}, to, count);
  }
  /** The recipe book takes the ingredients from the inventory in the same request. `from`: inventory slot and count. */
  auto(recipe: string, ingredients: string[], from: [slot: number, count: number][], to: number, result = 1): Promise<string> {
    return this.#send(id => [
      {type_id: "craft_recipe_auto", recipe_network_id: this.#recipe(recipe), times_crafted: 1, ingredients: ingredients.map(name => ({type: "name", legacy_type: 1, name, metadata: 0, count: 1}))},
      ...from.map(([slot, count]) => ({type_id: "consume", count, source: this.#info(inventory(slot))})),
      {type_id: "place", count: result, source: this.#info({container: "creative_output", slot: 50}, id), destination: this.#info(inventory(to))},
    ]);
  }
  #recipe(id: string): number {
    // Bedrock names a few vanilla recipes differently.
    const network = this.#recipes.get(id === "minecraft:crafting_table" ? "minecraft:WorkBench_recipeId" : id);
    if (network === undefined) throw Error(`the server sent no recipe ${id}`);
    return network;
  }
  grid(slot: number): Slot { return cell(slot); }

  async open(kind: "hand" | "table"): Promise<void> {
    delete this.#window.open;
    if (kind === "hand") this.queue("interact", {action_id: "open_inventory", target_entity_id: this.#runtime.id, has_position: false});
    else {
      this.queue("player_action", {runtime_entity_id: this.#runtime.id, action: "start_item_use_on", position: table, result_position: {...table, y: table.y + 1}, face: 1});
      this.queue("inventory_transaction", {transaction: {
        legacy: {legacy_request_id: 0}, transaction_type: "item_use", actions: [],
        transaction_data: {action_type: "click_block", trigger_type: "player_input", block_position: table, face: 1, hotbar_slot: 8, hand: "main_hand",
          held_item: {network_id: 0}, player_pos: this.position, click_pos: {x: 0.5, y: 1, z: 0.5}, block_runtime_id: this.#runtime.block ?? 0,
          client_prediction: "success", client_cooldown_state: "off"},
      }});
    }
    for (let i = 0; i < 60 && !this.#window.open; i++) await delay(50);
    if (!this.#window.open) throw Error(`the ${kind} did not open`);
  }
  async close(): Promise<void> {
    this.queue("container_close", {...this.#window.open, server: false});
    await delay(300);
  }
}
const legacyType: Record<string, number> = {take: 0, place: 1, swap: 2, drop: 3, destroy: 4, consume: 5, create: 6, craft_recipe: 12, craft_recipe_auto: 13};
