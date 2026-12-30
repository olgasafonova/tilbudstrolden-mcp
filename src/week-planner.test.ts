import { describe, expect, it } from "vitest";
import type { ScoredRecipe } from "./scoring.js";
import { findOptimalWeek } from "./week-planner.js";

// --- Test helpers ---

function makeRecipe(overrides: Partial<ScoredRecipe> = {}): ScoredRecipe {
  return {
    name: "Bolognese",
    servings: 4,
    complexity: "medium",
    proteinType: "beef",
    cuisineType: "italian",
    estimatedCost: 100,
    dealCoverage: 80,
    ingredients: [],
    pantryIngredients: [],
    ...overrides,
  };
}

// --- findOptimalWeek ---

type RecipeRow = [
  name: string,
  proteinType: string,
  cuisineType: string,
  estimatedCost: number,
  complexity?: ScoredRecipe["complexity"],
];

/** Recipes from compact rows; complexity defaults to "medium" as in makeRecipe. */
function recipesFrom(rows: RecipeRow[]): ScoredRecipe[] {
  return rows.map(([name, proteinType, cuisineType, estimatedCost, complexity = "medium"]) =>
    makeRecipe({ name, proteinType, cuisineType, estimatedCost, complexity }),
  );
}

describe("findOptimalWeek", () => {
  const constraints = { maxPerProtein: 2, maxPerCuisine: 2, maxSlowDays: 2 };

  it("returns null for empty recipe list", () => {
    expect(findOptimalWeek([], 3, constraints)).toBeNull();
  });

  it("returns null when not enough recipes for requested days", () => {
    const recipes = [makeRecipe()];
    expect(findOptimalWeek(recipes, 3, constraints)).toBeNull();
  });

  it("picks cheapest recipes that fit constraints", () => {
    const recipes = [
      makeRecipe({
        name: "A",
        proteinType: "chicken",
        cuisineType: "asian",
        complexity: "quick",
        estimatedCost: 50,
        ingredients: [],
      }),
      makeRecipe({
        name: "B",
        proteinType: "beef",
        cuisineType: "italian",
        complexity: "medium",
        estimatedCost: 60,
        ingredients: [],
      }),
      makeRecipe({
        name: "C",
        proteinType: "fish",
        cuisineType: "danish",
        complexity: "slow",
        estimatedCost: 70,
        ingredients: [],
      }),
      makeRecipe({
        name: "D",
        proteinType: "pork",
        cuisineType: "mexican",
        complexity: "quick",
        estimatedCost: 80,
        ingredients: [],
      }),
    ];
    const result = findOptimalWeek(recipes, 3, constraints);
    expect(result).not.toBeNull();
    expect(result?.recipes).toHaveLength(3);
    // Should pick the 3 cheapest (A, B, C) since all constraints are satisfied
    expect(result?.recipes.map((r) => r.name)).toEqual(["A", "B", "C"]);
  });

  const varietyCases: {
    label: string;
    field: "proteinType" | "cuisineType";
    repeated: string;
    limit: { maxPerProtein: number } | { maxPerCuisine: number };
    rows: RecipeRow[];
  }[] = [
    {
      label: "protein",
      field: "proteinType",
      repeated: "chicken",
      limit: { maxPerProtein: 2 },
      rows: [
        ["A", "chicken", "a", 10],
        ["B", "chicken", "b", 20],
        ["C", "chicken", "c", 30],
        ["D", "beef", "d", 40],
      ],
    },
    {
      label: "cuisine",
      field: "cuisineType",
      repeated: "italian",
      limit: { maxPerCuisine: 2 },
      rows: [
        ["A", "a", "italian", 10],
        ["B", "b", "italian", 20],
        ["C", "c", "italian", 30],
        ["D", "d", "asian", 40],
      ],
    },
  ];

  it.each(varietyCases)("respects $label variety constraint", (c) => {
    const result = findOptimalWeek(recipesFrom(c.rows), 3, { ...constraints, ...c.limit });
    expect(result).not.toBeNull();
    const repeats = result?.recipes.filter((r) => r[c.field] === c.repeated).length ?? 0;
    expect(repeats).toBeLessThanOrEqual(2);
  });

  it("respects slow day constraint", () => {
    const recipes = recipesFrom([
      ["A", "a", "a", 10, "slow"],
      ["B", "b", "b", 20, "slow"],
      ["C", "c", "c", 30, "quick"],
      ["D", "d", "d", 40, "quick"],
      ["E", "e", "e", 50, "medium"],
    ]);
    const result = findOptimalWeek(recipes, 3, { ...constraints, maxSlowDays: 1 });
    expect(result).not.toBeNull();
    const slowCount = result?.recipes.filter((r) => r.complexity === "slow").length ?? 0;
    expect(slowCount).toBeLessThanOrEqual(1);
  });

  it("returns null when constraints are impossible to satisfy", () => {
    const recipes = [
      makeRecipe({
        name: "A",
        proteinType: "chicken",
        cuisineType: "italian",
        estimatedCost: 10,
      }),
      makeRecipe({
        name: "B",
        proteinType: "chicken",
        cuisineType: "italian",
        estimatedCost: 20,
      }),
      makeRecipe({
        name: "C",
        proteinType: "chicken",
        cuisineType: "italian",
        estimatedCost: 30,
      }),
    ];
    // Need 3 days but maxPerProtein=1 and all are chicken
    const result = findOptimalWeek(recipes, 3, {
      maxPerProtein: 1,
      maxPerCuisine: 1,
      maxSlowDays: 1,
    });
    expect(result).toBeNull();
  });

  it("excludes proteins globally", () => {
    const recipes = recipesFrom([
      ["A", "pork", "a", 10],
      ["B", "chicken", "b", 20],
      ["C", "beef", "c", 30],
      ["D", "fish", "d", 40],
    ]);
    const result = findOptimalWeek(recipes, 3, { ...constraints, excludeProteins: ["pork"] });
    expect(result).not.toBeNull();
    expect(result?.recipes.every((r) => r.proteinType !== "pork")).toBe(true);
  });

  it("allows excluded protein on specific days", () => {
    const recipes = recipesFrom([
      ["A", "chicken", "a", 50],
      ["B", "pork", "b", 10],
      ["C", "beef", "c", 30],
      ["D", "fish", "d", 40],
    ]);
    const result = findOptimalWeek(recipes, 3, {
      ...constraints,
      excludeProteins: ["pork"],
      allowProteinOnDays: { pork: [1] },
    });
    expect(result).not.toBeNull();
    // Pork should be on day 1 (cheapest and allowed there)
    expect(result?.recipes[0].proteinType).toBe("pork");
  });

  it("restricts slow recipes to specific days", () => {
    const recipes = [
      makeRecipe({
        name: "A",
        proteinType: "a",
        cuisineType: "a",
        complexity: "slow",
        estimatedCost: 10,
      }),
      makeRecipe({
        name: "B",
        proteinType: "b",
        cuisineType: "b",
        complexity: "quick",
        estimatedCost: 20,
      }),
      makeRecipe({
        name: "C",
        proteinType: "c",
        cuisineType: "c",
        complexity: "quick",
        estimatedCost: 30,
      }),
    ];
    // Slow only allowed on day 3
    const result = findOptimalWeek(recipes, 3, {
      ...constraints,
      slowOnlyOnDays: [3],
    });
    expect(result).not.toBeNull();
    // Slow recipe "A" should be on day 3 (position index 2)
    const slowIdx = result?.recipes.findIndex((r) => r.complexity === "slow") ?? -1;
    expect(slowIdx).toBe(2);
  });

  it("combines exclude + slow constraints", () => {
    const recipes = recipesFrom([
      ["A", "pork", "a", 10, "slow"],
      ["B", "chicken", "b", 20, "quick"],
      ["C", "beef", "c", 30, "quick"],
      ["D", "fish", "d", 40, "slow"],
      ["E", "egg", "e", 50, "quick"],
    ]);
    // No pork, slow only on day 3
    const result = findOptimalWeek(recipes, 3, {
      ...constraints,
      excludeProteins: ["pork"],
      slowOnlyOnDays: [3],
    });
    expect(result).not.toBeNull();
    expect(result?.recipes.every((r) => r.proteinType !== "pork")).toBe(true);
    for (let i = 0; i < (result?.recipes.length ?? 0); i++) {
      if (result?.recipes[i].complexity === "slow") {
        expect(i + 1).toBe(3); // slow only on day 3
      }
    }
  });
});
