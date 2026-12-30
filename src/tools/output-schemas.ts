/**
 * Output schemas for the planning tools (score_recipes, generate_shopping_list,
 * plan_and_shop) and the deal tools (search_deals, get_store_offers,
 * deals_this_week). Each tool declares one of these as its `outputSchema` and
 * returns a matching `structuredContent` next to the unchanged text content,
 * so clients that read structured output get typed data and the rest keep
 * reading the text. The SDK validates structuredContent against the schema
 * on every successful call; error results carry no structured content.
 */

import { z } from "zod";
import type { Offer } from "../api.js";
import type { PlanExclusions } from "../exclusions.js";
import { calculateBasketCost, type ScoredRecipe } from "../scoring.js";

const offer = z.object({
  id: z.string(),
  heading: z.string(),
  description: z.string().nullable(),
  price: z.number().nullable(),
  prePrice: z.number().nullable().describe("Price before the discount, when the store gives one"),
  currency: z.string(),
  quantity: z.number().nullable(),
  unit: z.string().nullable(),
  pricePerUnit: z.string().nullable(),
  store: z.string(),
  storeId: z.string(),
  validFrom: z.string().nullable(),
  validUntil: z.string().nullable(),
  imageUrl: z.string().nullable(),
});

export type OfferOutput = z.infer<typeof offer>;

/** An offer with every optional upstream field normalised to null */
export function toOfferOutput(o: Offer): OfferOutput {
  return {
    ...o,
    description: o.description ?? null,
    validFrom: o.validFrom ?? null,
    validUntil: o.validUntil ?? null,
    imageUrl: o.imageUrl ?? null,
  };
}

/** outputSchema for search_deals */
export const searchDealsOutput = {
  query: z.string(),
  offers: z.array(offer),
};

/** outputSchema for get_store_offers */
export const storeOffersOutput = {
  store: z.string().describe("Store name from the offers, or the name asked for"),
  offers: z.array(offer),
};

/** outputSchema for deals_this_week */
export const dealsThisWeekOutput = {
  stores: z.array(
    z.object({
      name: z.string(),
      dealerId: z.string(),
      failed: z.boolean().describe("True when this store's offers could not be fetched"),
      offers: z.array(offer),
    }),
  ),
};

const confidence = z.enum(["high", "low", "none"]);

const dealCandidate = z.object({
  heading: z.string(),
  price: z.number(),
  store: z.string(),
  score: z.number(),
});

const scoredIngredient = z.object({
  name: z.string(),
  quantity: z.string(),
  category: z.string(),
  bestDeal: z.object({ heading: z.string(), price: z.number(), store: z.string() }).nullable(),
  estimatedCost: z.number(),
  confidence,
  candidates: z.array(dealCandidate).optional(),
});

const scoredRecipe = z.object({
  name: z.string(),
  servings: z.number(),
  complexity: z.string(),
  proteinType: z.string(),
  cuisineType: z.string(),
  estimatedCost: z.number(),
  dealCoverage: z.number().describe("Percent of non-pantry ingredients with a deal"),
  ingredients: z.array(scoredIngredient),
  pantryIngredients: z
    .array(z.string())
    .describe("Ingredients you already have: not priced, but checked against exclusions"),
});

const plannedDay = z.object({
  day: z.number().describe("1-indexed day of the plan"),
  name: z.string(),
  estimatedCost: z.number(),
  proteinType: z.string(),
  cuisineType: z.string(),
  complexity: z.string(),
});

const mealPlan = z.object({
  totalCost: z.number().describe("Basket cost with shared ingredients counted once"),
  sharedSavings: z.number(),
  uniqueIngredients: z.number(),
  days: z.array(plannedDay),
});

const shoppingDeal = z.object({
  heading: z.string(),
  price: z.number().nullable(),
  currency: z.string(),
  store: z.string(),
  validUntil: z.string().nullable(),
});

const shoppingItem = z.object({
  name: z.string(),
  category: z.string(),
  quantity: z.string().describe("Quantity to buy, aggregated across recipes"),
  fromRecipes: z.array(z.string()),
  confidence,
  cost: z.number().describe("Register cost of this line; 0 when no deal was found"),
  deal: shoppingDeal.nullable().describe("Matched deal, or null for regular-price items"),
  expiringSoon: z.boolean(),
});

const shoppingList = z.object({
  recipes: z.array(z.string()),
  householdSize: z.number(),
  currency: z.string(),
  estimatedTotal: z.number().describe("Register total of the deal-matched lines"),
  items: z.array(shoppingItem),
  skippedPantry: z.array(z.string()),
});

export type MealPlanOutput = z.infer<typeof mealPlan>;
export type ShoppingItemOutput = z.infer<typeof shoppingItem>;
export type ShoppingListOutput = z.infer<typeof shoppingList>;

/** What the planning tools report about dietary exclusions */
const exclusionOutput = {
  exclusions: z
    .array(z.string())
    .describe("What the plan leaves out, from the call and the household's saved restrictions"),
  uncheckedRestrictions: z
    .array(z.string())
    .describe("Saved dietary restrictions the plan does NOT take into account; warn the user"),
};

/** outputSchema for score_recipes */
export const scoreRecipesOutput = {
  currency: z.string(),
  recipes: z.array(scoredRecipe).describe("Recipes sorted by deal coverage, then cost"),
  plan: mealPlan.nullable().describe("Optimized plan when optimize=true and one was found"),
  ...exclusionOutput,
};

/** outputSchema for generate_shopping_list */
export const generateShoppingListOutput = {
  status: z.enum(["ok", "no_matching_recipes"]),
  availableRecipes: z.array(z.string()).describe("Saved recipe names when none matched"),
  shoppingList: shoppingList.nullable(),
};

/** outputSchema for plan_and_shop */
export const planAndShopOutput = {
  days: z.number(),
  householdSize: z.number(),
  currency: z.string(),
  usingDefaultStores: z.boolean(),
  plan: mealPlan,
  shoppingList,
  ...exclusionOutput,
};

/** The exclusions behind a plan in their reportable shape */
export function toExclusionOutput({ excludeProteins, unchecked }: PlanExclusions) {
  return { exclusions: excludeProteins, uncheckedRestrictions: unchecked };
}

/** The structured plan for a chosen set of recipes, one per day in order */
export function toMealPlanOutput(recipes: ScoredRecipe[]): MealPlanOutput {
  const basket = calculateBasketCost(recipes);
  return {
    totalCost: basket.totalCost,
    sharedSavings: basket.sharedSavings,
    uniqueIngredients: basket.uniqueIngredients,
    days: recipes.map((r, i) => ({
      day: i + 1,
      name: r.name,
      estimatedCost: r.estimatedCost,
      proteinType: r.proteinType,
      cuisineType: r.cuisineType,
      complexity: r.complexity,
    })),
  };
}
