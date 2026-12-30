/**
 * Dietary exclusions in the planner, run on the built-in recipes: which words
 * are understood, which are refused, and what a day exception lets through.
 */

import { describe, expect, it } from "vitest";
import { defaultRecipes } from "./default-recipes.js";
import { getLocale, SUPPORTED_COUNTRIES } from "./locales.js";
import { findExcludedTag, INGREDIENT_TAGS, type ScoredRecipe } from "./scoring.js";
import type { Recipe } from "./store.js";
import { findOptimalWeek, type VarietyConstraints } from "./week-planner.js";

const TEN_WORDS = "pork, beef, lamb, fish, shellfish, dairy, gluten, beans, nuts, egg";

function toScored(recipe: Recipe): ScoredRecipe {
  return {
    ...recipe,
    estimatedCost: 50,
    dealCoverage: 0,
    pantryIngredients: [],
    ingredients: recipe.ingredients.map(({ name, quantity, category }) => ({
      name,
      quantity,
      category,
      bestDeal: null,
      estimatedCost: 0,
      confidence: "none" as const,
    })),
  };
}

const builtIn = defaultRecipes.map(toScored);

function builtInRecipe(name: string): ScoredRecipe {
  const recipe = builtIn.find((r) => r.name === name);
  if (!recipe) throw new Error(`No built-in recipe called ${name}`);
  return recipe;
}

type Exclusions = Pick<VarietyConstraints, "excludeProteins" | "allowProteinOnDays">;

/** Names of the recipes that may be cooked on day 1 of a plan. */
function allowedOnDayOne(exclusions: Exclusions, recipes = builtIn): string[] {
  const limits = { maxPerProtein: 9, maxPerCuisine: 9, maxSlowDays: 9 };
  return recipes
    .filter((r) => findOptimalWeek([r], 1, { ...limits, ...exclusions }) !== null)
    .map((r) => r.name);
}

const left = (...excludeProteins: string[]) => allowedOnDayOne({ excludeProteins });

describe("words the planner understands", () => {
  it.each([
    ["milk", "dairy"],
    ["lactose", "dairy"],
    ["peanuts", "nuts"],
    ["nut", "nuts"],
    ["shrimp", "shellfish"],
    ["Dairy", "dairy"],
    ["  PORK ", "pork"],
    [" Milk", "dairy"],
    ["Chicken", "chicken"],
  ])("treats %j as %s", (word, tag) => {
    expect(left(word)).toEqual(left(tag));
    expect(left(word).length).toBeLessThan(builtIn.length);
  });

  it("leaves out both fish and shellfish for seafood", () => {
    const withoutEither = left("fish").filter((name) => left("shellfish").includes(name));
    expect(left("seafood")).toEqual(withoutEither);
    expect(left("seafood")).not.toContain("Laks i fad");
    expect(left("seafood")).not.toContain("Nasi Goreng");
  });

  it("still takes the recipe types chicken and vegetarian", () => {
    expect(left("chicken")).toHaveLength(23);
    expect(left("vegetarian")).toHaveLength(29);
  });

  it("takes a type from the user's own recipes, however it is written", () => {
    const own = [
      { ...builtInRecipe("Tomatsuppe"), name: "Mine", proteinType: "Tofu" },
      builtInRecipe("Laks i fad"),
    ];
    expect(allowedOnDayOne({ excludeProteins: ["tofu"] }, [own[0]])).toEqual([]);
    expect(allowedOnDayOne({ excludeProteins: [" TOFU "] }, [own[0]])).toEqual([]);
  });

  it("matches an own recipe type that is itself an everyday word", () => {
    const own = [{ ...builtInRecipe("Koteletter i fad"), ingredients: [], proteinType: "Seafood" }];
    expect(allowedOnDayOne({ excludeProteins: ["shellfish"] }, own)).toEqual([]);
  });

  it("finds the tag behind an everyday word in the ingredients", () => {
    const { ingredients } = builtInRecipe("Nasi Goreng");
    expect(findExcludedTag(ingredients, ["Shrimp"])).toBe("shellfish");
    expect(findExcludedTag(ingredients, ["seafood"])).toBe("shellfish");
    expect(findExcludedTag(ingredients, ["lactose"])).toBeNull();
  });

  it.each(SUPPORTED_COUNTRIES)("has ingredient names for every word in %s", (country) => {
    expect(Object.keys(getLocale(country).ingredientTags)).toEqual(Object.keys(INGREDIENT_TAGS));
  });
});

describe("words the planner does not know", () => {
  it.each(["banana", "", "   ", "constructor", "vegan"])("refuses %j", (word) => {
    expect(() => left("pork", word)).toThrow(`Unknown dietary exclusion: "${word.trim()}"`);
  });

  it("names every unknown word and the valid ones", () => {
    expect(() => left("banana", "pork", "sesame")).toThrow('"banana", "sesame"');
    expect(() => left("banana")).toThrow(TEN_WORDS);
    expect(() => left("banana")).toThrow(/seafood.*chicken, vegetarian/);
  });
});

describe("allowProteinOnDays", () => {
  const allowed = (excludeProteins: string[], allowProteinOnDays: Record<string, number[]>) =>
    allowedOnDayOne({ excludeProteins, allowProteinOnDays });

  it.each(["dairy", "Dairy", " milk ", "lactose"])("reads the key %j as dairy", (key) => {
    expect(allowed(["dairy"], { [key]: [1] })).toEqual(left());
    expect(allowed(["milk"], { [key]: [1] })).toEqual(left());
    expect(allowed(["dairy"], { [key]: [2] })).toEqual(left("dairy"));
  });

  it("keeps the days of two keys that mean the same", () => {
    expect(allowed(["dairy"], { milk: [1], lactose: [2] })).toEqual(left());
  });

  it("refuses an unknown key", () => {
    expect(() => allowed(["pork"], { banana: [1] })).toThrow('Unknown dietary exclusion: "banana"');
  });

  it("lifts only the named exclusion, not another one in the same recipe", () => {
    // Frikadeller is a pork recipe with milk and butter in it.
    expect(allowed(["pork", "dairy"], { pork: [1] })).not.toContain("Frikadeller");
    expect(allowed(["dairy", "pork"], { pork: [1] })).not.toContain("Frikadeller");
    expect(allowed(["pork", "dairy"], { pork: [1], dairy: [1] })).toContain("Frikadeller");
  });

  it("does not open shellfish when seafood is excluded and only fish is allowed", () => {
    expect(allowed(["seafood"], { fish: [1] })).toContain("Laks i fad");
    expect(allowed(["seafood"], { fish: [1] })).not.toContain("Nasi Goreng");
  });
});
