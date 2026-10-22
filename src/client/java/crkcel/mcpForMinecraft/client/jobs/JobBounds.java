package crkcel.mcpForMinecraft.client.jobs;

import com.google.gson.JsonObject;
import net.minecraft.core.BlockPos;
import net.minecraft.world.phys.AABB;

import java.util.List;

public record JobBounds(int minX, int minY, int minZ, int maxX, int maxY, int maxZ) {
    public static JobBounds ofOps(List<ResolvedOp> ops) {
        return ofDecor(ops, List.of(), List.of());
    }

    public static JobBounds ofDecor(
            List<ResolvedOp> ops,
            List<ResolvedDataOp> dataOps,
            List<ResolvedEntityOp> entityOps) {
        if (ops.isEmpty() && dataOps.isEmpty() && entityOps.isEmpty()) {
            return null;
        }
        int minX = Integer.MAX_VALUE;
        int minY = Integer.MAX_VALUE;
        int minZ = Integer.MAX_VALUE;
        int maxX = Integer.MIN_VALUE;
        int maxY = Integer.MIN_VALUE;
        int maxZ = Integer.MIN_VALUE;
        for (ResolvedOp op : ops) {
            BlockPos pos = op.pos();
            minX = Math.min(minX, pos.getX());
            minY = Math.min(minY, pos.getY());
            minZ = Math.min(minZ, pos.getZ());
            maxX = Math.max(maxX, pos.getX());
            maxY = Math.max(maxY, pos.getY());
            maxZ = Math.max(maxZ, pos.getZ());
        }
        for (ResolvedDataOp op : dataOps) {
            BlockPos pos = op.pos();
            minX = Math.min(minX, pos.getX());
            minY = Math.min(minY, pos.getY());
            minZ = Math.min(minZ, pos.getZ());
            maxX = Math.max(maxX, pos.getX());
            maxY = Math.max(maxY, pos.getY());
            maxZ = Math.max(maxZ, pos.getZ());
        }
        for (ResolvedEntityOp op : entityOps) {
            BlockPos pos = op.pos();
            minX = Math.min(minX, pos.getX());
            minY = Math.min(minY, pos.getY());
            minZ = Math.min(minZ, pos.getZ());
            maxX = Math.max(maxX, pos.getX());
            maxY = Math.max(maxY, pos.getY());
            maxZ = Math.max(maxZ, pos.getZ());
        }
        return new JobBounds(minX, minY, minZ, maxX, maxY, maxZ);
    }

    public static JobBounds ofEntries(List<UndoJournal.Entry> entries) {
        return ofEntries(entries, List.of());
    }

    public static JobBounds ofEntries(List<UndoJournal.Entry> entries, List<BeSnapshot> beSnapshots) {
        if (entries.isEmpty() && beSnapshots.isEmpty()) {
            return null;
        }
        int minX = Integer.MAX_VALUE;
        int minY = Integer.MAX_VALUE;
        int minZ = Integer.MAX_VALUE;
        int maxX = Integer.MIN_VALUE;
        int maxY = Integer.MIN_VALUE;
        int maxZ = Integer.MIN_VALUE;
        for (UndoJournal.Entry entry : entries) {
            BlockPos pos = entry.pos();
            minX = Math.min(minX, pos.getX());
            minY = Math.min(minY, pos.getY());
            minZ = Math.min(minZ, pos.getZ());
            maxX = Math.max(maxX, pos.getX());
            maxY = Math.max(maxY, pos.getY());
            maxZ = Math.max(maxZ, pos.getZ());
        }
        for (BeSnapshot snapshot : beSnapshots) {
            BlockPos pos = snapshot.pos();
            minX = Math.min(minX, pos.getX());
            minY = Math.min(minY, pos.getY());
            minZ = Math.min(minZ, pos.getZ());
            maxX = Math.max(maxX, pos.getX());
            maxY = Math.max(maxY, pos.getY());
            maxZ = Math.max(maxZ, pos.getZ());
        }
        return new JobBounds(minX, minY, minZ, maxX, maxY, maxZ);
    }

    public JsonObject toJson() {
        JsonObject json = new JsonObject();
        json.addProperty("minX", minX);
        json.addProperty("minY", minY);
        json.addProperty("minZ", minZ);
        json.addProperty("maxX", maxX);
        json.addProperty("maxY", maxY);
        json.addProperty("maxZ", maxZ);
        return json;
    }

    public AABB toAabb() {
        return AABB.encapsulatingFullBlocks(
                new BlockPos(minX, minY, minZ),
                new BlockPos(maxX, maxY, maxZ));
    }
}
