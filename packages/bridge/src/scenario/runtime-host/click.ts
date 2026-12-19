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
