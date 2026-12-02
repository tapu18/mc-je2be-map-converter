import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { NormalizedState } from "../scenario/types.ts";
import { representativeMap } from "./entities.ts";
import { clickUiGate, clickUiMap } from "./click-ui.ts";
import { runRepresentativeMap } from "./run.ts";

test("representative click UI records trigger locks, player function and actual sign use", async () => {
  // The standalone section must also fit beside the existing generated rooms.
  const { bounds } = clickUiMap.sections[0]!;
  for (const section of representativeMap.sections) {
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
    // Only the initial state is compared as an end-to-end assertion: no BE
    // player/UI input is dispatched until #416 and the #421 client check.
    expect(bedrock.checkpoints[0]!.comparison.passed).toBe(true);
    if (process.env.JE2BE_RECORD === "1") {
      writeFileSync(new URL("./click-ui.bedrock.json", import.meta.url), JSON.stringify({
        inputStatus: "未実行", reason: "選択実行・看板アクション未実装 (#416)。UI操作の実確認は #421、全体照合は #420。",
        status: bedrock.status,
        initial: bedrock.checkpoints[0]!.state,
        final: bedrock.checkpoints.at(-1)!.state,
        checkpoints: bedrock.checkpoints.map(({ id, comparison }) => ({ id, passed: comparison.passed })),
      }, null, 2) + "\n");
    }
    console.log(`click-ui: BDS ${bedrock.status}; UI inputs unexecuted (#416/#421); ${result.elapsedMs} ms`);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
