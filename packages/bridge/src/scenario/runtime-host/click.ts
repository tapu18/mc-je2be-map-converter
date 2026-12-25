import { readNbt, type NbtTag } from "@je2be/core";

// The same converted function lines are offered to Java's client and the BDS form recipient.
export const clickBot = "ClickProbe";
export const clickOffers = {
  trigger: '/trigger choice add 3',
  wrapped: '/execute as @s run trigger choice add 5',
  function: '/function probe:chosen',
  block: '/execute at @s run setblock ~1 ~ ~ diamond_block',
  more: '/function probe:more',
  less: '/function probe:less',
};
const from = (count: number, score: number) => [`data modify storage probe:click count set value ${count}`, `scoreboard players add @s clicked ${score}`];
const button = (text: string, command: string) => ({text, click_event: {action: "run_command", command}});
// A settings menu as maps write it (#910): the macro value is in the condition, and the text reads storage between fixed choices.
const menu = (parts: unknown[]) => `run tellraw @a[tag=click_recipient] ${JSON.stringify(["count: ", ...parts])}`;
const count = {nbt: "count", storage: "probe:click"};
export const clickDatapack = {functions: {
  "probe:chosen": ["scoreboard players add @s clicked 10", "setblock ~1 ~ ~ gold_block"],
  "probe:more": from(2, 100),
  "probe:less": from(1, 1000),
  "probe:menu": [
    `$execute unless data storage probe:click {count:$(max)} ${menu([button("< ", clickOffers.less), count, button(" >", clickOffers.more)])}`,
    `$execute if data storage probe:click {count:$(max)} ${menu([button("< ", clickOffers.less), count, {text: " >", color: "gray"}])}`,
  ],
  ...Object.fromEntries(["more", "less"].map(id => [`probe:offer_${id}`, [
    "scoreboard players add #offers clicked 1",
    "execute unless data storage probe:click count run data modify storage probe:click count set value 1",
    "function probe:menu {max:2}",
  ]])),
  ...Object.fromEntries(Object.entries(clickOffers).filter(([id]) => id !== "more" && id !== "less").map(([id, command]) => [`probe:offer_${id}`, [
    "scoreboard players add #offers clicked 1",
    `tellraw @a[tag=click_recipient] ${JSON.stringify({text: id, click_event: {action: "run_command", command}})}`,
  ]])),
}};

/** The commands offered by one received system_chat packet, in text order. */
export function receivedCommands(message: Buffer): string[] {
  if (message[0] !== 10) return [];
  const commands: string[] = [];
  const walk = (tag: NbtTag): void => {
    if (tag.type === "list") tag.value.forEach(walk);
    if (tag.type !== "compound") return;
    const event = tag.value.get("click_event");
    const command = event?.type === "compound" ? event.value.get("command") : undefined;
    if (command?.type === "string") commands.push(command.value);
    for (const [key, value] of tag.value) if (key !== "click_event") walk(value);
  };
  walk(readNbt(Buffer.concat([message.subarray(0, 1), Buffer.alloc(2), message.subarray(1, -1)]), "java").tag);
  return commands;
}

/** Lines of one menu, all shown by one function in one tick (#1392). The last line has no text of its own. */
export const menuRows = [
  {title: "Cellar", values: [11]},
  {title: "Tower", values: [21, 22, 23]},
  {title: "", values: [31, 32]},
];
const menuRow = ({title, values}: typeof menuRows[number]) => `run tellraw @a[tag=click_recipient] ${JSON.stringify([
  title, ...values.flatMap((value, i) => [" (", button(`Hint ${i + 1}`, `/trigger choice set ${value}`), ")"]),
])}`;
/** As many choices as the longest menu of the permitted work has, on 33 lines. */
export const longMenuValues = Array.from({length: 67}, (_, i) => i + 1);
export const menuDatapack = {functions: {
  "probe:rows": menuRows.map((row, i) => `execute if data storage probe:menu {open${i}:1b} ${menuRow(row)}`),
  "probe:open": ["data merge storage probe:menu {open0:1b,open1:1b,open2:1b}", "scoreboard players set @a[tag=click_recipient] choice 0", "scoreboard players enable @a[tag=click_recipient] choice", "function probe:rows"],
  "probe:long": Array.from({length: 33}, (_, i) => `execute if data storage probe:menu {open0:1b} ${menuRow({title: `Room ${i + 1}`, values: longMenuValues.filter(v => (v - 1) % 33 === i)})}`),
}};
