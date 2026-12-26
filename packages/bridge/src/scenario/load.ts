// scenarios/ のシナリオと正解データの読み書き。
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { repoRoot } from "../paths.ts";
import { legacyCarpetVersions } from "./legacy-carpet-versions.ts";
import type { NormalizedState, Scenario } from "./types.ts";

/** JE2BE_SCENARIOS_DIR でリポジトリの外のシナリオを選べる。利用者の作品の断片をリポジトリに置かずに照合するため（#902） */
export const scenariosDir = process.env.JE2BE_SCENARIOS_DIR ? resolve(process.env.JE2BE_SCENARIOS_DIR) : join(repoRoot, "scenarios");

export interface Golden {
  /** 記録に使った Java 版サーバー */
  java: string;
  state: NormalizedState;
}

/** scenarios/ 以下のシナリオを読む。id は scenarios/ からの相対パス（拡張子なし） */
export function loadScenarios(dir = scenariosDir): (Scenario & { id: string })[] {
  if (!existsSync(dir)) return [];
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => {
      const p = join(d, n);
      return statSync(p).isDirectory() ? walk(p) : n.endsWith(".json") && !/\.java(?:\.\d+\.\d+(?:\.\d+)?)?\.json$/.test(n) ? [p] : [];
    });
  return walk(dir)
    .sort()
    .map((p) => {
      const s = { ...(JSON.parse(readFileSync(p, "utf8")) as Scenario), id: relative(dir, p).replace(/\.json$/, "") };
      const packs = s.java?.enabledPacks ?? [];
      if (s.java && (typeof s.java.version !== "string" || !/^\d+\.\d+(?:\.\d+)?$/.test(s.java.version) || !Array.isArray(packs)
        || new Set(packs).size !== packs.length || packs.some(id => typeof id !== "string" || !/^[a-z0-9_.-]+$/.test(id) || id === "vanilla")
        || s.bedrockRuntime || (s.players && !legacyCarpetVersions.includes(s.java.version)))) {
        throw new Error(`${s.id}: java は version と、vanilla 以外の組み込みのパック（enabledPacks）で書く。bedrockRuntime との併用はできない。players は ${legacyCarpetVersions.join("・")} だけで使える`);
      }
      if (s.players && (!s.players.length || new Set(s.players).size !== s.players.length || s.players.some(name => !/^[a-z0-9_]{1,16}$/i.test(name)))) {
        throw new Error(`${s.id}: players は重複しないプレイヤー名の配列で書く`);
      }
      if (s.play?.some((a) => "restart" in a) || s.bedrock?.actions?.some((a) => "restart" in a)
        || (s.actions.some((a) => "restart" in a) && !s.bedrockPending && s.bedrockRuntime !== "actions")) {
        throw new Error(`${s.id}: restart は bedrockPending か bedrockRuntime "actions" の actions 専用`);
      }
      const inputs = [...s.actions, ...(s.bedrock?.actions ?? [])].some((a) => "input" in a);
      if (inputs || s.play?.some((a) => "input" in a && !s.players?.includes(a.input.player)) || (s.observe.inputs && !s.play?.some((a) => "input" in a))) {
        throw new Error(`${s.id}: input は play 専用で、players に書いたプレイヤーの入力。observe.inputs には input が必要`);
      }
      if ([...s.actions, ...(s.bedrock?.actions ?? [])].some((a) => "interact" in a)
        || s.play?.some((a) => "interact" in a && (!s.players?.includes(a.interact.player) || !/^[\w.+-]+$/.test(a.interact.tag)))) {
        throw new Error(`${s.id}: interact は play 専用で、players に書いたプレイヤーがタグで選ぶエンティティを右クリックする`);
      }
      if ([...s.actions, ...(s.bedrock?.actions ?? [])].some((a) => "useOn" in a) || s.play?.some((a) => "useOn" in a && !s.players?.includes(a.useOn.player))) {
        throw new Error(`${s.id}: useOn は play 専用で、players に書いたプレイヤーがブロックの位置を右クリックする`);
      }
      if (s.bedrockRewrite && (!s.play || typeof s.bedrockRewrite.script !== "string" || !Array.isArray(s.bedrockRewrite.functions))) {
        throw new Error(`${s.id}: bedrockRewrite は play と一緒に、script と functions を書く`);
      }
      if (s.chainRoute !== undefined && (!s.play || !["native", "runtime"].includes(s.chainRoute))) {
        throw new Error(`${s.id}: chainRoute は play と一緒に native か runtime で書く`);
      }
      if (s.loadedDimensions && (s.bedrockRuntime !== "actions" || !s.loadedDimensions.length
        || new Set(s.loadedDimensions).size !== s.loadedDimensions.length
        || s.loadedDimensions.some(d => !["nether", "the_end"].includes(d)))) {
        throw new Error(`${s.id}: loadedDimensions は runtime actions の nether/the_end の観測範囲`);
      }
      if (s.bedrockRuntime !== undefined) {
        if (!["load-tick", "actions", "tick-end"].includes(s.bedrockRuntime) || !s.datapack || (s.bedrockRuntime !== "actions" && !s.observe.storage?.length)
          || s.bedrockPending !== undefined || s.bedrock || s.play) {
          throw new Error(`${s.id}: bedrockRuntime には datapack と observe.storage が必要。bedrockPending、bedrock、play との併用はできない`);
        }
      } else if (s.bedrockPending !== undefined) {
        if (typeof s.bedrockPending !== "string" || !s.bedrockPending.trim() || s.bedrock || s.play || s.knownDiffs) {
          throw new Error(`${s.id}: bedrockPending には理由が必要。bedrock、play、knownDiffs との併用はできない`);
        }
        // A reason without an owner outlives the work it names and hides the missing BE comparison (#584).
        if (!/#\d+/.test(s.bedrockPending)) {
          throw new Error(`${s.id}: bedrockPending の理由には受け持ちの Issue 番号（#数字）を書く`);
        }
      } else if (s.observe.storage || (s.datapack && !s.play)) {
        // play は変換後の BE をそのまま動かすので、データパックはランタイムで動く。BE の観測はスコアとブロックだけ（#375）
        throw new Error(`${s.id}: observe.storage には bedrockPending か bedrockRuntime、play のない datapack には bedrockPending が必要`);
      }
      return s;
    });
}

