// シナリオの Java 側を動かす版（#1448）。固定版の代わりに、作品の版と有効パックのサーバーを使う。
import { testableJavaSources, setupJavaGrammar } from "@je2be/converter";
import type { ScenarioJavaVersion } from "./datapack.ts";
import { setupLegacyCarpet } from "./legacy-carpet.ts";
import type { ScenarioJava } from "./types.ts";

/**
 * tools/java-grammars.json か固定版の Java サーバーを、なければ取得して使えるようにする。未指定なら undefined（固定版）。
 * players は、試験プレイヤーを使えるその版の Carpet のサーバーを返す（#1630）
 */
export async function scenarioJavaVersion(java: ScenarioJava | undefined, players = false): Promise<ScenarioJavaVersion | undefined> {
  if (!java) return undefined;
  const source = testableJavaSources().find(({ version }) => version === java.version);
  if (!source) throw new Error(`Java ${java.version} は tools/java-grammars.json にない`);
  const grammar = await setupJavaGrammar(source);
  return {
    runtime: { java: grammar.java, serverDirectory: players ? await setupLegacyCarpet(java.version) : grammar.serverDirectory }, packFormat: grammar.packFormat, packMinor: grammar.packMinor,
    functionDirectory: grammar.source.functionDirectory, enabledPacks: java.enabledPacks ?? [],
  };
}
