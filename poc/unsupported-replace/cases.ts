// #997: 支えの要るブロックを、状態の違う同じ種類（または近い種類）のブロックに置き換える組。[Java の前, 後, BE の前, 後]
export const blocks: Record<string, [string, string, string, string]> = {
  lever: ["lever[face=floor,powered=false]", "lever[face=floor,powered=true]", 'lever ["lever_direction"="up_north_south","open_bit"=false]', 'lever ["lever_direction"="up_north_south","open_bit"=true]'],
  button: ["stone_button[face=floor,powered=false]", "stone_button[face=floor,powered=true]", 'stone_button ["facing_direction"=1,"button_pressed_bit"=false]', 'stone_button ["facing_direction"=1,"button_pressed_bit"=true]'],
  pressurePlate: ["light_weighted_pressure_plate[power=0]", "light_weighted_pressure_plate[power=5]", 'light_weighted_pressure_plate ["redstone_signal"=0]', 'light_weighted_pressure_plate ["redstone_signal"=5]'],
  rail: ["rail[shape=north_south]", "rail[shape=east_west]", 'rail ["rail_direction"=0]', 'rail ["rail_direction"=1]'],
  repeater: ["repeater[delay=1]", "repeater[delay=3]", 'unpowered_repeater ["repeater_delay"=0]', 'unpowered_repeater ["repeater_delay"=2]'],
  torch: ["torch", "soul_torch", 'torch ["torch_facing_direction"="top"]', 'soul_torch ["torch_facing_direction"="top"]'],
  ladder: ["ladder[facing=north]", "ladder[facing=south]", 'ladder ["facing_direction"=2]', 'ladder ["facing_direction"=3]'],
  lantern: ["lantern[hanging=false]", "soul_lantern[hanging=false]", 'lantern ["hanging"=false]', 'soul_lantern ["hanging"=false]'],
  candle: ["candle[candles=1]", "candle[candles=3]", 'candle ["candles"=0]', 'candle ["candles"=2]'],
  carpet: ["white_carpet", "red_carpet", "white_carpet", "red_carpet"],
  sign: ["oak_sign[rotation=0]", "oak_sign[rotation=4]", 'standing_sign ["ground_sign_direction"=0]', 'standing_sign ["ground_sign_direction"=4]'],
  flower: ["poppy", "dandelion", "poppy", "dandelion"],
  snow: ["snow[layers=1]", "snow[layers=4]", 'snow_layer ["height"=0]', 'snow_layer ["height"=3]'],
};
