// What a LOAD structure block places besides the blocks (#1067). `.mcstructure` files hold the books of lecterns; entities
// and containers need the runtime's own data. Shared by the converter and the game bundle.
import type { ItemBlocks } from "../../command/arguments.ts";
import type { PlacedEntity } from "../../runtime/init-pack.ts";
import type { TemplateMirror, TemplateRotation } from "./load-block.ts";
import type { PaintingFacing } from "../entity/painting.ts";
import type { ContainerLock } from "./lock.ts";

type Point = [number, number, number];

/** An entity of a template. The position is relative to the template. Every load makes a new entity with a new UUID. */
export type TemplateEntity = Omit<PlacedEntity, "dimension" | "uuid" | "scores">;

/** A container of a template. Java replaces all its data, so an empty one is listed too. */
export interface TemplateContainer {
  pos: Point;
  /** `{Items:[…]}` encoded with `serializeStorage`. */
  items?: string;
  /** The text in the items is JSON (before Java 1.21.5). */
  json?: true;
  /** The blocks that `can_break` and `can_place_on` of the items name. */
  bedrockBlocks?: ItemBlocks;
  /** Java rolls it when the container is opened; the runtime rolls it when the template is placed, as in #1032. */
  table?: string;
  /** `partner` is the offset of the other half before the rotation. */
  lock?: ContainerLock;
}

/** A painting of a template (#1181). `pos` is Java's center relative to the template; the load moves it to a base block. */
export interface TemplatePainting {
  pos: Point;
  variant: string;
  facing: PaintingFacing;
  tags: string[];
}

export interface TemplateContents { entities: TemplateEntity[]; containers: TemplateContainer[]; paintings?: TemplatePainting[] }

/**
 * Where Java puts a position of a template, relative to the template's origin. `extent` is 1 for a point inside blocks
 * (entities) and 0 for a block or an offset, whose coordinates name the minimum corner.
 */
export function templatePosition([x, y, z]: Readonly<Point>, rotation: TemplateRotation, mirror: TemplateMirror, extent: 0 | 1): Point {
  if (mirror === "front_back") x = extent - x;
  if (mirror === "left_right") z = extent - z;
  const [toX, toZ] = ({
    none: [x, z], clockwise_90: [extent - z, x], "180": [extent - x, extent - z], counterclockwise_90: [z, extent - x],
  } as const)[rotation];
  // Adding zero turns -0 into 0.
  return [toX + 0, y, toZ + 0];
}

const turns: Record<TemplateRotation, number> = {none: 0, clockwise_90: 90, "180": 180, counterclockwise_90: 270};
/** The yaw of a template's entity after the rotation, from -180 to below 180. */
export function templateYaw(yaw: number, rotation: TemplateRotation, mirror: TemplateMirror): number {
  const mirrored = mirror === "front_back" ? -yaw : mirror === "left_right" ? 180 - yaw : yaw;
  return ((mirrored + turns[rotation] + 180) % 360 + 360) % 360 - 180;
}
