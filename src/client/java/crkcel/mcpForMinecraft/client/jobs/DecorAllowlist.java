package crkcel.mcpForMinecraft.client.jobs;

import java.util.Set;

/** Decoration entities the build pipeline is allowed to spawn. */
public final class DecorAllowlist {
    private static final Set<String> ALLOWED = Set.of(
            "minecraft:item_frame",
            "minecraft:glow_item_frame",
            "minecraft:armor_stand",
            "minecraft:painting",
            "minecraft:leash_knot");

    private DecorAllowlist() {
    }

    public static boolean allows(String typeId) {
        return ALLOWED.contains(typeId);
    }
}
