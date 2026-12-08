// そろえた結果どうしを比べ、差分と比べられなかった値を返す。サーバーに依存しない純粋な関数。
import { isDeepStrictEqual } from "node:util";
import { parseJavaBlock } from "./normalize.ts";
import type { CompareResult, Diff, NormalizedState } from "./types.ts";

type Unmapped = { unmapped: string; candidates?: string[] };
const isUnmapped = (v: unknown): v is Unmapped => v !== null && typeof v === "object" && "unmapped" in v;

/** 候補で値が分かれる状態。BE の観測だけではこれらを比べられない */
function ambiguousStates(candidates: string[]): string[] {
  const parsed = candidates.map((c) => parseJavaBlock(c).states);
  const keys = [...new Set(parsed.flatMap((states) => Object.keys(states)))].sort();
  return keys.filter((k) => parsed.some((states) => states[k] !== parsed[0]![k]));
}

function compareMaps<T>(prefix: string, java: Record<string, T> | undefined, bedrock: Record<string, T> | undefined, diffs: Diff[], incomparable?: string[]): void {
  const keys = new Set([...Object.keys(java ?? {}), ...Object.keys(bedrock ?? {})]);
  for (const k of [...keys].sort()) {
    const j = java?.[k];
    const b = bedrock?.[k];
    if (isUnmapped(b)) {
      // 一意に戻せなくても、Java の状態が BE の状態に対応する候補に入らなければ差分にする
      if (b.candidates && !(typeof j === "string" && b.candidates.includes(j))) diffs.push({ path: `${prefix}.${k}`, java: j, bedrock: b });
      else incomparable?.push(`${prefix}.${k}: ${b.unmapped}${b.candidates ? ` (not comparable: ${ambiguousStates(b.candidates).join(",")})` : ""}`);
      continue;
    }
    if (JSON.stringify(j) !== JSON.stringify(b)) diffs.push({ path: `${prefix}.${k}`, java: j, bedrock: b });
  }
}

// Java は観測まで freeze できるが、BE はコマンド・観測要求の間も tick が進む。
const EFFECT_TICK_TOLERANCE = 10;

function compareEffects(java: NormalizedState["entityEffects"], bedrock: NormalizedState["entityEffects"], diffs: Diff[]): void {
  for (const tag of new Set([...Object.keys(java ?? {}), ...Object.keys(bedrock ?? {})])) {
    const javaEffects = java?.[tag];
    const bedrockEffects = bedrock?.[tag];
    for (const id of new Set([...Object.keys(javaEffects ?? {}), ...Object.keys(bedrockEffects ?? {})])) {
      const j = javaEffects?.[id];
      const b = bedrockEffects?.[id];
      const path = `entityEffects.${tag}.${id}`;
      if (!j || !b) {
        if (j !== b) diffs.push({ path, java: j, bedrock: b });
        continue;
      }
      if (j.amplifier !== b.amplifier) diffs.push({ path: `${path}.amplifier`, java: j.amplifier, bedrock: b.amplifier });
      const close = j.duration >= 0 && b.duration >= 0 && Math.abs(j.duration - b.duration) <= EFFECT_TICK_TOLERANCE;
      if (j.duration !== b.duration && !close) diffs.push({ path: `${path}.duration`, java: j.duration, bedrock: b.duration });
    }
  }
}

// BE は座標を float で持つ。向きも float で、Java の保存値と小数の端数がずれる
const POSE_TOLERANCE = 0.01;

function comparePoses(java: NormalizedState["entityPoses"], bedrock: NormalizedState["entityPoses"], diffs: Diff[]): void {
  for (const tag of [...new Set([...Object.keys(java ?? {}), ...Object.keys(bedrock ?? {})])].sort()) {
    const j = java?.[tag];
    const b = bedrock?.[tag];
    const path = `entityPoses.${tag}`;
    if (!j || !b) {
      if (j !== b) diffs.push({ path, java: j, bedrock: b });
      continue;
    }
    if (j.pos.some((v, i) => Math.abs(v - b.pos[i]!) > POSE_TOLERANCE)) diffs.push({ path: `${path}.pos`, java: j.pos, bedrock: b.pos });
    const yaw = Math.abs(j.rot[1] - b.rot[1]) % 360;
    if (Math.abs(j.rot[0] - b.rot[0]) > POSE_TOLERANCE || Math.min(yaw, 360 - yaw) > POSE_TOLERANCE) {
      diffs.push({ path: `${path}.rot`, java: j.rot, bedrock: b.rot });
    }
  }
}

