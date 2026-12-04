package crkcel.mcpForMinecraft.client.survival.equipment;

import net.minecraft.core.Holder;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.ai.attributes.Attribute;
import net.minecraft.world.entity.ai.attributes.AttributeModifier;
import net.minecraft.world.entity.ai.attributes.Attributes;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.level.block.state.BlockState;

/**
 * Pure equipment scoring: armor by protection, tools by correctness and break
 * speed, weapons by attack damage/speed. Ties fall back to durability so a
 * nearly-broken tool is never preferred over a fresh one.
 */
public final class EquipmentScoring {
    private EquipmentScoring() {
    }

    public static double durabilityRatio(ItemStack stack) {
        if (!stack.isDamageableItem()) {
            return 1.0;
        }
        int max = stack.getMaxDamage();
        return max <= 0 ? 1.0 : Math.max(0.0, (double) (max - stack.getDamageValue()) / max);
    }

    public static double armorScore(ItemStack stack, EquipmentSlot slot) {
        return armorScore(attribute(stack, slot, Attributes.ARMOR),
                attribute(stack, slot, Attributes.ARMOR_TOUGHNESS), durabilityRatio(stack));
    }

    public static double armorScore(double armor, double toughness, double durabilityRatio) {
        return armor * 100.0 + toughness * 10.0 + durabilityRatio * 5.0;
    }

    public static double toolScore(ItemStack stack, BlockState target) {
        return toolScore(stack.isCorrectToolForDrops(target),
                stack.getDestroySpeed(target), durabilityRatio(stack));
    }

    public static double toolScore(boolean correctTool, double destroySpeed, double durabilityRatio) {
        return (correctTool ? 10000.0 : 0.0) + destroySpeed * 100.0 + durabilityRatio;
    }

    public static double weaponScore(ItemStack stack) {
        return weaponScore(attribute(stack, EquipmentSlot.MAINHAND, Attributes.ATTACK_DAMAGE),
                attribute(stack, EquipmentSlot.MAINHAND, Attributes.ATTACK_SPEED), durabilityRatio(stack));
    }

    public static double weaponScore(double damage, double speed, double durabilityRatio) {
        if (damage <= 0) {
            return Double.NEGATIVE_INFINITY;
        }
        return damage * 100.0 + speed * 10.0 + durabilityRatio;
    }

    private static double attribute(ItemStack stack, EquipmentSlot slot, Holder<Attribute> attribute) {
        double[] total = {0};
        stack.forEachModifier(slot, (holder, modifier) -> {
            if (holder.equals(attribute) && modifier.operation() == AttributeModifier.Operation.ADD_VALUE) {
                total[0] += modifier.amount();
            }
        });
        return total[0];
    }
}
