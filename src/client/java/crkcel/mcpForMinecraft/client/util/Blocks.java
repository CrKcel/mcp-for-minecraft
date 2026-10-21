package crkcel.mcpForMinecraft.client.util;

import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.resources.Identifier;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.Property;
import org.jetbrains.annotations.Nullable;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;

public final class Blocks {
    private Blocks() {
    }

    /**
     * Parses {@code namespace:path[property=value,...]}. Returns null when the block is unknown.
     */
    public static @Nullable BlockState parse(String text) {
        if (text == null || text.isBlank()) {
            return null;
        }
        String id = text.trim();
        String properties = null;
        int bracket = id.indexOf('[');
        if (bracket >= 0) {
            if (!id.endsWith("]")) {
                return null;
            }
            properties = id.substring(bracket + 1, id.length() - 1);
            id = id.substring(0, bracket);
        }
        Identifier location = Identifier.tryParse(id);
        if (location == null) {
            return null;
        }
        Block block = BuiltInRegistries.BLOCK.getValue(location);
        if (block == null) {
            return null;
        }
        BlockState state = block.defaultBlockState();
        if (properties != null && !properties.isBlank()) {
            for (String pair : properties.split(",")) {
                int eq = pair.indexOf('=');
                if (eq <= 0) {
                    return null;
                }
                state = applyProperty(state, pair.substring(0, eq).trim(), pair.substring(eq + 1).trim());
                if (state == null) {
                    return null;
                }
            }
        }
        return state;
    }

    @SuppressWarnings({"rawtypes", "unchecked"})
    private static @Nullable BlockState applyProperty(BlockState state, String name, String value) {
        for (Property<?> property : state.getProperties()) {
            if (!property.getName().equals(name)) {
                continue;
            }
            Optional<? extends Comparable> parsed = property.getValue(value);
            if (parsed.isEmpty()) {
                return null;
            }
            return state.setValue((Property) property, parsed.get());
        }
        return null;
    }

    public static String stringify(BlockState state) {
        StringBuilder sb = new StringBuilder(BuiltInRegistries.BLOCK.getKey(state.getBlock()).toString());
        List<Property<?>> properties = new ArrayList<>(state.getProperties());
        if (properties.isEmpty()) {
            return sb.toString();
        }
        properties.sort(Comparator.comparing(Property::getName));
        sb.append('[');
        for (int i = 0; i < properties.size(); i++) {
            Property<?> property = properties.get(i);
            if (i > 0) {
                sb.append(',');
            }
            sb.append(property.getName()).append('=').append(valueName(state, property));
        }
        return sb.append(']').toString();
    }

    @SuppressWarnings({"rawtypes", "unchecked"})
    private static String valueName(BlockState state, Property<?> property) {
        Comparable value = state.getValue((Property) property);
        return ((Property) property).getName(value);
    }
}
