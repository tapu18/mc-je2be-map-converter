import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { blockStateKey, MappingLookup, readNbt, type BlockMapping, type ItemMapping, type MappingTables, type NbtCompound } from "@je2be/core";
import { GEYSER_SOURCE } from "./geyser-source.ts";

function object(value: unknown, context: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`expected object: ${context}`);
  return value as Record<string, unknown>;
}

function identifier(value: unknown): string {
  if (typeof value !== "string" || !/^minecraft:[a-z0-9_./]+$/.test(value)) throw new Error(`invalid vanilla identifier: ${String(value)}`);
  return value;
}

function sorted<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Item IDs that Bedrock reads as another item than Geyser means. Bedrock turns `light_block` into `light_block_0`,
 * but a Java `light` item without `block_state` places level 15 (#1357, measured by poc/give-light and scenarios/convert/give-light).
 */
const itemCorrections: ReadonlyMap<string, {from: string; to: string}> = new Map([
  ["minecraft:light", {from: "minecraft:light_block", to: "minecraft:light_block_15"}],
]);

/** NBT の配列位置は JE の状態 ID。Geyser BlockMappings / BlockEntry の固定版に従う。 */
export function normalizeGeyserMappings(root: NbtCompound, items: unknown, javaReport: unknown): Pick<MappingTables, "blocks" | "items"> {
  const list = root.value.get("bedrock_mappings");
  if (list?.type !== "list" || list.elementType !== "compound") throw new Error("missing bedrock_mappings list");
  const blocks: BlockMapping[] = [];
  const seen = new Set<number>();
  for (const [id, raw] of Object.entries(object(javaReport, "JE blocks report"))) {
    identifier(id);
    const report = object(raw, id);
    const properties = Object.keys(object(report.properties ?? {}, `${id} properties`)).sort();
    if (!Array.isArray(report.states) || report.states.length === 0) throw new Error(`missing states: ${id}`);
    for (const rawState of report.states) {
      const state = object(rawState, id);
      const index = state.id;
      if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 || seen.has(index)) throw new Error(`invalid/duplicate JE state ID: ${String(index)}`);
      seen.add(index);
      const entry = list.value[index];
      if (entry?.type !== "compound") throw new Error(`missing mapping for JE state ID: ${index}`);
      const javaStates: Record<string, string> = {};
      for (const [name, value] of Object.entries(object(state.properties ?? {}, `${id} state`))) {
        if (typeof value !== "string") throw new Error(`invalid JE property: ${id}.${name}`);
        javaStates[name] = value;
      }
      if (JSON.stringify(Object.keys(javaStates).sort()) !== JSON.stringify(properties)) throw new Error(`incomplete JE properties: ${id}`);
      const name = entry.value.get("bedrock_identifier");
      if (name && name.type !== "string") throw new Error(`invalid bedrock_identifier: ${index}`);
      const bedrockId = identifier(name ? (name.value.includes(":") ? name.value : `minecraft:${name.value}`) : id);
      const states = entry.value.get("state");
      if (states && states.type !== "compound") throw new Error(`invalid Bedrock states: ${index}`);
      const bedrockStates: Record<string, boolean | number | string> = {};
      if (states) {
        for (const [key, value] of states.value) {
          if (value.type === "byte" && (value.value === 0 || value.value === 1)) bedrockStates[key] = value.value === 1;
          else if (value.type === "int" || value.type === "string") bedrockStates[key] = value.value;
          else throw new Error(`unsupported Bedrock state type: ${index}.${key} (${value.type})`);
        }
      }
      blocks.push({ java: { id, states: sorted(javaStates) }, bedrock: { id: bedrockId, states: sorted(bedrockStates) } });
    }
  }
  if (seen.size !== list.value.length) throw new Error(`JE/Geyser state count mismatch: ${seen.size}/${list.value.length}`);
  const normalizedItems: ItemMapping[] = [];
  for (const [id, value] of Object.entries(object(items, "Geyser items"))) {
    const row = object(value, id);
    const data = row.bedrock_data;
    if (data !== undefined && (typeof data !== "number" || !Number.isSafeInteger(data) || data < 0)) throw new Error(`invalid item data: ${id}`);
    const source = identifier(row.bedrock_identifier), correction = itemCorrections.get(id);
    const bedrockId = correction?.from === source ? correction.to : source;
    normalizedItems.push({ javaId: identifier(id), bedrockId, ...(data === undefined ? {} : { data: data as number }) });
  }
  blocks.sort((a, b) => {
    const ka = blockStateKey(a.java), kb = blockStateKey(b.java);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  });
  normalizedItems.sort((a, b) => a.javaId < b.javaId ? -1 : a.javaId > b.javaId ? 1 : 0);
  return { blocks, items: normalizedItems };
}

