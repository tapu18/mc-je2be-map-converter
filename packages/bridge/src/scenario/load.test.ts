import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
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
