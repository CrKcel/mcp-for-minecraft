package crkcel.mcpForMinecraft.client.survival.craft;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.survival.InventoryAdapter;
import crkcel.mcpForMinecraft.client.survival.SurvivalError;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.screens.recipebook.RecipeCollection;
import net.minecraft.resources.ResourceKey;
import net.minecraft.server.MinecraftServer;
import net.minecraft.util.context.ContextMap;
import net.minecraft.world.entity.player.StackedItemContents;
import net.minecraft.world.inventory.Slot;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.crafting.Recipe;
import net.minecraft.world.item.crafting.RecipeHolder;
import net.minecraft.world.item.crafting.RecipeManager;
import net.minecraft.world.item.crafting.RecipeType;
import net.minecraft.world.item.crafting.display.FurnaceRecipeDisplay;
import net.minecraft.world.item.crafting.display.RecipeDisplay;
import net.minecraft.world.item.crafting.display.RecipeDisplayEntry;
import net.minecraft.world.item.crafting.display.RecipeDisplayId;
import net.minecraft.world.item.crafting.display.ShapedCraftingRecipeDisplay;
import net.minecraft.world.item.crafting.display.ShapelessCraftingRecipeDisplay;
import net.minecraft.world.item.crafting.display.SlotDisplay;
import net.minecraft.world.item.crafting.display.SlotDisplayContext;
import net.minecraft.world.item.crafting.display.SmithingRecipeDisplay;
import net.minecraft.world.item.crafting.display.StonecutterRecipeDisplay;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Recipe read model for query_recipe and the single place that maps
 * recipe/display ids to executable client recipe-book entries. Singleplayer
 * queries the integrated server's full RecipeManager; multiplayer is limited to
 * the client recipe book (unlocked recipes only).
 */
public final class RecipeCatalog {
    public static final int MAX_LIMIT = 50;

    public record IngredientOption(String item, String name) {
    }

    public record Requirement(int count, List<IngredientOption> options, boolean truncated) {
    }

    /** One recipe candidate together with its display entry and (server-side) recipe id. */
    public record Candidate(RecipeDisplayEntry entry, String recipeId, Recipe<?> recipe) {
    }

    /** Fully resolved recipe ready for a craft task. */
    public record ResolvedRecipe(
            Candidate candidate,
            RecipeDisplayId displayId,
            ItemStack output,
            String type,
            String station,
            int width,
            int height,
            int ingredientSlots,
            boolean needsTable,
            boolean unlocked,
            boolean craftable,
            List<Requirement> requirements) {
    }

    private RecipeCatalog() {
    }

    // ------------------------------------------------------------------ queries

