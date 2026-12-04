package crkcel.mcpForMinecraft.client.survival.menu;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.SurvivalActions;
import crkcel.mcpForMinecraft.client.survival.SurvivalError;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.InventoryMenu;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.EntityHitResult;
import net.minecraft.world.phys.Vec3;

/**
 * Owns the single menu a tool may drive. The session opens block/entity menus,
 * records whether the tool opened it (stop_actions must not close menus the
 * player opened by hand), and exposes the same snapshot the container reports
 * use. All methods run on the client thread.
 */
public final class MenuSession {
    public enum State {
        NONE,
        OPENING,
        OPEN,
        CLOSING
    }

    private State state = State.NONE;
    private MenuKind kind = MenuKind.UNKNOWN;
    private String title;
    private boolean openedByTool;
    private int openedMenuId = -1;
    private long deadlineTick;
    private String failureCode;
    private String failureHint;
    private boolean closeWhenOpened;

    public State state() {
        return state;
    }

    public boolean isOpen() {
        return state == State.OPEN;
    }

    public boolean isOpening() {
        return state == State.OPENING;
    }

    public boolean isClosing() {
        return state == State.CLOSING;
    }

    public boolean openedByTool() {
        return openedByTool;
    }

    public int menuId() {
        return openedMenuId;
    }

    public MenuKind kind() {
        return kind;
    }

    public String title() {
        return title;
    }

    public String failureCode() {
        return failureCode;
    }

    public String failureHint() {
        return failureHint;
    }

