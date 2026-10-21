package crkcel.mcpForMinecraft.client.jobs.placement;

import crkcel.mcpForMinecraft.client.jobs.ResolvedOp;
import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ClientPacketListener;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.network.protocol.game.ServerboundSetCreativeModeSlotPacket;
import net.minecraft.world.InteractionHand;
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
        int skipped = 0;
        String reason = null;
        for (ResolvedOp op : batch) {
            String failure = apply(op);
            if (failure != null) {
                skipped++;
                if (reason == null) {
                    reason = failure;
                }
            }
        }
        if (skipped > 0) {
            LOGGER.warn("emulated placement skipped {} of {} blocks: {}", skipped, batch.size(), reason);
        }
        done.accept(new BatchResult(skipped, reason));
    }

    private String apply(ResolvedOp op) {
        LocalPlayer player = mc.player;
        ClientPacketListener connection = mc.getConnection();
        if (player == null || connection == null || mc.level == null) {
            return "not in a world";
        }
        double distance = player.getEyePosition().distanceTo(Vec3.atCenterOf(op.pos()));
        if (distance > player.blockInteractionRange()) {
            return "out of reach (distance " + String.format("%.2f", distance) + ", reach " + player.blockInteractionRange() + ")";
        }
        if (op.state().isAir()) {
            mc.gameMode.destroyBlock(op.pos());
            return null;
        }
        Item item = op.state().getBlock().asItem();
        if (item == Items.AIR) {
            return "block has no item form: " + op.state().getBlock();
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
            return "no supporting neighbour at " + op.pos().toShortString();
        }
        Vec3 hit = Vec3.atCenterOf(neighbor).add(
                hitDirection.getStepX() * 0.5,
                hitDirection.getStepY() * 0.5,
                hitDirection.getStepZ() * 0.5);
        ItemStack stack = new ItemStack(item);
        player.getInventory().setItem(HOTBAR_SLOT, stack);
        player.getInventory().setSelectedSlot(HOTBAR_SLOT);
        connection.send(new ServerboundSetCreativeModeSlotPacket(HOTBAR_CONTAINER_SLOT, stack));
        mc.gameMode.useItemOn(player, InteractionHand.MAIN_HAND, new BlockHitResult(hit, hitDirection, neighbor, false));
        return null;
    }
}
