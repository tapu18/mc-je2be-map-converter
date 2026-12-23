import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { loadScenarios } from "./load.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, {recursive: true, force: true}); });

function scenarioDir(bedrockPending: string): string {
  const dir = mkdtempSync(join(tmpdir(), "je2be-scenario-load-"));
  dirs.push(dir);
  writeFileSync(join(dir, "pending.json"), JSON.stringify({
    description: "pending", setup: [], actions: [], observe: {storage: ["a:b"]}, bedrockPending,
  }));
  return dir;
}

it("requires an owning Issue number in a bedrockPending reason (#584)", () => {
  expect(() => loadScenarios(scenarioDir("M2 のデータパック実行が未実装"))).toThrow("Issue 番号");
  expect(loadScenarios(scenarioDir("marker の代替（#500）待ち")).map(s => s.id)).toEqual(["pending"]);
});

it("names an owning Issue in every repository scenario left pending on BE (#584)", () => {
  for (const s of loadScenarios()) if (s.bedrockPending !== undefined) expect(s.bedrockPending, s.id).toMatch(/#\d+/);
});

it("reads scenarios from JE2BE_SCENARIOS_DIR so that map excerpts stay outside the repository (#902)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "je2be-scenarios-"));
  try {
    writeFileSync(join(dir, "own.json"), JSON.stringify({ description: "own", setup: [], actions: [], observe: {} }));
    vi.stubEnv("JE2BE_SCENARIOS_DIR", dir);
    vi.resetModules();
    const own = await import("./load.ts");
    const [scenario, ...rest] = own.loadScenarios();
    expect(rest).toEqual([]);
    expect(own.goldenPath(scenario!)).toBe(join(dir, "own.java.json"));
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("accepts useOn only in play, by a listed player (#1222)", () => {
  const load = (scenario: object) => {
    const dir = mkdtempSync(join(tmpdir(), "je2be-scenario-load-"));
    dirs.push(dir);
    writeFileSync(join(dir, "use.json"), JSON.stringify({ description: "use", setup: [], actions: [], observe: {}, players: ["bot"], ...scenario }));
    return () => loadScenarios(dir);
  };
  const use = (player: string) => ({ useOn: { player, block: [1, 2, 3], face: "up" } });
  expect(load({ play: [use("bot")] })()).toHaveLength(1);
  expect(load({ play: [use("other")] })).toThrow("useOn");
  expect(load({ actions: [use("bot")] })).toThrow("useOn");
});
it("accepts interact only in play, by a listed player, on a plain tag (#1182)", () => {
  const load = (scenario: object) => {
    const dir = mkdtempSync(join(tmpdir(), "je2be-scenario-load-"));
    dirs.push(dir);
    writeFileSync(join(dir, "click.json"), JSON.stringify({ description: "click", setup: [], actions: [], observe: {}, players: ["bot"], ...scenario }));
    return () => loadScenarios(dir);
  };
  const click = (player: string, tag = "golem") => ({ interact: { player, tag } });
  expect(load({ play: [click("bot")] })()).toHaveLength(1);
  expect(load({ play: [click("other")] })).toThrow("interact");
  expect(load({ play: [click("bot", "a] @e[")] })).toThrow("interact");
  expect(load({ actions: [click("bot")] })).toThrow("interact");
});