    public static JsonObject query(Minecraft mc, JsonObject args) {
        String query = normalizeQuery(args.has("query") ? args.get("query").getAsString() : null);
        String output = args.has("output") && !args.get("output").isJsonNull()
                ? InventoryAdapter.normalizeId(args.get("output").getAsString())
                : null;
        String typeFilter = args.has("type") && !args.get("type").isJsonNull()
                ? args.get("type").getAsString().toLowerCase(Locale.ROOT)
                : "all";
        boolean craftableOnly = args.has("craftableOnly") && args.get("craftableOnly").getAsBoolean();
        int limit = args.has("limit") && args.get("limit").isJsonPrimitive() ? args.get("limit").getAsInt() : 20;
        limit = Math.clamp(limit, 1, MAX_LIMIT);

        MinecraftServer server = mc.getSingleplayerServer();
        List<Candidate> candidates = server != null ? serverCandidates(server) : clientCandidates(mc);
        Set<Integer> unlocked = unlockedIds(mc);
        StackedItemContents contents = playerContents(mc);
        List<JsonObject> recipes = new ArrayList<>();
        for (Candidate candidate : candidates) {
            JsonObject json = describe(mc, candidate, unlocked, contents);
            if (output != null && !output.equals(json.getAsJsonObject("output").get("item").getAsString())) {
                continue;
            }
            if (!"all".equals(typeFilter) && !typeFilter.equals(json.get("type").getAsString())) {
                continue;
            }
            if (craftableOnly && !json.get("craftable").getAsBoolean()) {
                continue;
            }
            if (query != null && !matchesQuery(json, query)) {
                continue;
            }
            recipes.add(json);
        }
        recipes.sort(Comparator
                .comparing((JsonObject json) -> output != null
                        && output.equals(json.getAsJsonObject("output").get("item").getAsString()) ? 0 : 1)
                .thenComparing(json -> json.get("craftable").getAsBoolean() ? 0 : 1)
                .thenComparing(json -> json.get("unlocked").getAsBoolean() ? 0 : 1)
                .thenComparingInt(json -> json.get("displayId").getAsInt()));

        int total = recipes.size();
        JsonObject result = new JsonObject();
        result.addProperty("source", server != null ? "server" : "recipe_book");
        result.addProperty("count", Math.min(total, limit));
        result.addProperty("total", total);
        result.addProperty("truncated", total > limit);
        if (server == null) {
            result.addProperty("note", "multiplayer clients only see recipes already unlocked in the recipe book");
        } else {
            result.add("note", com.google.gson.JsonNull.INSTANCE);
        }
        JsonArray array = new JsonArray();
        for (int i = 0; i < total && i < limit; i++) {
            array.add(recipes.get(i));
        }
        result.add("recipes", array);
        return result;
    }

    // ----------------------------------------------------------------- resolve

    public static ResolvedRecipe resolve(Minecraft mc, JsonObject args) {
        Set<Integer> unlocked = unlockedIds(mc);
        StackedItemContents contents = playerContents(mc);
        Candidate found;
        if (args.has("displayId") && args.get("displayId").isJsonPrimitive()) {
            int displayId = args.get("displayId").getAsInt();
            found = byDisplayId(mc, displayId);
        } else if (args.has("recipe") && !args.get("recipe").isJsonNull()) {
            String recipeId = InventoryAdapter.normalizeId(args.get("recipe").getAsString());
            MinecraftServer server = mc.getSingleplayerServer();
            if (server == null) {
                throw new SurvivalError("recipe_not_unlocked",
                        "recipe ids are only resolvable in singleplayer; use displayId or item instead");
            }
            found = byRecipeId(server.getRecipeManager(), recipeId);
            if (found == null) {
                throw new SurvivalError("no_recipe", "no recipe with id '" + recipeId + "'");
            }
        } else if (args.has("item") && !args.get("item").isJsonNull()) {
            String item = InventoryAdapter.normalizeId(args.get("item").getAsString());
            found = chooseByOutput(mc, item, unlocked, contents);
            if (found == null) {
                throw new SurvivalError("no_recipe", "no recipe produces '" + item + "'");
            }
        } else {
            throw new IllegalArgumentException("provide one of 'recipe', 'displayId' or 'item'");
        }

        if (found == null) {
            throw new SurvivalError("no_recipe", "the requested recipe is not available");
        }
        RecipeDisplayEntry entry = found.entry();
        RecipeDisplayId displayId = entry.id();
        if (!unlocked.contains(displayId.index())) {
            throw new SurvivalError("recipe_not_unlocked",
                    "this recipe is not unlocked in the recipe book yet; obtain the ingredients or use a known one");
        }
        RecipeDisplay display = entry.display();
        if (!(display instanceof ShapedCraftingRecipeDisplay) && !(display instanceof ShapelessCraftingRecipeDisplay)) {
            throw new SurvivalError("no_recipe",
                    "craft_item only handles crafting-table recipes; use manage_container/furnace tools for this one");
        }
        int width = display instanceof ShapedCraftingRecipeDisplay shaped ? shaped.width() : -1;
        int height = display instanceof ShapedCraftingRecipeDisplay shaped ? shaped.height() : -1;
        int ingredientSlots = ingredientDisplays(display).size();
        boolean needsTable = CraftPlanner.usesTable(width, height, ingredientSlots);
        String station = needsTable ? "table" : "inventory";
        List<Requirement> requirements = requirements(display, context(mc));
        ItemStack output = firstOutput(entry, mc);
        if (output.isEmpty()) {
            throw new SurvivalError("no_recipe", "this recipe has no resolvable output item");
        }
        return new ResolvedRecipe(found, displayId, output, "crafting", station, width, height,
                ingredientSlots, needsTable, true, entry.canCraft(contents), requirements);
    }

