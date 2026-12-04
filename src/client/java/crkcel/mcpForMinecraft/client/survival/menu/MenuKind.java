package crkcel.mcpForMinecraft.client.survival.menu;

import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.AnvilMenu;
import net.minecraft.world.inventory.BlastFurnaceMenu;
import net.minecraft.world.inventory.ChestMenu;
import net.minecraft.world.inventory.CraftingMenu;
import net.minecraft.world.inventory.EnchantmentMenu;
import net.minecraft.world.inventory.FurnaceMenu;
import net.minecraft.world.inventory.GrindstoneMenu;
import net.minecraft.world.inventory.InventoryMenu;
import net.minecraft.world.inventory.MerchantMenu;
import net.minecraft.world.inventory.SmokerMenu;

/**
 * Menu classification for the container/workstation tools. Known vanilla menus
 * get a stable kind string; anything else is reported as "unknown" without
 * guessing slot semantics.
 */
public enum MenuKind {
    INVENTORY("inventory"),
    CHEST("chest"),
    BARREL("barrel"),
    SHULKER_BOX("shulker_box"),
    FURNACE("furnace"),
    BLAST_FURNACE("blast_furnace"),
    SMOKER("smoker"),
    CRAFTING("crafting"),
    ANVIL("anvil"),
    ENCHANTING_TABLE("enchanting_table"),
    GRINDSTONE("grindstone"),
    MERCHANT("merchant"),
    UNKNOWN("unknown");

    private final String id;

    MenuKind(String id) {
        this.id = id;
    }

    public String id() {
        return id;
    }

    public static MenuKind of(AbstractContainerMenu menu) {
        if (menu instanceof InventoryMenu) {
            return INVENTORY;
        }
        if (menu instanceof CraftingMenu) {
            return CRAFTING;
        }
        if (menu instanceof FurnaceMenu) {
            return FURNACE;
        }
        if (menu instanceof BlastFurnaceMenu) {
            return BLAST_FURNACE;
        }
        if (menu instanceof SmokerMenu) {
            return SMOKER;
        }
        if (menu instanceof AnvilMenu) {
            return ANVIL;
        }
        if (menu instanceof EnchantmentMenu) {
            return ENCHANTING_TABLE;
        }
        if (menu instanceof GrindstoneMenu) {
            return GRINDSTONE;
        }
        if (menu instanceof MerchantMenu) {
            return MERCHANT;
        }
        if (menu instanceof ChestMenu) {
            return CHEST;
        }
        return UNKNOWN;
    }

    /** Maps the block that was right-clicked to a kind, refining generic chests. */
    public static MenuKind fromBlockId(String blockId) {
        if (blockId == null) {
            return UNKNOWN;
        }
        String id = blockId.contains(":") ? blockId.substring(blockId.indexOf(':') + 1) : blockId;
        return switch (id) {
            case "barrel" -> BARREL;
            case "shulker_box" -> SHULKER_BOX;
            case "furnace" -> FURNACE;
            case "blast_furnace" -> BLAST_FURNACE;
            case "smoker" -> SMOKER;
            case "crafting_table" -> CRAFTING;
            case "anvil", "chipped_anvil", "damaged_anvil" -> ANVIL;
            case "enchanting_table" -> ENCHANTING_TABLE;
            case "grindstone" -> GRINDSTONE;
            default -> id.endsWith("shulker_box") ? SHULKER_BOX
                    : id.endsWith("_chest") || id.equals("chest") || id.equals("trapped_chest") ? CHEST
                    : UNKNOWN;
        };
    }

    /** Human-readable fallback title when the mod did not record the block name. */
    public String title() {
        return switch (this) {
            case INVENTORY -> "Inventory";
            case CHEST -> "Chest";
            case BARREL -> "Barrel";
            case SHULKER_BOX -> "Shulker Box";
            case FURNACE -> "Furnace";
            case BLAST_FURNACE -> "Blast Furnace";
            case SMOKER -> "Smoker";
            case CRAFTING -> "Crafting";
            case ANVIL -> "Anvil";
            case ENCHANTING_TABLE -> "Enchanting Table";
            case GRINDSTONE -> "Grindstone";
            case MERCHANT -> "Merchant";
            case UNKNOWN -> "Container";
        };
    }

    public boolean isFurnace() {
        return this == FURNACE || this == BLAST_FURNACE || this == SMOKER;
    }
}
