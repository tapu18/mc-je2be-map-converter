// LOAD structure blocks saved in the Java world (#1048). The runtime names and triggers them.
import {
  blockAt, blockEntities, child, containerLockKey, structureName, templateMirror, templateRotation,
  type BlockDefaults, type LoadBlockTable, type NbtCompound, type NbtTag,
} from "@je2be/core";

export interface LoadBlockIssue {
  /**
   * `template`: not in the converted world; `settings`: the block stays with Bedrock; `trigger`: Bedrock powers it;
   * `lost` and `approximated`: entities and block data of a template that a load does not restore as in Java (#1067).
   */
  kind: "template" | "settings" | "trigger" | "lost" | "approximated";
  where: string;
  /** Template ID or command. */
  subject: string;
  reason: string;
}

const num = (tag: NbtTag | undefined, fallback: number): number => typeof tag?.value === "number" ? tag.value : fallback;
/** Java limits the offset to this distance when it reads the block. */
const offset = (tag: NbtTag | undefined, fallback: number) => Math.max(-48, Math.min(48, num(tag, fallback)));

export function loadBlocksInChunk(chunk: NbtCompound, dimension: string, defaults?: BlockDefaults): {table: LoadBlockTable; issues: LoadBlockIssue[]} {
  const table: LoadBlockTable = [], issues: LoadBlockIssue[] = [];
  for (const be of blockEntities(chunk)) {
    if (child(be, "id")?.value !== "minecraft:structure_block" || child(be, "mode")?.value !== "LOAD") continue;
    const pos: [number, number, number] = [num(child(be, "x"), NaN), num(child(be, "y"), NaN), num(child(be, "z"), NaN)];
    // Java loads only when the block state agrees with the block entity.
    const state = blockAt(chunk, ...pos, defaults);
    if (state?.name !== "minecraft:structure_block" || state.properties.mode !== "load") continue;
    const name = structureName(child(be, "name")), integrity = num(child(be, "integrity"), 1);
    if (integrity < 1) {
      issues.push({kind: "settings", where: `${dimension} ${pos.join(" ")}`, subject: name, reason: `integrity ${integrity} で選ばれるブロックを再現できない`});
      continue;
    }
    table.push([containerLockKey(dimension, pos), {
      name, offset: [offset(child(be, "posX"), 0), offset(child(be, "posY"), 1), offset(child(be, "posZ"), 0)],
      rotation: templateRotation(child(be, "rotation")), mirror: templateMirror(child(be, "mirror")),
      ignoreEntities: num(child(be, "ignoreEntities"), 1) !== 0, powered: num(child(be, "powered"), 0) !== 0,
    }]);
  }
  return {table, issues};
}

/** A block write that can power a LOAD block. Bedrock's own command blocks would pulse it unseen. */
export const powersLoadBlock = (command: string): boolean => /(?:^\s*\/?|\srun )(?:setblock|fill|clone)\s/.test(command) && /redstone_block|lever|\bclone\s/.test(command);

/** Templates that Java could load and the converted world cannot. Commands can name any of them. */
export function unavailableTemplates(blocks: LoadBlockTable, {templates, failed}: {templates: readonly [string, string][]; failed: readonly {id: string; path: string; reason: string}[]}): LoadBlockIssue[] {
  const known = new Set([...templates.map(([id]) => id), ...failed.map(({id}) => id)]);
  return [
    ...failed.map(({id, path, reason}) => ({kind: "template" as const, where: path, subject: id, reason})),
    ...blocks.filter(([, {name}]) => name && !known.has(name))
      .map(([where, {name}]) => ({kind: "template" as const, where, subject: name, reason: "ワールドとデータパックにこの ID の構造物がない"})),
  ];
}