    /** Best-effort missing-material report for a resolved recipe. */
    public static JsonArray missing(Minecraft mc, ResolvedRecipe recipe) {
        Map<String, Integer> counts = inventoryCounts(mc);
        JsonArray missing = new JsonArray();
        for (Requirement requirement : recipe.requirements()) {
            for (int i = 0; i < requirement.count(); i++) {
                IngredientOption taken = null;
                for (IngredientOption option : requirement.options()) {
                    int available = counts.getOrDefault(option.item(), 0);
                    if (available > 0) {
                        counts.put(option.item(), available - 1);
                        taken = option;
                        break;
                    }
                }
                if (taken == null) {
                    JsonObject entry = new JsonObject();
                    entry.addProperty("count", 1);
                    JsonArray options = new JsonArray();
                    for (IngredientOption option : requirement.options()) {
                        options.add(option.item());
                    }
                    if (options.isEmpty()) {
                        continue;
                    }
                    entry.add("options", options);
                    missing.add(entry);
                }
            }
        }
        return missing;
    }

    public static JsonObject recipeSummary(ResolvedRecipe recipe) {
        JsonObject json = new JsonObject();
        json.addProperty("displayId", recipe.displayId().index());
        if (recipe.candidate().recipeId() != null) {
            json.addProperty("id", recipe.candidate().recipeId());
        } else {
            json.add("id", com.google.gson.JsonNull.INSTANCE);
        }
        JsonObject output = new JsonObject();
        output.addProperty("item", InventoryAdapter.itemId(recipe.output()));
        output.addProperty("count", recipe.output().getCount());
        json.add("output", output);
        json.addProperty("station", recipe.station());
        return json;
    }

    public static JsonArray alternatives(Minecraft mc, String item, int exceptDisplayId) {
        Set<Integer> unlocked = unlockedIds(mc);
        StackedItemContents contents = playerContents(mc);
        String wanted = InventoryAdapter.normalizeId(item);
        JsonArray alternatives = new JsonArray();
        for (Candidate candidate : candidates(mc)) {
            if (candidate.entry().id().index() == exceptDisplayId) {
                continue;
            }
            JsonObject json = describe(mc, candidate, unlocked, contents);
            if (!wanted.equals(json.getAsJsonObject("output").get("item").getAsString())) {
                continue;
            }
            JsonObject entry = new JsonObject();
            entry.addProperty("displayId", candidate.entry().id().index());
            entry.add("output", json.get("output"));
            alternatives.add(entry);
            if (alternatives.size() >= 3) {
                break;
            }
        }
        return alternatives;
    }

    // ------------------------------------------------------------- candidates

    private static List<Candidate> candidates(Minecraft mc) {
        MinecraftServer server = mc.getSingleplayerServer();
        return server != null ? serverCandidates(server) : clientCandidates(mc);
    }

    private static List<Candidate> clientCandidates(Minecraft mc) {
        List<Candidate> list = new ArrayList<>();
        if (mc.player == null) {
            return list;
        }
        for (RecipeCollection collection : mc.player.getRecipeBook().getCollections()) {
            for (RecipeDisplayEntry entry : collection.getRecipes()) {
                list.add(new Candidate(entry, null, null));
            }
        }
        return list;
    }

