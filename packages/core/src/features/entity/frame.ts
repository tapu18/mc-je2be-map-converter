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

/** A frame of the Java world. Chunker already placed its block with the item. */
export interface SavedFrame {
  facing: number;
  /** Java's `ItemRotation`, 0 to 7, unless 0. A write of another item places the frame again with it (#1417). */
  turned?: number;
  /** The item with its Bedrock ID, for conditions and reads. `components` are its `customData` and `compared`, serialized. */
  item?: Omit<StackSpec, "customData" | "compared"> & {components?: string};
}

const directions: readonly Position[] = [[0, -1, 0], [0, 1, 0], [0, 0, -1], [0, 0, 1], [-1, 0, 0], [1, 0, 0]];
/** The block that holds a frame. */
export const frameSupport = (block: Readonly<Position>, facing: number): Position => block.map((n, axis) => n - directions[facing]![axis]!) as Position;
/** Where Java keeps a frame: 1/32 off the block that holds it. */
export const frameCenter = (block: Readonly<Position>, facing: number): Position => block.map((n, axis) => n + 0.5 - directions[facing]![axis]! * 0.46875) as Position;
/** Yaw and pitch of a frame by `Facing`. */
export const frameAngles: readonly [yaw: number, pitch: number][] = [[0, 90], [0, -90], [180, 0], [0, 0], [90, 0], [270, 0]];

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

/**
 * Whether a selector of the line names a frame type without a tag. Only such a line can reach frames that have no tag, and only
 * those are missing in Bedrock: untagged saved frames that the converter leaves alone, and the frames that players place.
 */
export function selectsUntaggedFrames(ir: CommandIR): boolean {
  for (let line: CommandIR | undefined = ir; line; line = line.command?.run) {
    for (const {value} of [...line.context.flatMap(step => step.nodes), ...line.command?.nodes ?? []]) {
      if (value?.kind !== "selector") continue;
      const {arguments: args} = value.selector;
      if (args.some(({key, value, negated}) => key === "type" && !negated && value.kind === "resource" && !value.tag && isFrameType(value.id.includes(":") ? value.id : `minecraft:${value.id}`))
        && !args.some(({key, value, negated}) => key === "tag" && !negated && value.kind === "string" && value.value !== "")) return true;
    }
  }
  return false;
}

/** The frames that players place are blocks without an entity. */
export const frameSelectorWarnings = (ir: CommandIR): string[] => selectsUntaggedFrames(ir)
  ? ["type=item_frame: frames that players place cannot be selected; they are blocks in Bedrock"] : [];
