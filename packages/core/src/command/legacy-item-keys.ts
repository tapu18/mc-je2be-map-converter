// ItemStackComponentizationFix in Java 1.20.5 also consumes item-specific keys.
// Reserve them even when the item ID is a tag or the path does not constrain the ID.
export const VANILLA_ITEM_KEYS = new Set([
  "Age", "AttributeModifiers", "BlockEntityTag", "BlockStateTag", "BucketVariantTag", "CanDestroy",
  "CanPlaceOn", "Charged", "ChargedProjectiles", "CustomModelData", "CustomPotionColor", "Damage",
  "DebugProperty", "Decorations", "Enchantments", "EntityTag", "Explosion", "Fireworks", "Glowing",
  "Health", "HideFlags", "HuntingCooldown", "Invulnerable", "Items", "LodestoneDimension", "LodestonePos",
  "LodestoneTracked", "NoAI", "NoGravity", "Potion", "Recipes", "RepairCost", "Silent", "SkullOwner",
  "StoredEnchantments", "Trim", "Unbreakable", "Variant", "author", "custom_potion_effects", "display",
  "effects", "filtered_pages", "filtered_title", "generation", "instrument", "pages", "resolved", "title",
]);
