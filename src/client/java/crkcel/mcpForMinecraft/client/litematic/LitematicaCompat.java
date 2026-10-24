package crkcel.mcpForMinecraft.client.litematic;

import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.core.BlockPos;
import org.jetbrains.annotations.Nullable;

import java.nio.file.Path;

/**
 * Bridge to an optionally installed Litematica (投影). Every Litematica class
 * reference is confined to {@link Hooks}, which is only class-loaded after
 * {@link #isLoaded()} confirmed the mod is present.
 */
public final class LitematicaCompat {
    private LitematicaCompat() {
    }

    public record LoadOutcome(boolean loaded, @Nullable String error) {
    }

    public static boolean isLoaded() {
        try {
            return FabricLoader.getInstance().isModLoaded("litematica");
        } catch (RuntimeException | LinkageError e) {
            return false;
        }
    }

    /** Litematica's configured schematics folder when present, the default folder otherwise. */
    public static Path schematicsDirectory() {
        if (isLoaded()) {
            return Hooks.schematicsDirectory();
        }
        return gameDir().resolve("schematics");
    }

    private static Path gameDir() {
        try {
            return FabricLoader.getInstance().getGameDir();
        } catch (RuntimeException | LinkageError e) {
            return Path.of(".");
        }
    }

    /** Loads the exported file into Litematica as the selected, visible projection. */
    public static LoadOutcome loadProjection(Path file, String name, BlockPos origin) {
        if (!isLoaded()) {
            return new LoadOutcome(false, "Litematica is not installed");
        }
        return Hooks.loadProjection(file, name, origin);
    }

    private static final class Hooks {
        private static Path schematicsDirectory() {
            Path directory = fi.dy.masa.litematica.data.DataManager.getSchematicsBaseDirectory();
            return directory != null
                    ? directory
                    : FabricLoader.getInstance().getGameDir().resolve("schematics");
        }

        private static LitematicaCompat.LoadOutcome loadProjection(Path file, String name, BlockPos origin) {
            try {
                fi.dy.masa.litematica.schematic.LitematicaSchematic schematic =
                        fi.dy.masa.litematica.schematic.LitematicaSchematic.createFromFile(
                                file.getParent(), file.getFileName().toString());
                if (schematic == null) {
                    return new LitematicaCompat.LoadOutcome(false, "Litematica could not parse the exported file");
                }
                fi.dy.masa.litematica.data.SchematicHolder.getInstance().addSchematic(schematic, true);
                fi.dy.masa.litematica.schematic.placement.SchematicPlacementManager manager =
                        fi.dy.masa.litematica.data.DataManager.getSchematicPlacementManager();
                // Mirrors GuiSchematicLoad's placement flow: enabled + persisted, then selected.
                fi.dy.masa.litematica.schematic.placement.SchematicPlacement placement =
                        fi.dy.masa.litematica.schematic.placement.SchematicPlacement.createFor(
                                schematic, origin, name, true, true);
                manager.addSchematicPlacement(placement, true);
                manager.setSelectedSchematicPlacement(placement);
                return new LitematicaCompat.LoadOutcome(true, null);
            } catch (RuntimeException | LinkageError e) {
                return new LitematicaCompat.LoadOutcome(
                        false, e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
            }
        }
    }
}
