import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "vitest";
import type { NormalizedState } from "../scenario/types.ts";
import { assertBedrockBaseline } from "./bedrock-baseline.ts";
import { runRepresentativeMap, type RepresentativeMap } from "./run.ts";

type Recording = { id: string; checkpoints: { id: string; state: NormalizedState }[] };

const golden = (id: string) => new URL(`./${id}.java.json`, import.meta.url);

export function assertRoomRecording(recording: Recording): void {
  const expected = JSON.parse(readFileSync(golden(recording.id), "utf8")) as Recording[];
  expect(recording, recording.id).toEqual(expected[0]);
}

export async function testRoom(
  map: RepresentativeMap,
  assertJava: (states: Record<string, NormalizedState>) => void,
): Promise<void> {
  const temp = mkdtempSync(join(tmpdir(), "je2be-repr-room-"));
  try {
    const output = join(temp, "map");
    const result = await runRepresentativeMap(map, output);
    const source = readFileSync(join(output, "java.json"), "utf8");
    const [recording] = JSON.parse(source) as [Recording];
    assertJava(Object.fromEntries(recording.checkpoints.map(({ id, state }) => [id, state])));
    if (process.env.JE2BE_RECORD === "1") writeFileSync(golden(recording.id), source);
    assertRoomRecording(recording);
    const [section] = result.sections;
    if (!section || !("checkpoints" in section)) throw new Error(JSON.stringify(section));
    assertBedrockBaseline(section);
    expect(section.status).toBe("一致");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
