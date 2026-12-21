import { world, type Dimension, type Entity } from "@minecraft/server";
import { paintingBlock, summonStructureId, type Position, type SpecialSummon, type StackSpec } from "@je2be/core/host";
import { startCloud } from "./clouds.ts";
import { startItemAge } from "./dropped-item.ts";
import { applyTransform } from "./entity-nbt.ts";
import { applyStateFields } from "./entity-state.ts";
import { buildStack } from "./item-command.ts";
import { canFloat, setFloating } from "./lift.ts";
import { placePainting } from "./paintings.ts";

const vector = ([x, y, z]: Position) => ({x, y, z});

function dropItem(dimension: Dimension, position: Position, spec: StackSpec, itemIds: ReadonlyMap<string, string>): Entity {
  const stack = buildStack(spec, id => itemIds.get(id) ?? (() => { throw Error(`no unambiguous Bedrock item mapping for ${id}`); })());
  if (spec.amount > stack.maxAmount) throw Error(`count ${spec.amount} exceeds the Bedrock stack size of ${spec.id}`);
  stack.amount = spec.amount;
  return dimension.spawnItem(stack, vector(position));
}

/** Bedrock places a structure at whole blocks, so the entity moves to the exact point in the same tick. */
function placeStructure(dimension: Dimension, position: Position, type: string): Entity {
  const block = vector(paintingBlock(position)), near = {type: `minecraft:${type}`, location: block, maxDistance: 3};
  const before = new Set(dimension.getEntities(near).map(entity => entity.id));
  world.structureManager.place(summonStructureId(type), dimension, block, {includeBlocks: false});
  const placed = dimension.getEntities(near).find(entity => !before.has(entity.id));
  if (!placed) throw Error(`Bedrock did not place ${type}`);
  return placed;
}

/** Create a type that Bedrock's `summon` refuses (#964), or nothing for an item without a stack. `type` is its Bedrock ID. */
export function spawnSpecial(dimension: Dimension, position: Position, type: string, special: SpecialSummon, tags: readonly string[], itemIds: ReadonlyMap<string, string>): Entity | undefined {
  if (special.kind === "item" && !special.stack) return;
  if (special.kind === "painting") {
    const {variant, facing} = special;
    const painting = placePainting(dimension, {variant, facing, block: paintingBlock(position)}, tags);
    if (!painting) throw Error(`Bedrock dropped the painting ${variant} at ${position.join(" ")}: it needs a wall and free space`);
    return painting;
  }
  const entity = special.kind === "item" ? dropItem(dimension, position, special.stack!, itemIds) : placeStructure(dimension, position, type);
  try {
    if (special.kind === "cloud") startCloud(entity, special.cloud);
    if (special.kind === "item") {
      startItemAge(entity);
      applyStateFields(entity, special.fields);
    }
    if (canFloat(entity)) setFloating(entity, special.noGravity === true);
    // Also clears the random motion that Bedrock gives a dropped item.
    applyTransform(entity, {...(special.kind !== "item" && {position}), ...(special.kind !== "cloud" && {motion: special.motion ?? [0, 0, 0]})});
    return entity;
  } catch (error) { entity.remove(); throw error; }
}