export function compareStates(java: NormalizedState, bedrock: NormalizedState): CompareResult {
  const diffs: Diff[] = [];
  const incomparable: string[] = [];
  for (const obj of new Set([...Object.keys(java.scores ?? {}), ...Object.keys(bedrock.scores ?? {})])) {
    compareMaps(`scores.${obj}`, java.scores?.[obj], bedrock.scores?.[obj], diffs);
  }
  for (const id of new Set([...Object.keys(java.storage ?? {}), ...Object.keys(bedrock.storage ?? {})])) {
    const j = java.storage?.[id];
    const b = bedrock.storage?.[id];
    if (isDeepStrictEqual(j, b)) continue;
    // Compare a compound root per key so a known difference in one entry cannot hide another.
    const compound = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
    if (!compound(j) || !compound(b)) { diffs.push({ path: `storage.${id}`, java: j, bedrock: b }); continue; }
    for (const key of [...new Set([...Object.keys(j), ...Object.keys(b)])].sort()) {
      if (!isDeepStrictEqual(j[key], b[key])) diffs.push({ path: `storage.${id}.${key}`, java: j[key], bedrock: b[key] });
    }
  }
  for (const name of new Set([...Object.keys(java.players ?? {}), ...Object.keys(bedrock.players ?? {})])) {
    compareMaps(`players.${name}`, java.players?.[name] as unknown as Record<string, unknown>, bedrock.players?.[name] as unknown as Record<string, unknown>, diffs);
  }
  if (!isDeepStrictEqual(java.worldSpawn, bedrock.worldSpawn)) diffs.push({path: "worldSpawn", java: java.worldSpawn, bedrock: bedrock.worldSpawn});
  compareMaps("blocks", java.blocks, bedrock.blocks, diffs, incomparable);
  compareMaps("blockText", java.blockText, bedrock.blockText, diffs);
  compareMaps("entities", java.entities, bedrock.entities, diffs);
  compareMaps("entityDetails", java.entityDetails, bedrock.entityDetails, diffs);
  compareEffects(java.entityEffects, bedrock.entityEffects, diffs);
  comparePoses(java.entityPoses, bedrock.entityPoses, diffs);
  for (let i = 0; i < Math.max(java.inputs?.length ?? 0, bedrock.inputs?.length ?? 0); i++) {
    if (java.inputs?.[i] !== bedrock.inputs?.[i]) diffs.push({ path: `inputs.${i}`, java: java.inputs?.[i], bedrock: bedrock.inputs?.[i] });
  }
  return { diffs, incomparable };
}

/** 既知の差分を除いた、説明のない差分 */
export function unexpectedDiffs(result: CompareResult, known: Record<string, string> = {}): Diff[] {
  return result.diffs.filter((d) => !(d.path in known));
}

export function formatDiffs(diffs: Diff[]): string {
  return diffs.map((d) => `  ${d.path}: java=${JSON.stringify(d.java)} bedrock=${JSON.stringify(d.bedrock)}`).join("\n");
}

