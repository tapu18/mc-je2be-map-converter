import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import AdmZip from "adm-zip";
import { expect, it } from "vitest";
import { collectEntityTypeTags, readEntityTypeTag, type EntityTypeTagDiagnostic } from "./entity-type-tags.ts";
import type { JavaGrammarInstallation } from "./java-grammars.ts";

it("merges vanilla and enabled packs in order, resolves required and optional entries, and honors replace", () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-entity-type-tags-"));
  try {
    const reports = join(dir, "reports");
    mkdirSync(reports);
    const version = "1.20.6", dataVersion = 3839;
    const grammar: JavaGrammarInstallation = {
      version, dataVersion, packFormat: 41, packMinor: 0, textFormat: "json", java: "",
      commandsPath: join(reports, "commands.json"), commandsSha256: "", serverDirectory: dir,
      source: {version, functionDirectory: "functions", url: "", sha1: ""},
    };
    writeFileSync(join(reports, "registries.json"), JSON.stringify({"minecraft:entity_type": {entries: {
      "minecraft:pig": {}, "minecraft:cow": {}, "minecraft:sheep": {},
    }}}));
    const vanilla = new AdmZip();
    vanilla.addFile("data/minecraft/tags/entity_types/farm.json", Buffer.from('{"values":["pig","sheep"]}'));
    const bundle = new AdmZip();
    bundle.addFile(`META-INF/versions/${version}/server-${version}.jar`, vanilla.toBuffer());
    bundle.writeZip(join(dir, "server.jar"));
    const tag = (json: string) => readEntityTypeTag(Buffer.from(json), "test:tag");
    const packs = [
      {name: "low", entityTypeTags: {"minecraft:farm": tag('{"replace":true,"values":["cow"]}'),
        "test:nested": tag('{"values":["#farm",{"id":"test:absent","required":false}]}'),
        "test:missing": tag('{"values":["test:absent"]}'),
      }},
      {name: "high", entityTypeTags: {"minecraft:farm": tag('{"values":["pig"]}')}},
    ];
    const diagnostics: EntityTypeTagDiagnostic[] = [];
    const result = collectEntityTypeTags({
      world: dir, dataVersion, datapacks: [], enabled: [], disabled: [],
      packOrder: [{builtin: "vanilla"}, {datapack: 0}, {datapack: 1}],
    }, grammar, packs, diagnostics);
    expect(result?.tags).toEqual({"minecraft:farm": ["minecraft:cow", "minecraft:pig"], "test:nested": ["minecraft:cow", "minecraft:pig"]});
    expect(diagnostics).toEqual([{pack: "low", path: "test:missing", reason: "entity type tag not loaded", error: "test:absent"}]);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
