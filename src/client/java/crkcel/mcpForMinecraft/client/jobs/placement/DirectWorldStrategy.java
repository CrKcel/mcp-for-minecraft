package crkcel.mcpForMinecraft.client.jobs.placement;

import crkcel.mcpForMinecraft.client.jobs.ResolvedOp;
import net.minecraft.client.Minecraft;
import net.minecraft.client.server.IntegratedServer;
import net.minecraft.server.level.ServerLevel;

import java.util.List;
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
            done.accept(new BatchResult(batch.size(), "server level unavailable"));
            return;
        }
        List<ResolvedOp> copy = List.copyOf(batch);
        server.execute(() -> {
            int skipped = 0;
            for (ResolvedOp op : copy) {
                if (!level.setBlock(op.pos(), op.state(), 3)) {
                    skipped++;
                }
            }
            int skippedCount = skipped;
            mc.execute(() -> done.accept(new BatchResult(skippedCount, null)));
        });
    }
}
