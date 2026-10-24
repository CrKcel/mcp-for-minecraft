package crkcel.mcpForMinecraft.client.palette;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.mojang.blaze3d.platform.NativeImage;
import crkcel.mcpForMinecraft.mixin.client.SpriteContentsAccessor;
import net.minecraft.client.Minecraft;
import net.minecraft.client.renderer.texture.SpriteContents;
import net.minecraft.client.renderer.texture.TextureAtlasSprite;
import net.minecraft.core.BlockPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.Identifier;
import net.minecraft.tags.BlockTags;
import net.minecraft.tags.TagKey;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.EmptyBlockGetter;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.Property;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/**
 * Builds a block palette from the client's registries, resource packs and the
 * stitched block atlas, so modded blocks are included automatically.
 */
public final class PaletteService {
    private static final Logger LOGGER = LoggerFactory.getLogger("mcp-for-minecraft/palette");
    private static final int PROPS_VERSION = 2;

    private static final List<Category> CATEGORIES = List.of(
            new Category("wool", BlockTags.WOOL),
            new Category("carpet", BlockTags.WOOL_CARPETS),
            new Category("concrete", BlockTags.CONCRETE),
            new Category("concrete_powder", BlockTags.CONCRETE_POWDERS),
            new Category("terracotta", BlockTags.TERRACOTTA),
            new Category("glazed_terracotta", BlockTags.GLAZED_TERRACOTTA),
            new Category("planks", BlockTags.PLANKS),
            new Category("logs", BlockTags.LOGS),
            new Category("leaves", BlockTags.LEAVES),
            new Category("stone", BlockTags.BASE_STONE_OVERWORLD),
            new Category("stone_bricks", BlockTags.STONE_BRICKS),
            new Category("sand", BlockTags.SAND),
            new Category("dirt", BlockTags.DIRT),
            new Category("flowers", BlockTags.FLOWERS),
            new Category("coral", BlockTags.CORAL_BLOCKS),
            new Category("glass", BlockTags.IMPERMEABLE),
            new Category("doors", BlockTags.WOODEN_DOORS),
            new Category("stairs", BlockTags.WOODEN_STAIRS),
            new Category("slabs", BlockTags.WOODEN_SLABS),
            new Category("fences", BlockTags.FENCES),
            new Category("fence_gates", BlockTags.FENCE_GATES),
            new Category("walls", BlockTags.WALLS));

    private final Minecraft mc;
    private final Path cachePath;
    private final ExecutorService worker = Executors.newSingleThreadExecutor(task -> {
        Thread thread = new Thread(task, "mcp-for-minecraft-palette");
        thread.setDaemon(true);
        return thread;
    });

    private volatile CompletableFuture<JsonObject> future;

    public PaletteService(Minecraft mc, Path configDir) {
        this.mc = mc;
        this.cachePath = configDir.resolve("palette.json");
    }

    /** Called on world join so resource pack / mod changes get picked up. */
    public synchronized void reset() {
        future = null;
    }

    public synchronized void startIfNeeded() {
        if (future != null) {
            return;
        }
        future = CompletableFuture.supplyAsync(this::loadOrBuild, worker);
    }

    public JsonObject get(long timeout, TimeUnit unit) throws Exception {
        startIfNeeded();
        CompletableFuture<JsonObject> current = future;
        try {
            return current.get(timeout, unit);
        } catch (TimeoutException e) {
            throw new TimeoutException("palette is still being built");
        } catch (CompletionException e) {
            // A failed build must not stay cached: reset so the next query retries
            // instead of rethrowing the same transient IO error until world change.
            synchronized (this) {
                if (future == current) {
                    future = null;
                }
            }
            throw new RuntimeException("palette build failed: " + e.getCause(), e.getCause());
        }
    }

    public void shutdown() {
        worker.shutdownNow();
    }

    private JsonObject loadOrBuild() {
        try {
            String hash = computeHash();
            if (Files.exists(cachePath)) {
                JsonObject cached = JsonParser.parseString(Files.readString(cachePath)).getAsJsonObject();
                if (hash.equals(cached.get("hash").getAsString())
                        && cached.has("allBlocks")
                        && cached.has("propsVersion")
                        && cached.get("propsVersion").getAsInt() == PROPS_VERSION) {
                    return cached;
                }
            }
            JsonObject built = build(hash);
            Files.createDirectories(cachePath.getParent());
            Files.writeString(cachePath, built.toString());
            return built;
        } catch (Exception e) {
            throw new CompletionException(e);
        }
    }

