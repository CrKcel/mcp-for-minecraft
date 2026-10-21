package crkcel.mcpForMinecraft.client.jobs.placement;

import crkcel.mcpForMinecraft.client.jobs.ResolvedOp;
import crkcel.mcpForMinecraft.client.jobs.SkipReason;
import crkcel.mcpForMinecraft.client.jobs.SkipStats;
import net.minecraft.client.Minecraft;
import net.minecraft.client.server.IntegratedServer;
import net.minecraft.server.level.ServerLevel;

import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

/** Edits the integrated server directly; only usable in singleplayer. */
public final class DirectWorldStrategy implements PlacementStrategy {
    private final Minecraft mc;

    public DirectWorldStrategy(Minecraft mc) {
        this.mc = mc;
    }

    @Override
    public String id() {
        return "direct";
    }

    @Override
    public boolean isAvailable() {
        return mc.hasSingleplayerServer() && mc.getSingleplayerServer() != null && mc.level != null;
    }

    @Override
    public int opsPerTick() {
        return 8192;
    }

    @Override
    public void execute(List<ResolvedOp> batch, Consumer<BatchResult> done) {
        IntegratedServer server = mc.getSingleplayerServer();
        ServerLevel level = server == null || mc.level == null ? null : server.getLevel(mc.level.dimension());
        if (level == null) {
            done.accept(new BatchResult(
                    batch.size(),
                    "server level unavailable",
                    0,
                    Map.of(SkipReason.NOT_IN_WORLD, batch.size()),
                    List.of()));
            return;
        }
        List<ResolvedOp> copy = List.copyOf(batch);
        server.execute(() -> {
            SkipStats stats = new SkipStats();
            for (ResolvedOp op : copy) {
                if (level.setBlock(op.pos(), op.state(), 3)) {
                    continue;
                }
                String reason;
                String detail;
                if (!level.isInValidBounds(op.pos())) {
                    reason = SkipReason.OUT_OF_WORLD;
                    detail = "outside world bounds";
                } else if (level.getBlockState(op.pos()) == op.state()) {
                    reason = SkipReason.NOOP;
                    detail = "already target state";
                } else {
                    reason = SkipReason.REJECTED;
                    detail = "setBlock returned false";
                }
                stats.add(reason, op, detail);
            }
            mc.execute(() -> done.accept(stats.toBatchResult(null)));
        });
    }
}
