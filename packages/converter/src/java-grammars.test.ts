import AdmZip from "adm-zip";
import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { javaGrammarSources, testableJavaSources, loadGrammarTree, loadJavaGrammars, mojangEulaAccepted, readServerVersionJson, setupJavaGrammar, type JavaGrammarSource } from "./java-grammars.ts";
import { bundledJava } from "./java-runtime.ts";

describe("grammar server source validation", () => {
  it("keeps the versions before 1.20.3 out of the conversion targets (#1665)", () => {
    const targets = javaGrammarSources().map(({ version }) => version);
    expect(targets[0]).toBe("1.20.3");
    expect(testableJavaSources().map(({ version }) => version)).toEqual(["1.20", "1.20.1", "1.20.2", ...targets]);
  });
  const valid: JavaGrammarSource = { version: "1.20.6", url: "https://example.invalid/server.jar", sha1: "0".repeat(40), functionDirectory: "functions" };
  it("rejects paths and invalid hashes before fetching or writing anything", async () => {
    await expect(setupJavaGrammar({ ...valid, version: "../outside" })).rejects.toThrow(/invalid grammar release/);
    await expect(setupJavaGrammar({ ...valid, sha1: "../../cache" })).rejects.toThrow(/invalid grammar server SHA/);
    await expect(setupJavaGrammar({ ...valid, url: "http://example.invalid/server.jar" })).rejects.toThrow(/HTTPS/);
  });
  it("needs explicit consent to the Minecraft EULA before fetching the server", async () => {
    const source = { ...valid, version: "0.0" };
    await expect(setupJavaGrammar(source, { acceptMojangEula: false })).rejects.toThrow(/EULA.*--accept-mojang-eula/);
    expect(mojangEulaAccepted({})).toBe(false);
    expect(mojangEulaAccepted({ JE2BE_ACCEPT_MOJANG_EULA: "0" })).toBe(false);
    expect(mojangEulaAccepted({ JE2BE_ACCEPT_MOJANG_EULA: "1" })).toBe(true);
  });
});

it.each([false, true])("loads copied grammars with legacy paths: %s", (legacy) => {
  const temp = mkdtempSync(join(tmpdir(), "grammar-move-"));
  try {
    const original = join(temp, "original", "servers", "grammars");
    const copied = join(temp, "copied", "servers", "grammars");
    const source = javaGrammarSources()[0]!;
    const reports = join(original, source.version, "generated", "reports");
    mkdirSync(reports, { recursive: true });
    const commands = JSON.stringify({ type: "root", children: {} });
    writeFileSync(join(reports, "commands.json"), commands);
    writeFileSync(join(original, source.version, "grammar.json"), JSON.stringify({
      version: source.version, source, dataVersion: 1, packFormat: 1, packMinor: 0,
      textFormat: "json", commandsSha256: createHash("sha256").update(commands).digest("hex"),
      ...(legacy ? { java: "/missing/java", serverDirectory: "/missing/server", commandsPath: "/missing/commands.json" } : {}),
    }));
    cpSync(original, copied, { recursive: true });
    rmSync(join(temp, "original"), { recursive: true });
    const [grammar] = loadJavaGrammars(copied);
    expect(grammar!.commandsPath).toBe(join(copied, source.version, "generated", "reports", "commands.json"));
    expect(grammar!.serverDirectory).toBe(join(copied, source.version, "server"));
    expect(grammar!.java).toBe(bundledJava(join(temp, "copied", "servers")));
    expect(loadGrammarTree(grammar!)).toEqual(JSON.parse(commands));
  } finally { rmSync(temp, { recursive: true, force: true }); }
});
import { parseCommandTree } from "./java-grammars.ts";

it("reads version.json from the server jar bundled in the distribution", () => {
  const dir = mkdtempSync(join(tmpdir(), "server-jar-"));
  try {
    const inner = new AdmZip();
    inner.addFile("version.json", Buffer.from('{"id":"26.3","world_version":5023}'));
    const outer = new AdmZip();
    outer.addFile("META-INF/versions/26.3/server-26.3.jar", inner.toBuffer());
    outer.addFile("META-INF/libraries/other.jar", Buffer.from("x"));
    const jar = join(dir, "server.jar");
    outer.writeZip(jar);
    expect(readServerVersionJson(jar)).toEqual({ id: "26.3", world_version: 5023 });
    outer.deleteFile("META-INF/versions/26.3/server-26.3.jar");
    outer.writeZip(jar);
    expect(() => readServerVersionJson(jar)).toThrow(/one bundled server jar/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("reads the Java 26.4 argument layout and preserves its long bounds", () => {
  const tree = parseCommandTree('{"type":"root","children":{"value":{"type":"argument","argument":{"type":"minecraft:long","min":9007199254740993,"max":5},"executable":true},"count":{"type":"argument","argument":{"type":"minecraft:integer","min":0}}}}');
  expect(tree.children).toEqual({
    value: { type: "argument", parser: "brigadier:long", properties: { min: 9007199254740993n, max: 5 }, executable: true },
    count: { type: "argument", parser: "brigadier:integer", properties: { min: 0 } },
  });
});

it("preserves long bounds from commands JSON", () => {
  const tree = parseCommandTree('{"type":"root","children":{"value":{"type":"argument","parser":"brigadier:long","properties":{"min":9007199254740993,"max":9223372036854775807}}}}');
  expect(tree.children?.value?.properties).toEqual({min: 9007199254740993n, max: 9223372036854775807n});
});
