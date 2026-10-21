package crkcel.mcpForMinecraft.client.jobs.placement;

import crkcel.mcpForMinecraft.client.jobs.ResolvedOp;
import crkcel.mcpForMinecraft.client.jobs.SkipReason;
import crkcel.mcpForMinecraft.client.util.Blocks;
import net.minecraft.client.Minecraft;
import net.minecraft.client.multiplayer.ClientPacketListener;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;

/** Uses /setblock and /fill; requires command permission (op level >= 2). */
public final class CommandFillStrategy implements PlacementStrategy {
    private static final int MAX_FILL_LENGTH = 32768;

    private final Minecraft mc;

    public CommandFillStrategy(Minecraft mc) {
        this.mc = mc;
    }

    @Override
    public String id() {
        return "command";
    }

    @Override
    public boolean isAvailable() {
        return mc.getConnection() != null;
    }

    @Override
    public int opsPerTick() {
        return 256;
    }

    @Override
    public void execute(List<ResolvedOp> batch, Consumer<BatchResult> done) {
        ClientPacketListener connection = mc.getConnection();
        if (connection == null) {
            done.accept(new BatchResult(
                    batch.size(),
                    "not connected",
                    0,
                    Map.of(SkipReason.NOT_IN_WORLD, batch.size()),
                    List.of()));
            return;
        }
        List<ResolvedOp> sorted = new ArrayList<>(batch);
        sorted.sort(Comparator.comparingInt((ResolvedOp op) -> op.pos().getY())
                .thenComparingInt(op -> op.pos().getZ())
                .thenComparingInt(op -> op.pos().getX()));
        int i = 0;
        while (i < sorted.size()) {
            ResolvedOp first = sorted.get(i);
            int j = i + 1;
            while (j < sorted.size() && j - i < MAX_FILL_LENGTH) {
                ResolvedOp next = sorted.get(j);
                ResolvedOp previous = sorted.get(j - 1);
                if (next.pos().getY() != first.pos().getY()
                        || next.pos().getZ() != first.pos().getZ()
                        || next.pos().getX() != previous.pos().getX() + 1
                        || next.state() != first.state()) {
                    break;
                }
                j++;
            }
            String block = Blocks.stringify(first.state());
            int x = first.pos().getX();
            int y = first.pos().getY();
            int z = first.pos().getZ();
            if (j - i == 1) {
                connection.sendCommand("setblock " + x + " " + y + " " + z + " " + block);
            } else {
                connection.sendCommand("fill " + x + " " + y + " " + z + " " + (x + (j - i - 1)) + " " + y + " " + z + " " + block);
            }
            i = j;
        }
        done.accept(new BatchResult(0, null, batch.size(), Map.of(), List.of()));
    }
}