/**
 * ボタンで操作する検証用マップ（playtest.servers.test.ts）にするシナリオ。
 * BE 側だけを書き直すシナリオ（bedrockRewrite）も、元のまま変換するマップには入れない（#1152）。
 * 作品の版（java）のシナリオも、検証用マップは固定版で作るので入れない（#1448）。
 * プレイヤーが入力するコマンド（input）はボタンにできないので、そのシナリオ自体の照合だけで確かめる（#724）。
 */
export function loadPlaytestScenarios(dir = scenariosDir): (Scenario & { id: string })[] {
  return loadScenarios(dir).filter((s) => s.play?.length && !s.bedrockRewrite && !s.java && !s.play.some((a) => "input" in a || "interact" in a || "useOn" in a));
}

export function goldenPath(s: Scenario, dir = scenariosDir, version?: string): string {
  if (version && !/^\d+\.\d+(?:\.\d+)?$/.test(version)) throw new Error("Invalid Java version");
  return join(dir, `${s.id}.java${version ? `.${version}` : ""}.json`);
}

export function readGolden(s: Scenario, dir = scenariosDir, version?: string): Golden | undefined {
  const p = goldenPath(s, dir, version);
  return existsSync(p) ? (JSON.parse(readFileSync(p, "utf8")) as Golden) : undefined;
}

export function writeGolden(s: Scenario, golden: Golden, dir = scenariosDir, version?: string): void {
  writeFileSync(goldenPath(s, dir, version), JSON.stringify(golden, null, 2) + "\n");
}

/**
 * CI のジョブで動かすシナリオと、Java の照合を省くシナリオ（#1331）。
 * JE2BE_SCENARIO_IDS がなければ全件。JE2BE_SCENARIO_SKIP_JAVA（ID の JSON 配列）がなければ Java も全件流す。
 * 省く指定は動かすシナリオの中に限り、版別の記録（Java だけを流す）とは併用できない。BE の照合は減らさない。
 */
export function selectScenarios<T extends { id?: string }>(scenarios: T[], env: NodeJS.ProcessEnv = process.env): { selected: T[]; skipJava: Set<string> } {
  const list = (name: string): string[] | undefined => {
    const value = env[name];
    if (!value) return undefined;
    const ids = JSON.parse(value) as unknown;
    if (!Array.isArray(ids) || !ids.length || ids.some((id) => typeof id !== "string")) throw new Error(`Invalid ${name}`);
    return ids as string[];
  };
  const ids = list("JE2BE_SCENARIO_IDS");
  const selected = ids ? scenarios.filter(({ id }) => id !== undefined && ids.includes(id)) : scenarios;
  if (ids && selected.length !== ids.length) throw new Error("Invalid scenario selection");
  const skipJava = new Set(list("JE2BE_SCENARIO_SKIP_JAVA") ?? []);
  if (skipJava.size && env.JE2BE_JAVA_VERSION) throw new Error("JE2BE_SCENARIO_SKIP_JAVA cannot be used with JE2BE_JAVA_VERSION");
  const unknown = [...skipJava].filter((id) => !selected.some((s) => s.id === id));
  if (unknown.length) throw new Error(`JE2BE_SCENARIO_SKIP_JAVA has unselected scenarios: ${unknown.join(", ")}`);
  return { selected, skipJava };
}
