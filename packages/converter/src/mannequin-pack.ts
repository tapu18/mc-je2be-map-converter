import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_ENGINE_VERSION } from "./bedrock-target.ts";
import { registerWorldPack, stableUuid } from "./world-packs.ts";

const assets = new URL("../assets/mannequin/", import.meta.url);
const files = [
  "animations/mannequin.animation.json", "entity/mannequin.entity.json", "models/entity/mannequin.geo.json",
  "render_controllers/mannequin.json", "textures/entity/je2be_mannequin.png",
];

export function writeMannequinPack(worldDir: string, behaviorDir: string) {
  const pack = new URL("../../runtime-host/pack/", import.meta.url);
  cpSync(new URL("entities/mannequin.json", pack), join(behaviorDir, "entities", "mannequin.json"));
  mkdirSync(join(behaviorDir, "loot_tables"), {recursive: true});
  cpSync(new URL("loot_tables/mannequin.json", pack), join(behaviorDir, "loot_tables", "mannequin.json"));

  const uuid = stableUuid("Silkport mannequin:", ...files.map(file => readFileSync(new URL(file, assets)).toString("base64")));
  const version = [0, 1, 0];
  const dir = join(worldDir, "resource_packs", "je2be_mannequin");
  cpSync(assets, dir, {recursive: true});
  const manifest = join(dir, "manifest.json");
  let previous: string | undefined;
  try { previous = JSON.parse(readFileSync(manifest, "utf8")).header.uuid; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  writeFileSync(manifest, JSON.stringify({
    format_version: 2,
    header: {name: "Silkport mannequin", description: "Fixed mannequin skin and poses", uuid, version, min_engine_version: MIN_ENGINE_VERSION},
    modules: [{type: "resources", uuid: stableUuid(`resources:${uuid}`), version}],
  }));
  registerWorldPack(worldDir, "resource", {pack_id: uuid, version}, previous);
  return {uuid, version};
}
