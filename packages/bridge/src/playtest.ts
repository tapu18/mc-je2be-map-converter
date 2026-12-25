// 変換シナリオ（scenarios/convert/）を、人がボタンで操作できる検証用マップに作り替える（#86）。
//
// - play の「インパルスのコマンドブロックの隣に redstone_block を置く」起動は、同じ位置のボタンにする
// - それ以外の play のコマンド（防具立ての召喚など）は、準備用のコマンドブロックのチェーンとボタンにまとめる。
//   目的変数を作るシナリオでは、準備でサイドバーに表示する（観測には影響しない）
// - 自動の検査では、押された状態のボタンを setblock で置いて押下を再現する（両版で隣のコマンドブロックが動くことを実測。docs/findings.md）
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { readNbt, writeNbt, type MappingTables, type NbtTag } from "@je2be/core";
import type { BedrockBlockMapper } from "./scenario/normalize.ts";
import { javaBlockString } from "./scenario/normalize.ts";
import type { Action, Facing, Scenario, ScenarioCommandBlock, Vec3 } from "./scenario/types.ts";

export interface PlaytestButton {
  /** 人に伝える名前 */
  label: string;
  pos: Vec3;
  /** ボタンの向き（付いているブロックから離れる向き） */
  facing: Facing;
}

export interface PlaytestStep {
  button: PlaytestButton;
  /** 押した後に待つ tick */
  ticks: number;
}

export interface Playtest {
  id: string;
  /** 変換前の Java ワールドに置くもの。元の setup と actions に、準備のチェーンとボタンを足したもの */
  setup: string[];
  /** 変換前の Java ワールドに入れるデータパック（元のシナリオと同じ） */
  datapack?: Scenario["datapack"];
  actions: Action[];
  /** 押す順 */
  steps: PlaytestStep[];
  /** 自動操作に使う試験プレイヤー（元のシナリオと同じ） */
  players?: Scenario["players"];
  /** 押した後の観測（元のシナリオと同じ。正解データとも比べる） */
  observe: Scenario["observe"];
  requiredObservations: string[];
  /** 押す前に見るボタンの位置。変換後もボタンが同じ向きで残っていることを確かめる */
  buttonObserve: Scenario["observe"];
}

const OFFSETS: Record<Facing, Vec3> = { down: [0, -1, 0], up: [0, 1, 0], north: [0, 0, -1], south: [0, 0, 1], west: [-1, 0, 0], east: [1, 0, 0] };
const BE_FACING: Record<Facing, number> = { down: 0, up: 1, north: 2, south: 3, west: 4, east: 5 };
const TRIGGER = /^setblock (-?\d+) (-?\d+) (-?\d+) minecraft:redstone_block$/;
const PRESS_TICKS = 5;
const OBJECTIVE = /^scoreboard objectives add (\S+) /;
/** 準備のチェーンを置く列。BDS の読み込み範囲（0..63）に入れる。シナリオの配置と重なれば失敗にする */
const PREP_X = 0;

const same = (a: Vec3, b: Vec3): boolean => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

export function javaButton(b: PlaytestButton, pressed: boolean): string {
  const face = b.facing === "up" ? "floor" : b.facing === "down" ? "ceiling" : "wall";
  // 床・天井のボタンの facing は回転なので北に固定する
  const facing = face === "wall" ? b.facing : "north";
  return `minecraft:stone_button[face=${face},facing=${facing},powered=${pressed}]`;
}

export function bedrockButton(b: PlaytestButton, pressed: boolean): string {
  return `stone_button ["facing_direction"=${BE_FACING[b.facing]},"button_pressed_bit"=${pressed}]`;
}

function commandBlocks(actions: Action[]): ScenarioCommandBlock[] {
  return actions.flatMap((a) => ("commandBlocks" in a ? a.commandBlocks : []));
}

/** 起動の位置に隣り合うインパルスのコマンドブロックから、ボタンの向きを決める */
function triggerButton(pos: Vec3, blocks: ScenarioCommandBlock[], label: string): PlaytestButton | undefined {
  for (const facing of Object.keys(OFFSETS) as Facing[]) {
    const attached = add(pos, OFFSETS[facing].map((v) => -v) as Vec3);
    if (blocks.some((b) => b.kind === "impulse" && b.alwaysActive === false && same(b.pos, attached))) return { label, pos, facing };
  }
  return undefined;
}

/**
 * setblock で置いた押下済みのボタンは、自分の隣のインパルスを同じ tick に動かす。BE では付いたブロックの隣も動かし
 * （Java は動かさない。#1437）、その順も決まらない（#722）ので、
 * 1つのボタンが複数のインパルスを動かす配置は比べられない（#1472）
 */
function rejectSharedPower(id: string, buttons: PlaytestButton[], blocks: ScenarioCommandBlock[]): void {
  const directions = Object.values(OFFSETS);
  for (const { label, pos, facing } of buttons) {
    const attached = add(pos, OFFSETS[facing].map((v) => -v) as Vec3);
    const powered = [pos, attached].flatMap((p) => directions.map((d) => add(p, d)));
    const other = blocks.find((b) => b.kind === "impulse" && b.alwaysActive === false && !same(b.pos, attached) && powered.some((p) => same(p, b.pos)));
    if (other) throw new Error(`${id}: ${label}のボタンが別のインパルス（${other.pos.join(" ")}）も動かす。コマンドブロックの間を空ける`);
  }
}

