package crkcel.mcpForMinecraft.client.jobs;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.minecraft.client.Minecraft;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.phys.AABB;

import java.util.ArrayList;
import java.util.List;

public record JobSafety(
        boolean playerOverlap,
        int opsInPlayerBox,
        int airOpsInPlayerBox,
        int nearbyEntities,
        List<String> warnings) {

    public static JobSafety empty() {
        return new JobSafety(false, 0, 0, 0, List.of());
    }

    public static JobSafety inspect(Minecraft mc, List<ResolvedOp> ops, JobBounds bounds) {
        if (mc.player == null || mc.level == null || bounds == null) {
            return empty();
        }
        AABB playerBox = mc.player.getBoundingBox();
        AABB jobBox = bounds.toAabb();
        boolean playerOverlap = playerBox.intersects(jobBox);

        int opsInPlayerBox = 0;
        int airOpsInPlayerBox = 0;
        for (ResolvedOp op : ops) {
            double x1 = op.pos().getX();
            double y1 = op.pos().getY();
            double z1 = op.pos().getZ();
            double x2 = x1 + 1.0;
            double y2 = y1 + 1.0;
            double z2 = z1 + 1.0;
            boolean intersects = x1 < playerBox.maxX && x2 > playerBox.minX
                    && y1 < playerBox.maxY && y2 > playerBox.minY
                    && z1 < playerBox.maxZ && z2 > playerBox.minZ;
            if (!intersects) {
                continue;
            }
            opsInPlayerBox++;
            if (op.state() != null && op.state().isAir()) {
                airOpsInPlayerBox++;
            }
        }

        int nearbyEntities = 0;
        AABB area = playerBox.inflate(12.0);
        if (area.intersects(jobBox)) {
            for (Entity entity : mc.level.getEntities(mc.player, area, e -> e != mc.player && e.isAlive())) {
                if (entity.getBoundingBox().intersects(jobBox)) {
                    nearbyEntities++;
                }
            }
        }

        List<String> warnings = new ArrayList<>();
        if (playerOverlap) {
            warnings.add("The build region overlaps the player's position.");
        }
        if (airOpsInPlayerBox > 0) {
            warnings.add(airOpsInPlayerBox + " air/clear ops target the player's position.");
        }
        if (nearbyEntities > 0) {
            warnings.add(nearbyEntities + " nearby entities are inside the build region.");
        }
        return new JobSafety(playerOverlap, opsInPlayerBox, airOpsInPlayerBox, nearbyEntities, List.copyOf(warnings));
    }

    public JsonObject toJson() {
        JsonObject json = new JsonObject();
        json.addProperty("playerOverlap", playerOverlap);
        json.addProperty("opsInPlayerBox", opsInPlayerBox);
        json.addProperty("airOpsInPlayerBox", airOpsInPlayerBox);
        json.addProperty("nearbyEntities", nearbyEntities);
        JsonArray warningArray = new JsonArray();
        warnings.forEach(warningArray::add);
        json.add("warnings", warningArray);
        return json;
    }
}