    /** Starts opening a block menu; the task polls {@link #tick(Minecraft, long)} until OPEN or failure. */
    public void beginBlock(Minecraft mc, BlockPos pos, Direction face, long now, long ticks) {
        LocalPlayer player = mc.player;
        if (player == null || mc.level == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        if (anotherMenuOpen(player)) {
            throw new SurvivalError("menu_open",
                    "another container screen is already open; close it with manage_container close first");
        }
        if (!player.isWithinBlockInteractionRange(pos, 0.0)) {
            throw new SurvivalError("out_of_reach",
                    "block " + pos.toShortString() + " is out of interaction range");
        }
        Direction clickFace = face != null ? face : SurvivalActions.faceTowardPlayer(mc, pos);
        Vec3 hitVec = Vec3.atCenterOf(pos).add(SurvivalActions.vec(clickFace).scale(0.49));
        BlockHitResult hit = new BlockHitResult(hitVec, clickFace, pos, false);
        SurvivalActions.lookAt(player, hitVec.x, hitVec.y, hitVec.z);
        mc.gameMode.useItemOn(player, InteractionHand.MAIN_HAND, hit);
        player.swing(InteractionHand.MAIN_HAND);
        String blockId = BuiltInRegistries.BLOCK.getKey(mc.level.getBlockState(pos).getBlock()).toString();
        begin(now, ticks, MenuKind.fromBlockId(blockId), mc.level.getBlockState(pos).getBlock().getName().getString());
    }

    /** Starts opening an entity menu (villager / wandering trader). */
    public void beginEntity(Minecraft mc, Entity entity, long now, long ticks) {
        LocalPlayer player = mc.player;
        if (player == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        if (anotherMenuOpen(player)) {
            throw new SurvivalError("menu_open",
                    "another container screen is already open; close it first");
        }
        if (!player.isWithinEntityInteractionRange(entity, 0.0)) {
            throw new SurvivalError("target_too_far",
                    "entity " + entity.getName().getString() + " is out of interaction range");
        }
        SurvivalActions.lookAt(player, entity.getX(), entity.getEyeY(), entity.getZ());
        mc.gameMode.interact(player, entity, new EntityHitResult(entity), InteractionHand.MAIN_HAND);
        player.swing(InteractionHand.MAIN_HAND);
        begin(now, ticks, MenuKind.MERCHANT, entity.getName().getString());
    }

    private void begin(long now, long ticks, MenuKind hint, String hintTitle) {
        state = State.OPENING;
        kind = hint;
        title = hintTitle;
        openedByTool = true;
        openedMenuId = -1;
        deadlineTick = now + ticks;
        failureCode = null;
        failureHint = null;
        closeWhenOpened = false;
    }

    /** Adopts a menu the player already had open (never closed by stop_actions). */
    public void adopt(Minecraft mc) {
        LocalPlayer player = mc.player;
        if (player == null || player.containerMenu == player.inventoryMenu) {
            reset();
            return;
        }
        AbstractContainerMenu menu = player.containerMenu;
        state = State.OPEN;
        kind = MenuKind.of(menu);
        title = kind.title();
        openedByTool = false;
        openedMenuId = menu.containerId;
        deadlineTick = 0;
        failureCode = null;
        failureHint = null;
        closeWhenOpened = false;
    }

    /** Advances the open/close state machine; call once per client tick. */
    public void tick(Minecraft mc, long tick) {
        LocalPlayer player = mc.player;
        if (player == null) {
            reset();
            return;
        }
        switch (state) {
            case OPENING -> {
                AbstractContainerMenu menu = player.containerMenu;
                if (menu != player.inventoryMenu) {
                    state = State.OPEN;
                    openedByTool = true;
                    openedMenuId = menu.containerId;
                    if (MenuKind.of(menu) != MenuKind.UNKNOWN) {
                        kind = MenuKind.of(menu);
                    }
                    if (closeWhenOpened) {
                        closeWhenOpened = false;
                        close(mc);
                    }
                } else if (tick >= deadlineTick) {
                    state = State.NONE;
                    openedByTool = false;
                    failureCode = "menu_timeout";
                    failureHint = "right-click the block/entity again while standing closer; "
                            + "some blocks have no container screen";
                }
            }
            case OPEN -> {
                if (player.containerMenu == player.inventoryMenu
                        || player.containerMenu.containerId != openedMenuId) {
                    state = State.NONE;
                    openedByTool = false;
                    openedMenuId = -1;
                }
            }
            case CLOSING -> {
                if (player.containerMenu == player.inventoryMenu) {
                    state = State.NONE;
                    openedByTool = false;
                    openedMenuId = -1;
                }
            }
            default -> {
            }
        }
    }

    /** Requests a close; {@link #tick(Minecraft)} finishes the transition. */
    public void close(Minecraft mc) {
        if (state != State.OPEN && state != State.OPENING) {
            return;
        }
        mc.player.closeContainer();
        state = State.CLOSING;
        openedByTool = false;
        failureCode = null;
        failureHint = null;
    }

    /** stop_actions: only menus this toolkit opened are closed. */
    public boolean closeIfOwned(Minecraft mc) {
        if (state == State.OPENING) {
            closeWhenOpened = true;
            return true;
        }
        if (state != State.OPEN || !openedByTool) {
            return false;
        }
        close(mc);
        return true;
    }

    public void reset() {
        state = State.NONE;
        kind = MenuKind.UNKNOWN;
        title = null;
        openedByTool = false;
        openedMenuId = -1;
        deadlineTick = 0;
        failureCode = null;
        failureHint = null;
        closeWhenOpened = false;
    }

    public AbstractContainerMenu current(Minecraft mc) {
        LocalPlayer player = mc.player;
        if (player == null || state != State.OPEN) {
            return null;
        }
        AbstractContainerMenu menu = player.containerMenu;
        return menu != player.inventoryMenu && menu.containerId == openedMenuId ? menu : null;
    }

    /** Complete report for the open menu, or null when nothing is open. */
    public JsonObject report(Minecraft mc) {
        AbstractContainerMenu menu = current(mc);
        if (menu == null) {
            return null;
        }
        return MenuReport.container(menu, kind, openedByTool, title);
    }

    /** Message for an unexpected menu state, or null when the expected menu is usable. */
    public String menuProblem(Minecraft mc, Class<? extends AbstractContainerMenu> expected) {
        LocalPlayer player = mc.player;
        if (player == null) {
            return "no world is loaded";
        }
        if (player.containerMenu == player.inventoryMenu) {
            return "no container screen is open";
        }
        if (!expected.isInstance(player.containerMenu)) {
            return "the open screen is not the expected menu (found " + MenuKind.of(player.containerMenu).id() + ")";
        }
        return null;
    }

    private static boolean anotherMenuOpen(LocalPlayer player) {
        return player.containerMenu != player.inventoryMenu;
    }
}
