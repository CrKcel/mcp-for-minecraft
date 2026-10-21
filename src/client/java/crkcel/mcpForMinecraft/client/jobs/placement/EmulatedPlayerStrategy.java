package crkcel.mcpForMinecraft.client.jobs.placement;

import crkcel.mcpForMinecraft.client.jobs.ResolvedOp;
import crkcel.mcpForMinecraft.client.jobs.SkipReason;
import crkcel.mcpForMinecraft.client.jobs.SkipStats;
import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ClientPacketListener;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.network.protocol.game.ServerboundSetCreativeModeSlotPacket;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.phys.BlockHitResult;
import net.minecraft.world.phys.Vec3;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.util.List;
import java.util.function.Consumer;

/**
 * Places blocks the way a creative player would: puts the item in the hotbar and
 * sends use-on-block packets. Works on servers without any permission, but is
 * limited to the player's interaction range.
 */
public final class EmulatedPlayerStrategy implements PlacementStrategy {
    private static final Logger LOGGER = LoggerFactory.getLogger("mcp-for-minecraft/emulated");
    private static final int HOTBAR_SLOT = 0;
    private static final int HOTBAR_CONTAINER_SLOT = 36;

    private final Minecraft mc;

    public EmulatedPlayerStrategy(Minecraft mc) {
        this.mc = mc;
    }

    @Override
    public String id() {
        return "emulated";
    }

    @Override
    public boolean isAvailable() {
        return mc.player != null && mc.level != null && mc.player.isCreative() && mc.getConnection() != null;
    }

    @Override
    public int opsPerTick() {
        return 1;
    }

    @Override
    public int ticksPerOp() {
        // ~5 blocks per second keeps placement close to a very fast player.
        return 4;
    }

    @Override
    public void execute(List<ResolvedOp> batch, Consumer<BatchResult> done) {
        SkipStats stats = new SkipStats();
        String first = null;
        for (ResolvedOp op : batch) {
            Skip skip = apply(op);
            if (skip == null) {
                continue;
            }
            stats.add(skip.reason, op, skip.detail);
            if (first == null) {
                first = skip.reason + ": " + skip.detail;
            }
        }
        if (stats.total() > 0) {
            LOGGER.warn("emulated placement skipped {} of {} blocks: {}", stats.total(), batch.size(), first);
        }
        done.accept(stats.toBatchResult(first));
    }

    private Skip apply(ResolvedOp op) {
        LocalPlayer player = mc.player;
        ClientPacketListener connection = mc.getConnection();
        if (player == null || connection == null || mc.level == null || mc.gameMode == null) {
            return new Skip(SkipReason.NOT_IN_WORLD, "player, connection, level or game mode unavailable");
        }
        double distance = player.getEyePosition().distanceTo(Vec3.atCenterOf(op.pos()));
        if (distance > player.blockInteractionRange()) {
            return new Skip(SkipReason.OUT_OF_REACH,
                    "distance " + String.format("%.2f", distance) + ", reach " + player.blockInteractionRange());
        }
        if (op.state().isAir()) {
            boolean removed = mc.gameMode.destroyBlock(op.pos());
            if (removed) {
                return null;
            }
            return mc.level.getBlockState(op.pos()).isAir()
                    ? new Skip(SkipReason.NOOP, "air target already empty")
                    : new Skip(SkipReason.REJECTED, "destroyBlock returned false");
        }
        Item item = op.state().getBlock().asItem();
        if (item == Items.AIR) {
            return new Skip(SkipReason.NO_ITEM_FORM, "block has no item form: " + op.state().getBlock());
        }
        Direction hitDirection = null;
        BlockPos neighbor = null;
        for (Direction direction : Direction.values()) {
            BlockPos candidate = op.pos().relative(direction);
            if (!mc.level.getBlockState(candidate).isAir()) {
                neighbor = candidate;
                hitDirection = direction.getOpposite();
                break;
            }
        }
        if (neighbor == null) {
            return new Skip(SkipReason.NO_SUPPORT, "no supporting neighbour at " + op.pos().toShortString());
        }
        Vec3 hit = Vec3.atCenterOf(neighbor).add(
                hitDirection.getStepX() * 0.5,
                hitDirection.getStepY() * 0.5,
                hitDirection.getStepZ() * 0.5);
        ItemStack stack = new ItemStack(item);
        player.getInventory().setItem(HOTBAR_SLOT, stack);
        player.getInventory().setSelectedSlot(HOTBAR_SLOT);
        connection.send(new ServerboundSetCreativeModeSlotPacket(HOTBAR_CONTAINER_SLOT, stack));
        InteractionResult result = mc.gameMode.useItemOn(
                player,
                InteractionHand.MAIN_HAND,
                new BlockHitResult(hit, hitDirection, neighbor, false));
        if (result.consumesAction()) {
            return null;
        }
        return mc.level.getBlockState(op.pos()) == op.state()
                ? new Skip(SkipReason.NOOP, "already target state")
                : new Skip(SkipReason.REJECTED, "useItemOn result " + result);
    }

    private record Skip(String reason, String detail) {
    }
}
