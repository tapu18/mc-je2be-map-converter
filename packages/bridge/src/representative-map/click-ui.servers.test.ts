import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { NormalizedState } from "../scenario/types.ts";
import { clickUiGate, clickUiMap, representativeMap } from "./click-ui.ts";
import { runRepresentativeMap } from "./run.ts";
import { assertBedrockBaseline } from "./bedrock-baseline.ts";

test("representative click UI records trigger locks, player function and actual sign use", async () => {
  // The standalone section must also fit beside the other six sections.
  const { bounds } = clickUiMap.sections[0]!;
  expect(representativeMap.sections.at(-1)).toBe(clickUiMap.sections[0]);
  for (const section of representativeMap.sections.slice(0, -1)) {
    const overlaps = bounds.from.every((value, i) => value <= section.bounds.to[i]! && bounds.to[i]! >= section.bounds.from[i]!);
    expect(overlaps, `click-ui overlaps ${section.id}`).toBe(false);
  }
  const temporary = mkdtempSync(join(tmpdir(), "je2be-click-ui-"));
  try {
    const output = join(temporary, "click-ui");
    const result = await runRepresentativeMap(clickUiMap, output);
    const actual = readFileSync(join(output, "java.json"), "utf8");
    const [{ checkpoints }] = JSON.parse(actual) as [{ checkpoints: { id: string; state: NormalizedState }[] }];
    const byId = new Map(checkpoints.map(c => [c.id, c.state]));
    const initial = byId.get("initial")!;
    expect(initial.scores?.repr_stage).toEqual({ stage: 6 });
    expect(initial.scores?.repr_click).toEqual({ actor: 0, chat: 0, sign: 0, direct: 0, rewards: 0, cleared: 0 });
    expect(byId.get("invalid")).toEqual(initial);
    expect(byId.get("locked-after-invalid")).toEqual(initial);
    expect(byId.get("chat")?.scores?.repr_click).toEqual({ ...initial.scores!.repr_click, chat: 1 });
    expect(byId.get("chat-repeat")).toEqual(byId.get("chat"));
    expect(byId.get("direct")?.scores?.repr_click).toEqual({ actor: 1, chat: 1, sign: 0, direct: 3, rewards: 1, cleared: 0 });
    expect(byId.get("direct-repeat")).toEqual(byId.get("direct"));
    const completed = byId.get("sign")!;
    expect(completed.scores?.repr_click).toEqual({ actor: 1, chat: 1, sign: 2, direct: 3, rewards: 1, cleared: 1 });
    expect(completed.scores?.repr_stage).toEqual({ stage: 7 });
    expect(completed.blocks?.[clickUiGate.join(",")]).toBe("minecraft:air");
    expect(completed.blocks?.["15,-58,19"]).toBe("minecraft:gold_block");
    expect(byId.get("completed-repeat")).toEqual(completed);
    expect(byId.get("exit")).toEqual(completed);

    const golden = new URL("./click-ui.java.json", import.meta.url);
    if (process.env.JE2BE_RECORD === "1") writeFileSync(golden, actual);
    expect(actual).toBe(readFileSync(golden, "utf8"));

    const bedrock = result.sections[0]!;
    if (!("checkpoints" in bedrock)) throw Error(JSON.stringify(bedrock));
    expect(bedrock.checkpoints.map(c => c.id)).toEqual(checkpoints.map(c => c.id));
    // The direct function choice runs through the runtime as the GameTest player, the typed
    // trigger through /je2be:trigger (#724), and the sign by the GameTest player's right click (#746).
    // The form click (#590) stays unexecuted.
    expect(bedrock.checkpoints.find(c => c.id === "sign")!.state.scores!.repr_click!.sign).toBe(2);
    const direct = bedrock.checkpoints.find(c => c.id === "direct")!.state.scores!.repr_click!;
    expect({ actor: direct.actor, direct: direct.direct, rewards: direct.rewards }).toEqual({ actor: 1, direct: 3, rewards: 1 });
    assertBedrockBaseline(bedrock);
    if (process.env.JE2BE_RECORD === "1") {
      writeFileSync(new URL("./click-ui.bedrock.json", import.meta.url), JSON.stringify({
        inputStatus: "一部実行", reason: "関数の選択はランタイムの je2be:run で GameTest のプレイヤーを実行者として再生する。チャット経路の trigger は変換後の入口 /je2be:trigger を GameTest のプレイヤー本人の runCommand で実行する (#724)。看板は GameTest のプレイヤーが棒を持って右クリック (useItemOnBlock) し、変換済みのクリック命令を実行する (#746)。フォームの実選択は #590。",
        status: bedrock.status,
        initial: bedrock.checkpoints[0]!.state,
        final: bedrock.checkpoints.at(-1)!.state,
        checkpoints: bedrock.checkpoints.map(({ id, comparison }) => ({ id, passed: comparison.passed })),
      }, null, 2) + "\n");
    }
    console.log(`click-ui: BDS ${bedrock.status}; ${result.elapsedMs} ms`);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
