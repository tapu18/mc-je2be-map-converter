// The same converted function lines are offered to Java's client and the BDS form recipient.
export const clickBot = "ClickProbe";
export const clickOffers = {
  trigger: '/trigger choice add 3',
  wrapped: '/execute as @s run trigger choice add 5',
  function: '/function probe:chosen',
  block: '/execute at @s run setblock ~1 ~ ~ diamond_block',
};
export const clickDatapack = {functions: {
  "probe:chosen": ["scoreboard players add @s clicked 10", "setblock ~1 ~ ~ gold_block"],
  ...Object.fromEntries(Object.entries(clickOffers).map(([id, command]) => [`probe:offer_${id}`, [
    "scoreboard players add #offers clicked 1",
    `tellraw @a[tag=click_recipient] ${JSON.stringify({text: id, click_event: {action: "run_command", command}})}`,
  ]])),
}};