    private static List<Candidate> serverCandidates(MinecraftServer server) {
        RecipeManager manager = server.getRecipeManager();
        List<Candidate> list = new ArrayList<>();
        for (RecipeHolder<?> holder : manager.getRecipes()) {
            String recipeId = holder.id().identifier().toString();
            manager.listDisplaysForRecipe(holder.id(), display ->
                    list.add(new Candidate(display, recipeId, holder.value())));
        }
        return list;
    }

    private static Candidate byDisplayId(Minecraft mc, int displayId) {
        for (Candidate candidate : candidates(mc)) {
            if (candidate.entry().id().index() == displayId) {
                return candidate;
            }
        }
        return null;
    }

    private static Candidate byRecipeId(RecipeManager manager, String recipeId) {
        for (RecipeHolder<?> holder : manager.getRecipes()) {
            if (holder.id().identifier().toString().equals(recipeId)) {
                ResourceKey<Recipe<?>> found = holder.id();
                List<Candidate> list = new ArrayList<>();
                manager.listDisplaysForRecipe(found, display ->
                        list.add(new Candidate(display, recipeId, holder.value())));
                return list.isEmpty() ? null : list.getFirst();
            }
        }
        return null;
    }

    private static Candidate chooseByOutput(Minecraft mc, String item, Set<Integer> unlocked,
            StackedItemContents contents) {
        Candidate best = null;
        int bestScore = Integer.MIN_VALUE;
        for (Candidate candidate : candidates(mc)) {
            JsonObject json = describe(mc, candidate, unlocked, contents);
            if (!item.equals(json.getAsJsonObject("output").get("item").getAsString())) {
                continue;
            }
            boolean craftable = json.get("craftable").getAsBoolean();
            boolean isUnlocked = json.get("unlocked").getAsBoolean();
            boolean inventoryStation = "inventory".equals(json.get("station").getAsString());
            int score = (isUnlocked ? 4 : 0) + (craftable ? 2 : 0) + (inventoryStation ? 1 : 0);
            if (best == null || score > bestScore
                    || (score == bestScore && candidate.entry().id().index() < best.entry().id().index())) {
                best = candidate;
                bestScore = score;
            }
        }
        return best;
    }

    // -------------------------------------------------------------- describe

    private static JsonObject describe(Minecraft mc, Candidate candidate, Set<Integer> unlocked,
            StackedItemContents contents) {
        RecipeDisplayEntry entry = candidate.entry();
        RecipeDisplay display = entry.display();
        ContextMap context = context(mc);
        List<ItemStack> outputs = entry.resultItems(context);
        ItemStack output = outputs.isEmpty() ? ItemStack.EMPTY : outputs.getFirst();

        JsonObject json = new JsonObject();
        json.addProperty("displayId", entry.id().index());
        if (candidate.recipeId() != null) {
            json.addProperty("id", candidate.recipeId());
        } else {
            json.add("id", com.google.gson.JsonNull.INSTANCE);
        }
        json.addProperty("type", type(display, candidate.recipe()));
        json.addProperty("station", station(display, candidate.recipe()));

        JsonObject outputJson = new JsonObject();
        String outputId = InventoryAdapter.itemId(output);
        outputJson.addProperty("item", outputId == null ? "" : outputId);
        outputJson.addProperty("count", output.isEmpty() ? 0 : output.getCount());
        outputJson.addProperty("name", output.isEmpty() ? "" : output.getHoverName().getString());
        json.add("output", outputJson);
        JsonArray outputsJson = new JsonArray();
        for (ItemStack stack : outputs) {
            if (stack.isEmpty()) {
                continue;
            }
            JsonObject element = new JsonObject();
            element.addProperty("item", InventoryAdapter.itemId(stack));
            element.addProperty("count", stack.getCount());
            element.addProperty("name", stack.getHoverName().getString());
            outputsJson.add(element);
        }
        json.add("outputs", outputsJson);

        if (display instanceof ShapedCraftingRecipeDisplay shaped) {
            json.addProperty("width", shaped.width());
            json.addProperty("height", shaped.height());
        }
        JsonArray ingredients = new JsonArray();
        for (Requirement requirement : requirements(display, context)) {
            ingredients.add(ingredientJson(requirement));
        }
        json.add("ingredients", ingredients);

        json.addProperty("craftable", entry.canCraft(contents));
        json.addProperty("unlocked", unlocked.contains(entry.id().index()));
        if (display instanceof FurnaceRecipeDisplay furnace) {
            json.addProperty("duration", furnace.duration());
            json.addProperty("experience", furnace.experience());
        } else {
            json.add("duration", com.google.gson.JsonNull.INSTANCE);
            json.add("experience", com.google.gson.JsonNull.INSTANCE);
        }
        return json;
    }

