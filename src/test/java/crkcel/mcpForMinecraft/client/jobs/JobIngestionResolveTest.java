package crkcel.mcpForMinecraft.client.jobs;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.testutil.GameBootstrap;
import net.minecraft.core.Direction;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.stream.IntStream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

class JobIngestionResolveTest {
    private static final JobIngestion INGESTION = new JobIngestion(null, null, null);

    @BeforeAll
    static void bootstrap() {
        GameBootstrap.ensure();
    }

    private static JsonObject blockOp(int x, int y, int z, String block) {
        JsonObject op = new JsonObject();
        op.addProperty("x", x);
        op.addProperty("y", y);
        op.addProperty("z", z);
        op.addProperty("block", block);
        return op;
    }

    private static JsonObject entityOp(int x, int y, int z, String type) {
        JsonObject op = new JsonObject();
        op.addProperty("x", x);
        op.addProperty("y", y);
        op.addProperty("z", z);
        op.addProperty("type", type);
        return op;
    }

    @Test
    void resolvesValidBlockOps() {
        JobIngestion.ResolvedJob job = INGESTION.resolveJob(
                List.of(blockOp(0, 1, 2, "minecraft:stone"), blockOp(3, 4, 5, "oak_stairs[facing=east]")),
                List.of(),
                List.of());

        assertEquals(2, job.ops().size());
        assertEquals(0, job.invalid());
        assertTrue(job.invalidSamples().isEmpty());
        assertEquals(0, job.dataOps().size());
        assertEquals(0, job.entityOps().size());
        assertNotNull(job.ops().get(1).state());
    }

    @Test
    void reportsUnknownBlocksAndMalformedOps() {
        JsonObject missingBlock = new JsonObject();
        missingBlock.addProperty("x", 0);
        missingBlock.addProperty("y", 0);
        missingBlock.addProperty("z", 0);

        JobIngestion.ResolvedJob job = INGESTION.resolveJob(
                List.of(blockOp(0, 0, 0, "minecraft:not_a_real_block"), missingBlock),
                List.of(),
                List.of());

        assertTrue(job.ops().isEmpty());
        assertEquals(2, job.invalid());
        assertEquals(List.of("minecraft:not_a_real_block", missingBlock.toString()), job.invalidSamples());
    }

    @Test
    void capsTheReportedInvalidSamples() {
        List<JsonObject> rawOps = IntStream.range(0, 7)
                .mapToObj(i -> blockOp(i, 0, 0, "minecraft:nope"))
                .toList();
        JobIngestion.ResolvedJob job = INGESTION.resolveJob(rawOps, List.of(), List.of());
        assertEquals(7, job.invalid());
        assertEquals(5, job.invalidSamples().size());
    }

    @Test
    void resolvesDataOpsAndRejectsBadNbt() {
        JsonObject valid = new JsonObject();
        valid.addProperty("x", 1);
        valid.addProperty("y", 2);
        valid.addProperty("z", 3);
        valid.addProperty("nbt", "{a:1}");

        JsonObject badSyntax = new JsonObject();
        badSyntax.addProperty("x", 0);
        badSyntax.addProperty("y", 0);
        badSyntax.addProperty("z", 0);
        badSyntax.addProperty("nbt", "{a:");

        JsonObject tooLong = new JsonObject();
        tooLong.addProperty("x", 0);
        tooLong.addProperty("y", 0);
        tooLong.addProperty("z", 0);
        tooLong.addProperty("nbt", "{" + "a".repeat(9000) + "}");

        JobIngestion.ResolvedJob job = INGESTION.resolveJob(
                List.of(), List.of(valid, badSyntax, tooLong), List.of());

        assertEquals(1, job.dataOps().size());
        assertEquals(1, job.dataOps().getFirst().nbt().getIntOr("a", 0));
        assertEquals(2, job.invalidData());
        assertEquals(2, job.invalidDataSamples().size());
    }

    @Test
    void resolvesAllowedDecorationsAndInspectsTheirFacing() {
        JsonObject frame = entityOp(1, 2, 3, "minecraft:item_frame");
        frame.addProperty("facing", "north");
        frame.addProperty("yaw", 90f);
        JsonObject painting = entityOp(0, 0, 0, "minecraft:painting");

        JobIngestion.ResolvedJob job = INGESTION.resolveJob(
                List.of(), List.of(), List.of(frame, painting));

        assertEquals(2, job.entityOps().size());
        assertEquals(0, job.invalidEntities());
        ResolvedEntityOp resolvedFrame = job.entityOps().getFirst();
        assertEquals(Direction.NORTH, resolvedFrame.facing());
        assertEquals(90f, resolvedFrame.yaw());
        assertEquals(0f, resolvedFrame.pitch());
    }

    @Test
    void rejectsUnlistedUnknownAndMalformedDecorations() {
        JsonObject zombie = entityOp(0, 0, 0, "minecraft:zombie");
        JsonObject unknown = entityOp(0, 0, 0, "minecraft:not_a_real_entity");
        JsonObject badFacing = entityOp(0, 0, 0, "minecraft:item_frame");
        badFacing.addProperty("facing", "sideways");
        JsonObject notAnId = entityOp(0, 0, 0, "not a valid id");

        JobIngestion.ResolvedJob job = INGESTION.resolveJob(
                List.of(), List.of(), List.of(zombie, unknown, badFacing, notAnId));

        assertTrue(job.entityOps().isEmpty());
        assertEquals(4, job.invalidEntities());
        assertEquals(4, job.invalidEntitySamples().size());
    }

    @Test
    void keepsChannelsIndependent() {
        JobIngestion.ResolvedJob job = INGESTION.resolveJob(
                List.of(blockOp(0, 0, 0, "minecraft:stone")),
                List.of(),
                List.of(entityOp(0, 0, 0, "minecraft:zombie")));

        assertEquals(1, job.ops().size());
        assertEquals(0, job.invalid());
        assertTrue(job.dataOps().isEmpty());
        assertEquals(1, job.invalidEntities());
    }
}
