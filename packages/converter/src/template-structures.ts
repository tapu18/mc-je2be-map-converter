import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { buildMcstructure, readNbt, type MappingLookup, type NbtTag, type PlaceTemplate, type StructureSpec } from "@je2be/core";

export const templatePath = /^data\/([a-z0-9_.-]+)\/(structures?)\/([a-z0-9_.\/-]+)\.nbt$/;

type Point = [number, number, number];
type Template = { name: string; size: Point } | { reason: string };

function compound(tag: NbtTag | undefined) {
  if (tag?.type !== "compound") throw Error("compound が必要");
  return tag.value;
}

function list(tag: NbtTag | undefined) {
  if (tag?.type !== "list") throw Error("list が必要");
  return tag.value;
}

function point(tag: NbtTag | undefined): Point {
  const [x, y, z, extra] = list(tag);
  if (x?.type !== "int" || y?.type !== "int" || z?.type !== "int" || extra) throw Error("整数の座標 3 個が必要");
  return [x.value, y.value, z.value];
}

function structureSpec(bytes: Buffer, mappings: MappingLookup): StructureSpec {
  const raw = gunzipSync(bytes, {maxOutputLength: 32 * 1024 * 1024});
  const decoded = readNbt(raw, "java");
  if (decoded.length !== raw.length) throw Error("構造物の NBT に余分なデータがある");
  const root = compound(decoded.tag);
  const size = point(root.get("size"));
  if (size.some((value, axis) => value < 1 || value > (axis === 1 ? 384 : 64))) {
    throw Error(`構造物のサイズ ${size.join("×")} は BE の配置範囲外`);
  }
  const palettes = root.get("palettes");
  if (palettes && list(palettes).length !== 1) throw Error("複数のブロックパレットは未対応");
  const palette = list(palettes ? list(palettes)[0] : root.get("palette"));
  const errors = new Set<string>();
  const entities = root.get("entities");
  if (entities && list(entities).length) errors.add(`構造物内エンティティ ${list(entities).length} 件は未対応`);
  const mapped = new Map<number, Omit<StructureSpec["blocks"][number], "pos"> | undefined>();
  const occupied = new Set<string>();
  const blocks: StructureSpec["blocks"] = [];
  for (const raw of list(root.get("blocks"))) {
    const block = compound(raw);
    const pos = point(block.get("pos"));
    if (pos.some((value, axis) => value < 0 || value >= size[axis]!)) throw Error(`構造物の範囲外の座標 ${pos.join(" ")}`);
    const key = pos.join(" ");
    if (occupied.has(key)) throw Error(`構造物内の座標が重複 ${key}`);
    occupied.add(key);
    const state = block.get("state");
    if (state?.type !== "int" || !palette[state.value]) throw Error("構造物のパレット番号が不正");
    if (block.has("nbt")) errors.add("ブロックエンティティの NBT は未対応");
    if (!mapped.has(state.value)) {
      const entry = compound(palette[state.value]);
      const name = entry.get("id") ?? entry.get("Name");
      if (name?.type !== "string") throw Error("構造物のブロック ID が不正");
      const props = entry.get("properties") ?? entry.get("Properties");
      const states = Object.fromEntries(Array.from(props ? compound(props) : [], ([key, value]) => {
        if (value.type !== "string") throw Error(`構造物のブロック状態が不正: ${name.value}.${key}`);
        return [key, value.value];
      }));
      const match = mappings.block(name.value, states);
      if (match.status !== "mapped" || match.waterlogged) {
        errors.add(match.status === "mapped"
          ? `構造物内の水没状態は未対応: ${name.value}`
          : `BE に対応する構造物内ブロック状態がない: ${name.value} ${JSON.stringify(states)}`);
        mapped.set(state.value, undefined);
      } else mapped.set(state.value, {name: match.target.id, states: match.target.states});
    }
    const target = mapped.get(state.value);
    if (target) blocks.push({pos, ...target});
  }
  if (errors.size) throw Error([...errors].join("、"));
  if (!blocks.length) throw Error("配置するブロックがない");
  return {size, blocks, fillAir: false};
}

const rotations = {none: "0_degrees", clockwise_90: "90_degrees", "180": "180_degrees", counterclockwise_90: "270_degrees"} as const;
const mirrors = {none: "none", front_back: "z", left_right: "x"} as const;

/** Data pack lookup is world-wide. Later enabled packs replace earlier files with the same ID. */
export class TemplateStructures {
  readonly assets = new Map<string, Uint8Array>();
  private readonly files = new Map<string, Buffer>();
  private readonly converted = new Map<string, Template>();
  private readonly mappings: MappingLookup;

  constructor(mappings: MappingLookup) {
    this.mappings = mappings;
  }

  register(id: string, bytes: Buffer): void {
    this.files.set(id, bytes);
  }

  private convert(id: string): Template {
    const bytes = this.files.get(id);
    if (!bytes) return {reason: `データパックに構造物ファイルがない: ${id}`};
    try {
      const spec = structureSpec(bytes, this.mappings);
      const output = buildMcstructure(spec);
      const name = "template_" + createHash("sha256").update(output).digest("hex");
      this.assets.set(name, output);
      return {name, size: spec.size};
    } catch (error) {
      return {reason: `構造物 ${id}: ${error instanceof Error ? error.message : String(error)}`};
    }
  }

  readonly rewrite = ({id, position, rotation, mirror}: PlaceTemplate): {command: string} | {reason: string} => {
    let template = this.converted.get(id);
    if (!template) this.converted.set(id, template = this.convert(id));
    if ("reason" in template) return template;

    // Java rotates/mirrors around the supplied block. BE uses the minimum corner of the transformed volume.
    const [width, , depth] = template.size;
    const x = (width - 1) * (mirror === "front_back" ? -1 : 1);
    const z = (depth - 1) * (mirror === "left_right" ? -1 : 1);
    const [dx, dz] = ({
      none: [x, z], clockwise_90: [-z, x], "180": [-x, -z], counterclockwise_90: [z, -x],
    } as const)[rotation];
    const offset = (a: number) => a < 0 ? `~${a}` : "~";
    return {command: `execute positioned ${position} run structure load je2be:${template.name} ${offset(dx)} ~ ${offset(dz)} ${rotations[rotation]} ${mirrors[mirror]}`};
  };
}
