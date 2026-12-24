// Item frames that `summon` creates (#1222). Bedrock's frame is a block that shows an item and has no tags. The runtime puts an
// entity into the same block, which selectors find and which keeps the whole stack; the block only tells the type of its item.
import type { CommandIR } from "../../command/parser.ts";
import { serializeStorage } from "../../command/ir-codec.ts";
import { nbt, type NbtTag } from "../../nbt/nbt.ts";
import type { Position } from "../../runtime/context.ts";
import type { StackSpec } from "../item/components.ts";

export const frameTypes = ["minecraft:item_frame", "minecraft:glow_item_frame"] as const;
export const isFrameType = (type: string): boolean => (frameTypes as readonly string[]).includes(type);

export interface FrameSpec {
  /** Java's `Facing`, which is also Bedrock's `facing_direction`: down, up, north, south, west, east. */
  facing: number;
  glow: boolean;
  /** Java's `ItemRotation`, 0 to 7. */
  turned: number;
  /** The item, and its NBT, which names the structure with the block that shows it. No script can put an item into a frame. */
  shown?: {stack: StackSpec; item: NbtTag};
}

const directions: readonly Position[] = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];
/** The block that holds a frame. */
export const frameSupport = (block: Readonly<Position>, facing: number): Position => block.map((n, axis) => n - directions[facing]![axis]!) as Position;
/** Where Java keeps a frame: 1/32 off the block that holds it. */
export const frameCenter = (block: Readonly<Position>, facing: number): Position => block.map((n, axis) => n + 0.5 - directions[facing]![axis]! * 0.46875) as Position;
/** Yaw and pitch of a frame by `Facing`. */
export const frameAngles: readonly [yaw: number, pitch: number][] = [[0, 90], [0, -90], [180, 0], [0, 0], [90, 0], [-90, 0]];

/** Saved values of a frame that Bedrock's frame block has no place for. They change the look or what players can do. */
export const frameLooks = {
  Invisible: "BE の額縁は見えなくできない", Fixed: "BE の額縁は固定できず、プレイヤーが壊したりアイテムを回したりできる",
  Invulnerable: "BE の額縁は壊されるのを止められない",
} as const;

/** FNV-1a in two halves. The ID only has to differ between the few items that a world's commands name. */
function hash(text: string): string {
  let a = 0x811c9dc5, b = 0x1000193;
  for (let i = 0; i < text.length; i++) {
    a = Math.imul(a ^ text.charCodeAt(i), 0x1000193);
    b = Math.imul(b ^ text.charCodeAt(i), 0x5bd1e995);
  }
  return [a, b].map(n => (n >>> 0).toString(16).padStart(8, "0")).join("");
}
/** The structure of a frame that faces up with this item. The runtime turns the block after placing it (poc/item-frame/turn.servers.test.ts). */
export const frameStructureId = (glow: boolean, turned: number, item: NbtTag): string =>
  `je2be:${glow ? "glow_" : ""}frame.${turned}.${hash(serializeStorage(nbt.compound({item})))}`;
/** In place of the NBT: any stack of a Bedrock type, without a name or data (#1417). */
export const plainFrameItem = (bedrockId: string): NbtTag => nbt.string(bedrockId);

/** Bedrock's other frames, such as the saved ones, are blocks without an entity. */
export function frameSelectorWarnings(ir: CommandIR): string[] {
  for (let line: CommandIR | undefined = ir; line; line = line.command?.run) {
    for (const {value} of [...line.context.flatMap(step => step.nodes), ...line.command?.nodes ?? []]) {
      if (value?.kind === "selector" && value.selector.arguments.some(({key, value, negated}) => key === "type" && !negated && value.kind === "resource" && !value.tag
        && isFrameType(value.id.includes(":") ? value.id : `minecraft:${value.id}`))) {
        return ["type=item_frame: only frames that summon created can be selected; saved frames and those that players place are blocks in Bedrock"];
      }
    }
  }
  return [];
}