    private String computeHash() throws Exception {
        List<Identifier> blockIds = new ArrayList<>(BuiltInRegistries.BLOCK.keySet());
        blockIds.sort(Comparator.comparing(Identifier::toString));
        String packs = String.join(",", mc.getResourcePackRepository().getSelectedIds());
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        digest.update(packs.getBytes(StandardCharsets.UTF_8));
        // Tags are only bound after joining a world, so they must participate in
        // the hash; otherwise a palette built at the main menu would be reused.
        for (Identifier id : blockIds) {
            digest.update((byte) '\n');
            digest.update(id.toString().getBytes(StandardCharsets.UTF_8));
            Block block = BuiltInRegistries.BLOCK.getValue(id);
            List<String> tags = new ArrayList<>(BuiltInRegistries.BLOCK.wrapAsHolder(block).tags()
                    .map(tag -> tag.location().toString())
                    .toList());
            tags.sort(String::compareTo);
            for (String tag : tags) {
                digest.update((byte) '|');
                digest.update(tag.getBytes(StandardCharsets.UTF_8));
            }
        }
        return HexFormat.of().formatHex(digest.digest()).substring(0, 16);
    }

    private JsonObject build(String hash) {
        JsonArray blocks = new JsonArray();
        List<Identifier> ids = new ArrayList<>(BuiltInRegistries.BLOCK.keySet());
        ids.sort(Comparator.comparing(Identifier::toString));
        for (Identifier id : ids) {
            Block block = BuiltInRegistries.BLOCK.getValue(id);
            BlockState state = block.defaultBlockState();
            if (state.isAir()) {
                continue;
            }
            Item item = block.asItem();
            if (item == Items.AIR) {
                continue;
            }
            int[] color = averageColorOf(state);
            if (color == null) {
                continue;
            }
            List<String> tags = BuiltInRegistries.BLOCK.wrapAsHolder(block).tags()
                    .map(tag -> tag.location().toString())
                    .toList();
            JsonObject entry = new JsonObject();
            entry.addProperty("id", id.toString());
            entry.addProperty("hex", String.format("#%02x%02x%02x", color[0], color[1], color[2]));
            entry.addProperty("category", categoryOf(block));
            entry.addProperty("full", state.isCollisionShapeFullBlock(EmptyBlockGetter.INSTANCE, BlockPos.ZERO));
            JsonArray tagArray = new JsonArray();
            tags.forEach(tagArray::add);
            entry.add("tags", tagArray);
            JsonObject props = new JsonObject();
            for (Property<?> property : block.getStateDefinition().getProperties()) {
                props.add(property.getName(), propertyValues(property));
            }
            if (!props.isEmpty()) {
                entry.add("props", props);
            }
            blocks.add(entry);
        }
        JsonObject root = new JsonObject();
        root.addProperty("mc", "26.2");
        root.addProperty("hash", hash);
        root.addProperty("propsVersion", PROPS_VERSION);
        root.add("blocks", blocks);
        JsonArray allBlocks = new JsonArray();
        for (Identifier id : ids) {
            allBlocks.add(id.toString());
        }
        root.add("allBlocks", allBlocks);
        LOGGER.info("Built palette with {} blocks ({} registry ids)", blocks.size(), allBlocks.size());
        return root;
    }

    private String categoryOf(Block block) {
        for (Category category : CATEGORIES) {
            if (BuiltInRegistries.BLOCK.wrapAsHolder(block).is(category.tag())) {
                return category.name();
            }
        }
        return "other";
    }

    // The sprite and its image are owned by the texture atlas; closing them would break rendering.
    @SuppressWarnings("resource")
    private int[] averageColorOf(BlockState state) {
        try {
            TextureAtlasSprite sprite = mc.getModelManager().getBlockStateModelSet()
                    .getParticleMaterial(state)
                    .sprite();
            SpriteContents contents = sprite.contents();
            NativeImage image = ((SpriteContentsAccessor) contents).mcpForMinecraft$originalImage();
            if (image == null) {
                return null;
            }
            long red = 0;
            long green = 0;
            long blue = 0;
            long count = 0;
            int width = image.getWidth();
            int height = image.getHeight();
            for (int y = 0; y < height; y++) {
                for (int x = 0; x < width; x++) {
                    int pixel = image.getPixel(x, y);
                    int alpha = (pixel >>> 24) & 0xFF;
                    if (alpha < 128) {
                        continue;
                    }
                    red += (pixel >> 16) & 0xFF;
                    green += (pixel >> 8) & 0xFF;
                    blue += pixel & 0xFF;
                    count++;
                }
            }
            if (count == 0) {
                return null;
            }
            return new int[]{(int) (red / count), (int) (green / count), (int) (blue / count)};
        } catch (Throwable t) {
            return null;
        }
    }

    @SuppressWarnings({"rawtypes", "unchecked"})
    private static JsonArray propertyValues(Property property) {
        JsonArray values = new JsonArray();
        for (Object value : property.getPossibleValues()) {
            values.add(property.getName((Comparable) value));
        }
        return values;
    }

    private record Category(String name, TagKey<Block> tag) {
    }
}
