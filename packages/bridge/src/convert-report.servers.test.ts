// 作者が読む変換レポート（#351）。Java で保存したワールドを CLI と同じ経路で変換し、Markdown の場所と理由を確かめる。
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertOutput, javaGrammarSources, setupJavaGrammar, type ConvertReport, type ReportWarning } from "@je2be/converter";
import { expect, it } from "vitest";
import { paths } from "./paths.ts";
import { rewriteResources } from "./rewrite-resources.ts";
import { loadScenarioDatapack, startScenarioJava } from "./scenario/datapack.ts";

const config = JSON.parse(readFileSync(new URL("../../../tools/servers.json", import.meta.url), "utf8")) as { java: { version: string; dataVersion: number }; chunker: { version: string } };

it("reports command block, data pack function and display appearance limitations with Java locations and Japanese reasons", async () => {
  const source = javaGrammarSources().find(s => s.version === config.java.version);
  if (!source) throw new Error("fixed grammar source missing");
  await setupJavaGrammar(source);
  await rewriteResources();
  // マクロの値でコマンド名が変わる行は Java では読み込めるが、事前に変換できない。
  const dynamicBlock = "$setblock ~ ~ ~ $(block) keep";
  const pack = { functions: {
    "demo:macro": ["$$(command) hello", dynamicBlock],
    "demo:caller": ['function demo:macro {command:"say",block:"minecraft:stone"}'],
  } };
  const java = await startScenarioJava(pack);
  const work = mkdtempSync(join(tmpdir(), "je2be-convert-report-"));
  try {
    await loadScenarioDatapack(java, pack, []);
    const command = 'tellraw @a {"keybind":"key.jump"}';
    expect(await java.exec(`setblock 2 -60 2 minecraft:command_block{Command:'${command}'}`)).toMatch(/Changed the block/);
    expect(await java.exec("setblock 3 -60 2 minecraft:command_block{Command:'function demo:caller'}")).toMatch(/Changed the block/);
    expect(await java.exec("summon minecraft:text_display 5 -60 5")).toMatch(/Summoned/);
    expect(await java.exec("summon minecraft:interaction 6 -60 6")).toMatch(/Summoned/);
    // 保存済みチームは移さず、名前と設定を警告する（#642）。
    for (const line of ["team add foes", "team modify foes friendlyFire false", "team modify foes color dark_red", 'team modify foes prefix "[F] "', "team join foes #member"]) await java.exec(line);
    // 保存済みの目的変数は、未対応の判定基準とハート表示だけを警告する（#855）。
    for (const line of ["hp health", "steps minecraft.custom:minecraft.walk_one_cm", "deaths deathCount", "press trigger", "plain dummy"]) await java.exec(`scoreboard objectives add ${line}`);
    await java.dump({});
    await java.stop();
    cpSync(java.worldDirectory, join(work, "java"), { recursive: true });
    const result = convertOutput(join(work, "java"), join(work, "out.mcworld"), { java: paths.java, chunker: join(paths.servers, "tools", `chunker-cli-${config.chunker.version}.jar`) });
    expect(result.markdown).toBe(join(work, "out.mcworld.report.md"));
    const md = readFileSync(result.markdown, "utf8");
    const json = JSON.parse(readFileSync(result.report, "utf8")) as ConvertReport & { warnings: ReportWarning[] };
    expect(json.warnings.map(w => w.code)).not.toContain("UNCLASSIFIED");
    expect(json.warnings.map(w => w.code)).toEqual(expect.arrayContaining(["CMD_NOT_NATIVE", "DP_MACRO_SHAPE", "ENTITY_DISPLAY_APPEARANCE"]));
    expect(json.warnings).toContainEqual(expect.objectContaining({
      code: "DP_MACRO_ARGUMENT_TYPE", where: expect.stringContaining("data/demo/function/macro.mcfunction:2"), what: dynamicBlock,
    }));
    expect(json.commands?.commandBlocks.find(block => block.java === "function demo:caller")?.bedrock).toMatch(/^je2be:run /);
    expect(md).toMatch(/\| minecraft:overworld \(2, -60, 2\) \| `tellraw @a \{"keybind":"key\.jump"\}` \| [^|]*[ぁ-んァ-ヶ一-龠][^|]* \|/);
    expect(md).toMatch(/\| je2be-scenario data\/demo\/function\/macro\.mcfunction:1[^|]* \| `\$\$\(command\) hello` \| マクロの値によってコマンドの形が変わり得る/);
    expect(md).toMatch(/\| minecraft:overworld \(5\.50, -60, 5\.50\) \| `minecraft:text_display[^`]* の display` \| 表示エンティティは位置・タグ・NBT を保持し、対応する見た目を近似する（詳細: 表示エンティティの見た目: 文字は TextPrimitive で近似する[^|]* \|[^|]* \| ENTITY_DISPLAY_APPEARANCE \|/);
    expect(md).toMatch(/\| チーム foes \| `メンバー 1、friendlyFire=false、color=dark_red、prefix=\[F\] ` \| [^|]*BE ワールドに移していない[^|]* \|[^|]*\| SCORE_TEAM_UNSUPPORTED \|/);
    expect(json.warnings.filter(w => w.code === "SCORE_TEAM_UNSUPPORTED")).toHaveLength(1);
    const unsupported = json.warnings.filter(w => ["SCORE_CRITERION_UNSUPPORTED", "SCORE_RENDER_TYPE_UNSUPPORTED"].includes(w.code)).map(w => `${w.where} ${w.what}`);
    expect(unsupported.sort()).toEqual(["スコア hp 判定基準 health", "スコア hp 描画の種類 hearts", "スコア steps 判定基準 minecraft.custom:minecraft.walk_one_cm"]);
    for (const code of ["SCORE_CRITERION_UNSUPPORTED", "SCORE_RENDER_TYPE_UNSUPPORTED"]) expect(md).toContain(`| ${code} |`);
    expect(md).toContain("未検証");
    expect(md).toContain("minecraft:interaction");
    expect(md).toContain(`入力の版: DataVersion ${config.java.dataVersion}`);
    for (const english of ["macro hole", "command parse failed", "not supported", "grammar unavailable"]) expect(md).not.toContain(english);
  } finally { await java.stop(); rmSync(work, { recursive: true, force: true }); }
});