    private static String type(RecipeDisplay display, Recipe<?> recipe) {
        if (recipe != null) {
            RecipeType<?> type = recipe.getType();
            if (type == RecipeType.CRAFTING) return "crafting";
            if (type == RecipeType.SMELTING) return "smelting";
            if (type == RecipeType.BLASTING) return "blasting";
            if (type == RecipeType.SMOKING) return "smoking";
            if (type == RecipeType.CAMPFIRE_COOKING) return "campfire";
            if (type == RecipeType.STONECUTTING) return "stonecutting";
            if (type == RecipeType.SMITHING) return "smithing";
            return "other";
        }
        if (display instanceof ShapedCraftingRecipeDisplay || display instanceof ShapelessCraftingRecipeDisplay) {
            return "crafting";
        }
        if (display instanceof FurnaceRecipeDisplay) return "smelting";
        if (display instanceof StonecutterRecipeDisplay) return "stonecutting";
        if (display instanceof SmithingRecipeDisplay) return "smithing";
        return "other";
    }

    private static String station(RecipeDisplay display, Recipe<?> recipe) {
        if (recipe != null) {
            RecipeType<?> type = recipe.getType();
            if (type == RecipeType.SMELTING) return "furnace";
            if (type == RecipeType.BLASTING) return "blast_furnace";
            if (type == RecipeType.SMOKING) return "smoker";
            if (type == RecipeType.CAMPFIRE_COOKING) return "campfire";
            if (type == RecipeType.STONECUTTING) return "stonecutter";
            if (type == RecipeType.SMITHING) return "smithing";
        }
        if (display instanceof FurnaceRecipeDisplay) return "furnace";
        if (display instanceof StonecutterRecipeDisplay) return "stonecutter";
        if (display instanceof SmithingRecipeDisplay) return "smithing";
        if (display instanceof ShapedCraftingRecipeDisplay shaped) {
            return shaped.width() > 2 || shaped.height() > 2 ? "table" : "inventory";
        }
        if (display instanceof ShapelessCraftingRecipeDisplay shapeless) {
            return shapeless.ingredients().size() > 4 ? "table" : "inventory";
        }
        return "unknown";
    }

    private static List<SlotDisplay> ingredientDisplays(RecipeDisplay display) {
        List<SlotDisplay> list = new ArrayList<>();
        if (display instanceof ShapedCraftingRecipeDisplay shaped) {
            list.addAll(shaped.ingredients());
        } else if (display instanceof ShapelessCraftingRecipeDisplay shapeless) {
            list.addAll(shapeless.ingredients());
        } else if (display instanceof FurnaceRecipeDisplay furnace) {
            list.add(furnace.ingredient());
        } else if (display instanceof StonecutterRecipeDisplay stonecutter) {
            list.add(stonecutter.input());
        } else if (display instanceof SmithingRecipeDisplay smithing) {
            list.add(smithing.template());
            list.add(smithing.base());
            list.add(smithing.addition());
        }
        list.removeIf(slot -> slot instanceof SlotDisplay.Empty);
        return list;
    }

