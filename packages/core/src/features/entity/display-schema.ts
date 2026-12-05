export const displayTypes = ["text_display", "item_display", "block_display"] as const;
export const isDisplayType = (type: string) => /^(?:minecraft:|je2be:)(?:text|item|block)_display$/.test(type);
export const displayFields = ["transformation", "billboard", "interpolation_duration", "teleport_duration", "start_interpolation", "brightness", "view_range", "shadow_radius", "shadow_strength", "glow_color_override", "text", "background", "shadow", "line_width", "text_opacity", "alignment", "see_through", "default_background", "item", "item_display", "block_state"] as const;
export const isDisplayField = (key: string): key is typeof displayFields[number] => (displayFields as readonly string[]).includes(key);