export function verifyMappingSource(name: keyof typeof GEYSER_SOURCE.sha256, bytes: Uint8Array): void {
  const hash = createHash("sha256").update(bytes).digest("hex");
  if (hash !== GEYSER_SOURCE.sha256[name]) throw new Error(`${name}: SHA-256 mismatch (expected ${GEYSER_SOURCE.sha256[name]}, got ${hash})`);
}

export function geyserSourceDirectory(cache: string): string {
  return join(cache, GEYSER_SOURCE.revision);
}

/** 再試行までの待ち時間。サーバーの `Retry-After`（秒か日時）があれば上限の範囲で従う。 */
function retryDelay(attempt: number, retryAfter: string | null): number {
  const backoff = 2000 * 2 ** (attempt - 1);
  if (!retryAfter) return backoff;
  const requested = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now();
  return Number.isNaN(requested) ? backoff : Math.min(Math.max(requested, backoff), 60_000);
}

/** 429・5xx・通信エラーは一時的な失敗として間隔を空けてやり直す（#1462）。404 などはすぐ失敗させる。 */
async function download(url: string, attempts = 5): Promise<Uint8Array> {
  for (let attempt = 1; ; attempt++) {
    let failure: Error, retryAfter: string | null = null;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
      if (response.ok) return new Uint8Array(await response.arrayBuffer());
      failure = new Error(`${url}: HTTP ${response.status}`);
      if (response.status !== 429 && response.status < 500) attempt = attempts;
      retryAfter = response.headers.get("retry-after");
    } catch (error) {
      failure = new Error(`${url}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    if (attempt >= attempts) throw failure;
    const wait = retryDelay(attempt, retryAfter);
    console.warn(`retry ${attempt}/${attempts - 1} in ${wait}ms: ${failure.message}`);
    await new Promise(resolve => setTimeout(resolve, wait));
  }
}

/** 固定 revision の原データを取得してそのディレクトリを返す。同じ revision の既存ファイルも検証する。 */
export async function fetchGeyserSources(cache: string): Promise<string> {
  const directory = geyserSourceDirectory(cache);
  mkdirSync(directory, { recursive: true });
  for (const name of ["blocks.nbt", "items.json", "sounds.json", "particles.json", "LICENSE"] as const) {
    const path = join(directory, name);
    if (existsSync(path)) {
      verifyMappingSource(name, readFileSync(path));
      continue;
    }
    const url = `https://raw.githubusercontent.com/GeyserMC/mappings/${GEYSER_SOURCE.revision}/${name}`;
    const bytes = await download(url);
    verifyMappingSource(name, bytes);
    const tmp = `${path}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, bytes);
      renameSync(tmp, path);
    } finally {
      rmSync(tmp, { force: true });
    }
  }
  return directory;
}

/**
 * Geyser が BE 26.70 の更新（#850）で同梱リソースパックの音（`geyseropt:`）へ移した ID の代替。
 * そのパックは変換先にないため、直前の固定版 e9271c0 がバニラの音に割り当てていた値を使う。
 */
const vanillaSoundFallbacks: Readonly<Record<string, string>> = {
  "minecraft:block.bell.resonate": "block.bell.hit",
  "minecraft:entity.boat.paddle_water": "random.swim",
  "minecraft:entity.player.splash.high_speed": "random.splash",
  "minecraft:entity.skeleton_horse.ambient_water": "mob.horse.skeleton.idle",
  "minecraft:entity.skeleton_horse.gallop_water": "mob.horse.gallop",
  "minecraft:entity.skeleton_horse.jump_water": "mob.horse.jump",
  "minecraft:entity.skeleton_horse.step_water": "mob.horse.soft",
  "minecraft:entity.small_sulfur_cube.eat": "random.eat",
  "minecraft:entity.zombie.attack_iron_door": "mob.zombie.wood",
  "minecraft:item.armor.equip_turtle": "armor.equip_generic",
  "minecraft:item.crop.plant": "hit.grass",
  "minecraft:ui.toast.challenge_complete": "random.toast",
};

/**
 * `playsound` で参照できるバニラの音だけを抽出する。
 * 値は BE の音の ID か、音量・ピッチの補正を伴う `{ play_sound, volume?, pitch? }`。補正は使わない（#993）。
 */
export function soundIds(raw: unknown): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const [id, value] of Object.entries(object(raw, "Geyser sounds"))) {
    const javaId = identifier(id);
    const target = typeof value === "string" ? value : object(value, id).play_sound;
    // 形式が変わったときに、音を黙って落とさない。
    if (typeof target !== "string") throw new Error(`invalid sound mapping: ${id}`);
    const bedrockId = /^[a-z0-9_.]+$/.test(target) ? target : vanillaSoundFallbacks[javaId];
    if (bedrockId) entries[javaId] = bedrockId;
  }
  return sorted(entries);
}

/** バニラのコマンドで参照できる粒子の ID だけを抽出する。 */
function particleIds(raw: unknown): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const [id, value] of Object.entries(object(raw, "Geyser particles"))) {
    const row = object(value, id);
    if ("level_event" in row || "particle_type" in row) continue;
    const target = row.bedrock_id;
    if (typeof target !== "string" || !target.startsWith("minecraft:")) continue;
    entries[identifier(id.includes(":") ? id : `minecraft:${id}`)] = identifier(target);
  }
  return sorted(entries);
}

function loadCommandIds(directory: string, name: "sounds.json" | "particles.json"): unknown {
  const bytes = readFileSync(join(directory, name));
  verifyMappingSource(name, bytes);
  return JSON.parse(bytes.toString("utf8"));
}

/** 表の生成と許諾文の同梱。sourceDirectory を事前取得すればオフラインでも使える。 */
export function generateGeyserMappings(sourceDirectory: string, javaReportPath: string, outputDirectory: string): MappingTables {
  const blocks = readFileSync(join(sourceDirectory, "blocks.nbt"));
  const items = readFileSync(join(sourceDirectory, "items.json"));
  const license = readFileSync(join(sourceDirectory, "LICENSE"));
  const report = readFileSync(javaReportPath);
  verifyMappingSource("blocks.nbt", blocks);
  verifyMappingSource("items.json", items);
  verifyMappingSource("LICENSE", license);
  verifyMappingSource("java-blocks.json", report);
  const decoded = gunzipSync(blocks);
  const root = readNbt(decoded, "java");
  if (root.length !== decoded.length) throw new Error("trailing data in blocks.nbt");
  const tables: MappingTables = {
    schemaVersion: 1, source: GEYSER_SOURCE,
    sounds: soundIds(loadCommandIds(sourceDirectory, "sounds.json")),
    particles: particleIds(loadCommandIds(sourceDirectory, "particles.json")),
    ...normalizeGeyserMappings(root.tag, JSON.parse(items.toString("utf8")), JSON.parse(report.toString("utf8"))),
  };
  // 重複等を確認してから出力する。
  new MappingLookup(tables);
  mkdirSync(outputDirectory, { recursive: true });
  writeFileSync(join(outputDirectory, "LICENSE.geyser.txt"), license);
  writeFileSync(join(outputDirectory, "NOTICE.txt"), `GeyserMC mappings\n${GEYSER_SOURCE.repository}\nRevision: ${GEYSER_SOURCE.revision}\nCopyright (c) 2019-2026 GeyserMC. http://geysermc.org\nLicense: MIT (see LICENSE.geyser.txt)\nDerived ID and block-state tables; components, shapes and network runtime IDs are not included.\nGeyserMC does not relicense Minecraft or material owned by Mojang or Microsoft.\nInclude NOTICE.txt and LICENSE.geyser.txt whenever distributing these tables.\n`);
  writeFileSync(join(outputDirectory, "mappings.json"), JSON.stringify(tables) + "\n");
  return tables;
}