    private static List<Requirement> requirements(RecipeDisplay display, ContextMap context) {
        List<Requirement> requirements = new ArrayList<>();
        for (SlotDisplay slot : ingredientDisplays(display)) {
            List<ItemStack> resolved = slot.resolveForStacks(context);
            List<IngredientOption> options = new ArrayList<>();
            for (ItemStack stack : resolved) {
                if (stack.isEmpty()) {
                    continue;
                }
                String id = InventoryAdapter.itemId(stack);
                boolean exists = options.stream().anyMatch(option -> option.item().equals(id));
                if (!exists) {
                    options.add(new IngredientOption(id, stack.getHoverName().getString()));
                }
                if (options.size() >= 8) {
                    break;
                }
            }
            if (options.isEmpty()) {
                continue;
            }
            requirements.add(new Requirement(1, options, resolved.size() > 8));
        }
        return requirements;
    }

    private static JsonObject ingredientJson(Requirement requirement) {
        JsonObject ingredient = new JsonObject();
        ingredient.addProperty("count", requirement.count());
        JsonArray options = new JsonArray();
        for (IngredientOption option : requirement.options()) {
            JsonObject element = new JsonObject();
            element.addProperty("item", option.item());
            element.addProperty("tag", (String) null);
            options.add(element);
        }
        ingredient.add("options", options);
        if (requirement.truncated()) {
            ingredient.addProperty("truncatedOptions", true);
        }
        return ingredient;
    }

    private static ItemStack firstOutput(RecipeDisplayEntry entry, Minecraft mc) {
        List<ItemStack> outputs = entry.resultItems(context(mc));
        return outputs.isEmpty() ? ItemStack.EMPTY : outputs.getFirst();
    }

    private static ContextMap context(Minecraft mc) {
        var level = mc.level;
        if (level == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        return SlotDisplayContext.fromLevel(level);
    }

    // ---------------------------------------------------------------- helpers

    public static Set<Integer> unlockedIds(Minecraft mc) {
        Set<Integer> ids = new java.util.HashSet<>();
        if (mc.player == null) {
            return ids;
        }
        for (RecipeCollection collection : mc.player.getRecipeBook().getCollections()) {
            for (RecipeDisplayEntry entry : collection.getRecipes()) {
                ids.add(entry.id().index());
            }
        }
        return ids;
    }

    public static StackedItemContents playerContents(Minecraft mc) {
        StackedItemContents contents = new StackedItemContents();
        if (mc.player == null) {
            return contents;
        }
        for (Slot slot : mc.player.inventoryMenu.slots) {
            ItemStack stack = slot.getItem();
            if (!stack.isEmpty()) {
                contents.accountStack(stack.copy());
            }
        }
        return contents;
    }

    public static Map<String, Integer> inventoryCounts(Minecraft mc) {
        Map<String, Integer> counts = new LinkedHashMap<>();
        if (mc.player == null) {
            return counts;
        }
        for (Slot slot : mc.player.inventoryMenu.slots) {
            ItemStack stack = slot.getItem();
            if (stack.isEmpty()) {
                continue;
            }
            counts.merge(InventoryAdapter.itemId(stack), stack.getCount(), Integer::sum);
        }
        return counts;
    }

    private static String normalizeQuery(String query) {
        return query == null || query.isBlank() ? null : query.toLowerCase(Locale.ROOT);
    }

    private static boolean matchesQuery(JsonObject json, String query) {
        JsonObject output = json.getAsJsonObject("output");
        String id = output.get("item").getAsString().toLowerCase(Locale.ROOT);
        String name = output.get("name").getAsString().toLowerCase(Locale.ROOT);
        if (id.contains(query) || name.contains(query)) {
            return true;
        }
        if (json.has("id") && !json.get("id").isJsonNull()) {
            return json.get("id").getAsString().toLowerCase(Locale.ROOT).contains(query);
        }
        return false;
    }
}
