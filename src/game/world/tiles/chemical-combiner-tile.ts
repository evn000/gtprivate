import { Collection } from "../../../utils/collection";
import { consumeDroppedAmount } from "../../cooking/cooking-manager";
import { EXPLICIT_COMBINE_RECIPES, EZ_COOK_OVEN } from "../../cooking/cooking-constants";
import { getItem } from "../../item/item-utils";
import { itemsWiki } from "../../item/item-wiki";
import type { Player } from "../../player";
import { addRoleXp } from "../../quests/role-quests";
import { LockPermission } from "../constants";
import { Tile } from "../tile";
import type { DroppedItem } from "../types";

export interface MatchedCombineRecipe {
  resultId: number;
  resultAmount: number;
  ingredients: ReadonlyArray<{ id: number; amount: number }>;
}

const wikiRecipesByIngredients = new Collection<string, MatchedCombineRecipe>();
let indexedWikiItemCount = -1;

function ingredientKey(ids: Iterable<number>): string {
  return [...ids].sort((a, b) => a - b).join(":");
}

function indexWikiRecipes(): void {
  if (indexedWikiItemCount === itemsWiki.size) return;
  wikiRecipesByIngredients.clear();

  for (const info of itemsWiki.values()) {
    const combine = info.recipe?.combine;
    if (!combine?.items.length || combine.items.some((ingredient) => ingredient.id === info.id)) continue;
    const uniqueIds = new Set(combine.items.map((ingredient) => ingredient.id));
    if (uniqueIds.size < 2 || uniqueIds.size > 3) continue;
    const key = ingredientKey(uniqueIds);
    if (!wikiRecipesByIngredients.has(key)) {
      wikiRecipesByIngredients.set(key, {
        resultId: info.id,
        resultAmount: combine.resultAmount || 1,
        ingredients: combine.items,
      });
    }
  }

  indexedWikiItemCount = itemsWiki.size;
}

/** Looks up explicit machine recipes first, then indexed wiki-combiner recipes. */
export function findCombineRecipeByIds(ingredientIds: readonly number[]): MatchedCombineRecipe | undefined {
  if (ingredientIds.length < 2 || ingredientIds.length > 3) return undefined;
  const key = ingredientKey(ingredientIds);

  for (const explicit of EXPLICIT_COMBINE_RECIPES) {
    if (ingredientKey(explicit.items.map((item) => item.id)) === key) {
      return {
        resultId: explicit.resultId,
        resultAmount: explicit.resultAmount,
        ingredients: explicit.items,
      };
    }
  }

  indexWikiRecipes();
  return wikiRecipesByIngredients.get(key);
}

/**
 * Tile handler for `ActionTypes.LAB` (39):
 * E-Z Cook Oven (952), Laboratory (932), Microwave (1472), Barbecue Grill (1664),
 * Witch's Cauldron (1772), Sacred Well (2262), Elven Loom (2878), etc.
 *
 * Dropping 3 ingredients on the tile and punching it combines them into the
 * resulting item. When no dropped items are on the tile, punching damages and
 * breaks the block normally.
 */
export class ChemicalCombinerTile extends Tile {
  public override async onPunch(player: Player): Promise<boolean> {
    if (this.data.fg === 0) return super.onPunch(player);

    const dropsOnTile: DroppedItem[] = [];
    for (const drop of this.world.data.dropped.items) {
      if (drop.block.x === this.data.x && drop.block.y === this.data.y && drop.amount > 0) dropsOnTile.push(drop);
    }

    // When no items are sitting on the tile, allow normal block damage/breaking
    if (dropsOnTile.length === 0) {
      return super.onPunch(player);
    }

    if (!(await this.world.hasTilePermission(player, this.data, LockPermission.BUILD))) {
      await this.onPunchFail(player);
      return false;
    }

    // Group dropped stacks on this tile by item ID
    const grouped = new Collection<number, { total: number; stacks: DroppedItem[] }>();
    for (const drop of dropsOnTile) {
      const existing = grouped.get(drop.id);
      if (existing) {
        existing.total += drop.amount;
        existing.stacks.push(drop);
      } else {
        grouped.set(drop.id, { total: drop.amount, stacks: [drop] });
      }
    }

    if (grouped.size < 2) {
      player.sendTextBubble("I need at least 2 ingredients!", true);
      return true;
    }

    if (grouped.size > 3) {
      player.sendTextBubble("It won't mix more than 3 items at once!", true);
      return true;
    }

    const ingredientIds = [...grouped.keys()];
    const recipe = findCombineRecipeByIds(ingredientIds);
    if (!recipe) {
      player.sendTextBubble("That doesn't seem to make anything!", true);
      return true;
    }

    // Verify each ingredient has enough dropped items
    for (const req of recipe.ingredients) {
      const entry = grouped.get(req.id);
      if (!entry || entry.total < req.amount) {
        const reqSummary = recipe.ingredients
          .map((i) => `${i.amount} ${getItem(i.id)?.name ?? `Item #${i.id}`}`)
          .join(", ");
        player.sendTextBubble(`You need \`w${reqSummary}\`\` to make that!`, true);
        return true;
      }
    }

    // Consume required amounts from the dropped stacks on the tile
    for (const req of recipe.ingredients) {
      const entry = grouped.get(req.id)!;
      let toConsume = req.amount;
      for (const stack of entry.stacks) {
        if (toConsume <= 0) break;
        const take = Math.min(stack.amount, toConsume);
        consumeDroppedAmount(this.world, stack, take);
        toConsume -= take;
      }
    }

    // Spawn the combined output on the tile
    this.world.drop(
      player,
      this.data.x * 32 + 8,
      this.data.y * 32 + 8,
      recipe.resultId,
      recipe.resultAmount,
      { tree: true },
    );

    const resultName = getItem(recipe.resultId)?.name ?? `Item #${recipe.resultId}`;
    const isEzOven = this.data.fg === EZ_COOK_OVEN;

    this.world.sendParticleEffect(44, this.data.x * 32 + 16, this.data.y * 32 + 16);
    this.world.playPositioned("audio/terraform.wav", player.netID);
    player.sendTextBubble(
      isEzOven
        ? `Order up! You baked \`2${recipe.resultAmount} ${resultName}\`\`!`
        : `\`2SCIENCE!\`\` You combined them into \`2${recipe.resultAmount} ${resultName}\`\`!`,
      true,
    );

    player.addXp(15);
    if (isEzOven) {
      addRoleXp(player, "cook", 5);
    }

    return true;
  }
}
