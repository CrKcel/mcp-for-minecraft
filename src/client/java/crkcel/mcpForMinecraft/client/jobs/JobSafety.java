package crkcel.mcpForMinecraft.client.jobs;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import net.minecraft.client.Minecraft;
import net.minecraft.core.BlockPos;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.phys.AABB;

import java.util.ArrayList;
import java.util.List;

public record JobSafety(
        boolean playerOverlap,
        int opsInPlayerBox,
        int airOpsInPlayerBox,
        int nearbyEntities,
        int entityCount,
        List<String> warnings) {

    public static JobSafety empty() {
        return new JobSafety(false, 0, 0, 0, 0, List.of());
    }

    public static JobSafety inspect(
            Minecraft mc,
            List<ResolvedOp> ops,
            List<ResolvedEntityOp> entityOps,
            JobBounds bounds) {
        if (mc.player == null || mc.level == null || bounds == null) {
            return empty();
        }
        AABB jobBox = bounds.toAabb();
        boolean ignorePlayer = mc.player.isCreative() || mc.player.isSpectator();
        boolean playerOverlap = false;
        int opsInPlayerBox = 0;
        int airOpsInPlayerBox = 0;
        int entitiesInPlayerBox = 0;

        if (!ignorePlayer) {
            AABB playerBox = mc.player.getBoundingBox();
            playerOverlap = playerBox.intersects(jobBox);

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

            for (ResolvedEntityOp op : entityOps) {
                BlockPos pos = op.pos();
                if (pos.getX() + 1.0 > playerBox.minX && pos.getX() < playerBox.maxX
                        && pos.getY() + 1.0 > playerBox.minY && pos.getY() < playerBox.maxY
                        && pos.getZ() + 1.0 > playerBox.minZ && pos.getZ() < playerBox.maxZ) {
                    entitiesInPlayerBox++;
                }
            }
        }

        int nearbyEntities = 0;
        for (Entity entity : mc.level.getEntities(
                mc.player, jobBox.inflate(1.0), e -> e != mc.player && e.isAlive())) {
            if (entity.getBoundingBox().intersects(jobBox)) {
                nearbyEntities++;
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
        if (entitiesInPlayerBox > 0) {
            warnings.add(entitiesInPlayerBox + " decoration entities would spawn inside the player's position.");
        }
        if (entityOps.size() > 64) {
            warnings.add(entityOps.size() + " decoration entities will be spawned; this may cause a short stall.");
        }
        return new JobSafety(
                playerOverlap,
                opsInPlayerBox,
                airOpsInPlayerBox,
                nearbyEntities,
                entityOps.size(),
                List.copyOf(warnings));
    }

    public JsonObject toJson() {
        JsonObject json = new JsonObject();
        json.addProperty("playerOverlap", playerOverlap);
        json.addProperty("opsInPlayerBox", opsInPlayerBox);
        json.addProperty("airOpsInPlayerBox", airOpsInPlayerBox);
        json.addProperty("nearbyEntities", nearbyEntities);
        json.addProperty("entityCount", entityCount);
        JsonArray warningArray = new JsonArray();
        warnings.forEach(warningArray::add);
        json.add("warnings", warningArray);
        return json;
    }
}