export function toPlaytest(s: Scenario): Playtest {
  if (!s.id || !s.play) throw new Error(`${s.id ?? "?"}: 変換シナリオ（play あり）だけを作り替えられる`);
  const blocks = commandBlocks(s.actions);
  const prepCommands: string[] = [];
  const triggers: PlaytestButton[] = [];
  /** 起動ごとに、次の起動までにシナリオが進める tick */
  const waits: number[] = [];
  for (const a of s.play) {
    if (!("run" in a)) {
      if ("commandBlocks" in a) throw new Error(`${s.id}: play でコマンドブロックを置く操作は作り替えられない`);
      // プレイヤーが入力するコマンドはボタンにならない（#724）。
      if ("input" in a) throw new Error(`${s.id}: play のプレイヤーの入力は作り替えられない`);
      // 手持ちで右クリックする操作もボタンにならない（#1222）。
      if ("useOn" in a) throw new Error(`${s.id}: play の右クリックは作り替えられない`);
      if ("ticks" in a && waits.length) waits[waits.length - 1]! += a.ticks;
      continue;
    }
    const m = TRIGGER.exec(a.run);
    const button = m ? triggerButton([Number(m[1]), Number(m[2]), Number(m[3])], blocks, `実行${triggers.length + 1}`) : undefined;
    if (button) {
      triggers.push(button);
      waits.push(0);
    } else {
      if (triggers.length) throw new Error(`${s.id}: 起動の後に準備のコマンドがある（${a.run}）`);
      prepCommands.push(a.run);
    }
  }
  if (!triggers.length) throw new Error(`${s.id}: ボタンにできる起動がない`);
  for (const c of s.setup) {
    const m = OBJECTIVE.exec(c);
    if (m) prepCommands.push(`scoreboard objectives setdisplay sidebar ${m[1]}`);
  }
  const extra: Action[] = [];
  const buttons: PlaytestButton[] = [...triggers];
  if (prepCommands.length) {
    const y = blocks[0]?.pos[1] ?? -60;
    const prep: ScenarioCommandBlock[] = prepCommands.map((command, i) => ({
      pos: [PREP_X, y, 2 + i], kind: i === 0 ? "impulse" : "chain", facing: "south", alwaysActive: i === 0 ? false : true, command,
    }));
    const used = [...blocks.map((b) => b.pos), ...triggers.map((b) => b.pos)];
    const taken = [...prep.map((b) => b.pos), [PREP_X, y, 1] as Vec3].find((p) => used.some((u) => same(u, p)));
    if (taken) throw new Error(`${s.id}: 準備のチェーンがシナリオの配置と重なる（${taken.join(" ")}）`);
    extra.push({ commandBlocks: prep });
    buttons.unshift({ label: "準備", pos: [PREP_X, y, 1], facing: "north" });
  }
  rejectSharedPower(s.id, buttons, [...blocks, ...commandBlocks(extra)]);
  for (const b of buttons) extra.push({ run: `setblock ${b.pos.join(" ")} ${javaButton(b, false)}` });
  // 押した後は、元のシナリオがその起動の後に進める tick（最低 5 tick）だけ待つ
  const steps: PlaytestStep[] = buttons.map((button) => ({ button, ticks: Math.max(PRESS_TICKS, waits[triggers.indexOf(button)] ?? 0) }));
  if (!s.requiredObservations?.length) throw new Error(`${s.id}: requiredObservations がない`);
  return {
    id: s.id, setup: s.setup, ...(s.datapack ? { datapack: s.datapack } : {}), actions: [...s.actions, ...extra], steps,
    ...(s.players ? {players: s.players} : {}),
    observe: s.observe, requiredObservations: s.requiredObservations, buttonObserve: { blocks: buttons.map((b) => ({ from: b.pos })) },
  };
}

/**
 * BE のブロックの状態を、ID 対応表（Geyser）で Java の書き方に戻す。
 * BE の1つの状態に Java の状態が1つだけ対応すれば戻す。複数なら候補の配列、対応がなければ undefined（比較不能）を返す。
 * 変換器（Chunker）は別の対応表を使うため、この対応表での比較は変換の結果の確認になる
 */
export function geyserBlockMapper(tables: Pick<MappingTables, "blocks">): BedrockBlockMapper {
  const byBedrock = new Map<string, MappingTables["blocks"]>();
  for (const row of tables.blocks) byBedrock.set(row.bedrock.id, [...(byBedrock.get(row.bedrock.id) ?? []), row]);
  return (type, states) => {
    const rows = (byBedrock.get(type) ?? []).filter((r) => Object.entries(r.bedrock.states).every(([k, v]) => states[k] === v));
    const javas = new Set(rows.map((r) => javaBlockString(r.java.id, r.java.states)));
    // 候補が複数なら、どれが Java の状態に当たるかは比較側で決める
    return javas.size === 1 ? [...javas][0] : javas.size ? [...javas].sort() : undefined;
  };
}

/** 統合版のワールド一覧で見分けられるよう、変換前の Java ワールドの名前を変える */
export function renameJavaWorld(world: string, name: string): void {
  const file = join(world, "level.dat");
  const root = readNbt(gunzipSync(readFileSync(file)), "java");
  const data = root.tag.type === "compound" ? root.tag.value.get("Data") : undefined;
  if (data?.type !== "compound") throw new Error("level.dat に Data がない");
  data.value.set("LevelName", { type: "string", value: name } as NbtTag);
  writeFileSync(file, gzipSync(writeNbt({ name: root.name, tag: root.tag }, "java")));
}
