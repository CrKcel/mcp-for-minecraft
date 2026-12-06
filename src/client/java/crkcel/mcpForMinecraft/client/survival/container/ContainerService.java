package crkcel.mcpForMinecraft.client.survival.container;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import crkcel.mcpForMinecraft.client.survival.menu.MenuReport;
import crkcel.mcpForMinecraft.client.survival.menu.MenuSession;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.world.inventory.AbstractContainerMenu;

/** Immediate container ops: read the open menu and close it. */
public final class ContainerService {
    private final Minecraft mc;
    private final MenuSession menu;

    public ContainerService(Minecraft mc, MenuSession menu) {
        this.mc = mc;
        this.menu = menu;
    }

    /** Reads the current menu snapshot; never clicks. */
    public JsonObject read(String requestId) {
        JsonObject result = SurvivalActions.actionResult(requestId, "containerRead");
        LocalPlayer player = mc.player;
        if (player == null) {
            result.addProperty("status", "no_menu");
            result.addProperty("ok", false);
            result.addProperty("hint", "no world is loaded");
            return result;
        }
        if (!menu.isOpen()) {
            if (player.containerMenu != player.inventoryMenu) {
                menu.adopt(mc);
            } else {
                result.addProperty("status", "no_menu");
                result.addProperty("ok", false);
                result.addProperty("hint", "no container screen is open; use manage_container action 'open' first");
                return result;
            }
        }
        AbstractContainerMenu current = menu.current(mc);
        if (current == null) {
            result.addProperty("status", "no_menu");
            result.addProperty("ok", false);
            result.addProperty("hint", "the container screen is gone; reopen it");
            return result;
        }
        result.addProperty("status", "open");
        result.addProperty("ok", true);
        result.add("container", MenuReport.container(current, menu.kind(), menu.openedByTool(), menu.title()));
        JsonObject progress = MenuReport.progress(current);
        if (progress != null) {
            result.add("progress", progress);
        }
        return result;
    }

    /** Closes whatever menu is open, including player-opened ones. */
    public JsonObject close(String requestId) {
        JsonObject result = SurvivalActions.actionResult(requestId, "containerClose");
        LocalPlayer player = mc.player;
        if (player == null || player.containerMenu == player.inventoryMenu) {
            result.addProperty("status", "no_menu");
            result.addProperty("ok", false);
            result.addProperty("closed", false);
            return result;
        }
        player.closeContainer();
        menu.reset();
        result.addProperty("status", "closed");
        result.addProperty("ok", true);
        result.addProperty("closed", true);
        return result;
    }
}
