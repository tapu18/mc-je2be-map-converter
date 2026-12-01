// #383 の合成入力。配布マップのコマンドや NBT は含めない。
export const kinds = ["text_display", "item_display", "block_display"] as const;
export const matrix = "[2f,0f,0f,1f,0f,2f,0f,2f,0f,0f,2f,3f,0f,0f,0f,1f]";
export const transform = "{translation:[1f,2f,3f],left_rotation:[0f,0f,0f,1f],scale:[2f,2f,2f],right_rotation:[0f,0f,0f,1f]}";
export const common = "start_interpolation:0,interpolation_duration:6,teleport_duration:4,brightness:{block:7,sky:12},view_range:2f,glow_color_override:65280,height:1.5f,width:2.5f";
export const specific = {
  text_display: 'text:{text:"Probe",extra:[{text:"!",bold:true}]},background:1073807104,shadow:1b,line_width:64,text_opacity:96b',
  item_display: 'item:{id:"minecraft:diamond_sword",count:1,components:{"minecraft:damage":7,"minecraft:custom_data":{probe:7s}}}',
  block_display: 'block_state:{id:"minecraft:oak_log",properties:{axis:"x"}}',
};
export const translations = [0, 1, 2, 3, 2, 1];

export function rootUpdate(x: number): string {
  return `{transformation:[2f,0f,0f,${x}f,0f,2f,0f,2f,0f,0f,2f,3f,0f,0f,0f,1f],start_interpolation:0}`;
}
