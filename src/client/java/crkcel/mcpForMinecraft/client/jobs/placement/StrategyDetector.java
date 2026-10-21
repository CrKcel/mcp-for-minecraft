package crkcel.mcpForMinecraft.client.jobs.placement;

import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.server.permissions.Permissions;

public final class StrategyDetector {
    private StrategyDetector() {
    }

    /** Picks the fastest mechanism the current world allows, or null when the player cannot build. */
    public static PlacementStrategy detect(Minecraft mc) {
        if (mc.level == null || mc.player == null) {
            return null;
        }
        if (mc.hasSingleplayerServer() && mc.getSingleplayerServer() != null) {
            return new DirectWorldStrategy(mc);
        }
        if (mc.player.permissions().hasPermission(Permissions.COMMANDS_GAMEMASTER)) {
            return new CommandFillStrategy(mc);
        }
        if (mc.player.isCreative()) {
            return new EmulatedPlayerStrategy(mc);
        }
        return null;
    }

    public static String describe(Minecraft mc) {
        PlacementStrategy strategy = detect(mc);
        return strategy == null ? "none" : strategy.id();
    }

    public static int opLevel(LocalPlayer player) {
        if (player == null) {
            return 0;
        }
        if (player.permissions().hasPermission(Permissions.COMMANDS_OWNER)) {
            return 4;
        }
        if (player.permissions().hasPermission(Permissions.COMMANDS_ADMIN)) {
            return 3;
        }
        if (player.permissions().hasPermission(Permissions.COMMANDS_GAMEMASTER)) {
            return 2;
        }
        if (player.permissions().hasPermission(Permissions.COMMANDS_MODERATOR)) {
            return 1;
        }
        return 0;
    }
}