/** 必須の観測が欠落・比較不能なら、差分が0件でも成功としない。 */
export function assessComparison(java: NormalizedState, bedrock: NormalizedState, required: string[] = [], known: Record<string, string> = {}) {
  if (required.some(path => !path.trim()) || new Set(required).size !== required.length) throw new Error("required observations must be nonempty unique paths");
  const compared = compareStates(java, bedrock);
  // A known difference below a compound diff splits it per key, so one known entry cannot hide another (#584).
  const compound = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v) && !isUnmapped(v);
  const split = (d: Diff): Diff[] => !compound(d.java) || !compound(d.bedrock) || !Object.keys(known).some(k => k.startsWith(d.path + "."))
    ? [d]
    : [...new Set([...Object.keys(d.java), ...Object.keys(d.bedrock)])].sort()
      .filter(key => !isDeepStrictEqual((d.java as Record<string, unknown>)[key], (d.bedrock as Record<string, unknown>)[key]))
      .flatMap(key => split({ path: `${d.path}.${key}`, java: (d.java as Record<string, unknown>)[key], bedrock: (d.bedrock as Record<string, unknown>)[key] }));
  const result = { ...compared, diffs: compared.diffs.flatMap(split) };
  const values = (state: NormalizedState): Map<string, unknown> => {
    const out = new Map<string, unknown>();
    const visit = (value: unknown, path: string): void => {
      if (value === undefined) return;
      out.set(path, value);
      if (value && typeof value === "object" && !("unmapped" in value)) for (const [key, v] of Object.entries(value)) visit(v, path ? `${path}.${key}` : key);
    };
    visit(state, "");
    return out;
  };
  const j = values(java), b = values(bedrock);
  const within = (path: string, parent: string): boolean => path === parent || path.startsWith(parent + ".");
  // "blocks.x,y,z.状態" は1つのブロック状態だけを必須にする。BE から一意に戻せないブロックでは、
  // 同じ座標で必須にしていない状態を Java と同じと仮定して、必須の状態が決まるかを見る。仮定した状態は assumed に残す
  const blockState = (path: string) => {
    const m = /^blocks\.([^.]+)\.([^.]+)$/.exec(path);
    if (!m) return undefined;
    const [, pos, key] = m as unknown as [string, string, string];
    const jb = java.blocks?.[pos], bb = bedrock.blocks?.[pos];
    const status = (s: "missing" | "incomparable" | "different" | "matched", assumed: string[] = []) => ({
      path, status: s === "different" && `blocks.${pos}` in known ? "known-difference" as const : s, ...(assumed.length ? { assumed } : {}),
    });
    if (typeof jb !== "string" || !(key in parseJavaBlock(jb).states) || bb === undefined) return status("missing");
    const javaBlock = parseJavaBlock(jb);
    if (typeof bb === "string") {
      const b = parseJavaBlock(bb);
      return status(!(key in b.states) ? "missing" : b.id !== javaBlock.id || b.states[key] !== javaBlock.states[key] ? "different" : "matched");
    }
    if (!bb.candidates) return status("incomparable");
    if (!bb.candidates.includes(jb)) {
      // Java の状態が候補になくても、候補すべてがその状態で Java と同じなら一致とする。扉の open だけが違えば half は一致（#695）。
      // 差分は blocks の diffs に残る
      const same = bb.candidates.map(parseJavaBlock).every((c) => c.id === javaBlock.id && c.states[key] === javaBlock.states[key]);
      return status(same ? "matched" : "different");
    }
    const requiredHere = new Set(required.flatMap((p) => p.startsWith(`blocks.${pos}.`) ? [p.slice(`blocks.${pos}.`.length)] : []));
    // 必須の状態だけが違う候補が残れば、その状態は BE から決まらない
    const rivals = bb.candidates.map(parseJavaBlock).filter((c) => c.states[key] !== javaBlock.states[key]);
    const free = (c: { id: string; states: Record<string, string> }) => [
      ...(c.id === javaBlock.id ? [] : ["id"]),
      ...Object.keys({ ...c.states, ...javaBlock.states }).filter((k) => c.states[k] !== javaBlock.states[k] && !requiredHere.has(k)),
    ];
    if (rivals.some((c) => free(c).length === 0)) return status("incomparable");
    return status("matched", [...new Set(rivals.flatMap(free))].sort());
  };
  const checks = required.map(path => {
    const block = blockState(path);
    if (block) return block;
    const diffs = result.diffs.filter(d => within(d.path, path));
    const incomparable = result.incomparable.some(p => within(p.split(": ")[0]!, path));
    const status: "missing" | "incomparable" | "known-difference" | "different" | "matched" = !j.has(path) || !b.has(path) ? "missing" : incomparable ? "incomparable"
      : diffs.length ? diffs.every(d => d.path in known) ? "known-difference" : "different" : "matched";
    return { path, status };
  });
  const counts = { matched: 0, "known-difference": 0, different: 0, incomparable: 0, missing: 0 };
  for (const check of checks) counts[check.status]++;
  return {
    ...result, checks, required: counts,
    passed: unexpectedDiffs(result, known).length === 0 && counts.different === 0 && counts.incomparable === 0 && counts.missing === 0,
    completeMatch: required.length > 0 && counts.matched === required.length && result.diffs.length === 0 && result.incomparable.length === 0,
  };
}
