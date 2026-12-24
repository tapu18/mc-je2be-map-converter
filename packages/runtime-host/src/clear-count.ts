import { world, type Player } from "@minecraft/server";
import { clearSlots } from "./item-command.ts";

// Java's result of `clear` (#1316). BDS reports successCount 1 however many items it removes or finds.

/** Bedrock's command slot for each entry of `clearSlots`: the container, then the equipment. */
const equipment = ["slot.armor.feet", "slot.armor.legs", "slot.armor.chest", "slot.armor.head", "slot.weapon.offhand"];
const query = /^clear .* (minecraft:[a-z0-9_]+) (-?\d+) 0$/;

/** All items of all players. A `clear` lowers it by what it removed, whichever players and items it selected. */
export function heldTotal(): number {
  let total = 0;
  for (const player of world.getPlayers()) for (const slot of clearSlots(player)) total += slot.read()?.amount ?? 0;
  return total;
}

/** The items of `players` that match the BE command `clear <target> <item> <data> 0`. */
export function countHeld(players: readonly string[], command: string): number {
  const [, item, data] = query.exec(command) ?? [];
  if (item === undefined) throw Error(`not a clear query: ${command}`);
  let total = 0;
  for (const id of players) {
    const player = world.getEntity(id) as Player | undefined;
    if (!player?.isValid) throw Error("target player is unavailable");
    const slots = clearSlots(player), size = slots.length - equipment.length;
    for (const [index, slot] of slots.entries()) {
      const stack = slot.read();
      if (stack?.typeId !== item) continue;
      // Script API does not expose the data value of a stack.
      if (data !== "-1") {
        const location = index >= size ? `${equipment[index - size]},slot=0` : index < 9 ? `slot.hotbar,slot=${index}` : `slot.inventory,slot=${index - 9}`;
        if (!player.runCommand(`testfor @s[hasitem={item=${item},data=${data},location=${location}}]`).successCount) continue;
      }
      total += stack.amount;
    }
  }
  return total;
}
