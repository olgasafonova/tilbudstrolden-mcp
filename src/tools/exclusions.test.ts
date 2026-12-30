/**
 * Dietary exclusions through plan_and_shop and score_recipes. Both tools follow
 * the same rules, so every case here runs on both of them. The api and store
 * layers are mocked; scoring, exclusions and the week planner run for real.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  callTool,
  createServerStub,
  type ServerStub,
  structuredOf,
  textOf,
} from "../../test/mcp-harness.js";
import { defaultRecipes } from "../default-recipes.js";
import type { Household, Person, Recipe } from "../store.js";
import { findOptimalWeek } from "../week-planner.js";

vi.mock("../api.js", () => ({
  searchDealsBatch: vi.fn(),
}));

vi.mock("../store.js", () => ({
  getRecipes: vi.fn(),
  getHousehold: vi.fn(),
  getPantry: vi.fn(),
  updateHousehold: vi.fn(),
  peekRecipes: vi.fn(),
}));

const api = await import("../api.js");
const store = await import("../store.js");
const { registerHouseholdTools } = await import("./household.js");
const { registerScoringTools, scoreAllRecipes } = await import("./scoring.js");
const { registerShoppingTools } = await import("./shopping.js");

const TEN_WORDS = "pork, beef, lamb, fish, shellfish, dairy, gluten, beans, nuts, egg";

function recipe(name: string, proteinType: string, ingredient: string): Recipe {
  return {
    name,
    servings: 2,
    complexity: "quick",
    cuisineType: name,
    proteinType,
    ingredients: [{ name: ingredient, quantity: "1 stk", searchTerms: ["x"], category: "other" }],
  };
}

const library = [
  recipe("Porridge", "vegetarian", "Mælk"),
  recipe("Bacon soup", "vegetarian", "Bacon"),
  recipe("Roast hen", "chicken", "Kylling"),
  recipe("Tofu bowl", "Tofu", "Tofu"),
  recipe("Plain rice", "vegetarian", "Ris"),
];

function person(name: string, ...dietaryRestrictions: string[]): Person {
  return { name, dietaryRestrictions, defaultSchedule: {} };
}

function saveHousehold(...people: Person[]): void {
  const household: Household = { people, stores: [], defaultServings: 2, country: "DK" };
  vi.mocked(store.getHousehold).mockResolvedValue(household);
}

let stub: ServerStub;

beforeEach(() => {
  vi.clearAllMocks();
  saveHousehold();
  vi.mocked(store.getPantry).mockResolvedValue([]);
  vi.mocked(store.getRecipes).mockResolvedValue(library);
  vi.mocked(store.peekRecipes).mockResolvedValue(library);
  vi.mocked(api.searchDealsBatch).mockResolvedValue(new Map());
  stub = createServerStub();
  registerHouseholdTools(stub.server);
  registerScoringTools(stub.server);
  registerShoppingTools(stub.server);
});

describe.each(["plan_and_shop", "score_recipes"])("%s", (tool) => {
  const plan = (args: Record<string, unknown>) =>
    callTool(stub, tool, { days: 3, optimize: true, maxPerProtein: 9, ...args });

  async function plannedNames(args: Record<string, unknown>): Promise<string[]> {
    const data = structuredOf(await plan(args)) as { plan: { days: Array<{ name: string }> } };
    return data.plan.days.map((d) => d.name).sort();
  }

  it("refuses an unknown exclusion before asking for any offers", async () => {
    const result = await plan({ excludeProteins: ["pork", "banana"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Unknown dietary exclusion: "banana"');
    expect(textOf(result)).toContain(TEN_WORDS);
    expect(textOf(result)).toContain("chicken, vegetarian, tofu");
    expect(api.searchDealsBatch).not.toHaveBeenCalled();
  });

  it("understands everyday words, capitals and the user's own recipe types", async () => {
    expect(await plannedNames({ excludeProteins: [" Milk ", "tofu"] })).toEqual([
      "Bacon soup",
      "Plain rice",
      "Roast hen",
    ]);
  });

  it("lists every valid word in the argument description", () => {
    const description = stub.tools.get(tool)?.schema.excludeProteins.description ?? "";
    expect(description).toContain(TEN_WORDS);
    expect(description).toContain("seafood (fish and shellfish)");
  });

  it("applies restrictions saved for anyone in the household", async () => {
    saveHousehold(person("Anna", "No pork"), person("Bo", "lactose-free"));
    expect(await plannedNames({})).toEqual(["Plain rice", "Roast hen", "Tofu bowl"]);
    const result = await plan({});
    expect(textOf(result)).toContain("Left out: pork, dairy");
    expect(structuredOf(result)).toMatchObject({
      exclusions: ["pork", "dairy"],
      uncheckedRestrictions: [],
    });
  });

  it("checks ingredients that are in the pantry too", async () => {
    vi.mocked(store.getPantry).mockResolvedValue(["mælk", "Bacon"]);
    expect(await plannedNames({ excludeProteins: ["dairy", "pork"] })).toEqual([
      "Plain rice",
      "Roast hen",
      "Tofu bowl",
    ]);
  });

  it("warns about a saved restriction it cannot check, and still applies the rest", async () => {
    saveHousehold(person("Anna", "no pork", "vegetarian", "no sesame"));
    const result = await plan({});
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toContain("WARNING");
    expect(textOf(result)).toContain('Anna: "vegetarian", Anna: "no sesame"');
    expect(textOf(result)).toContain("update_household");
    expect(structuredOf(result)).toMatchObject({
      exclusions: ["pork"],
      uncheckedRestrictions: ['Anna: "vegetarian"', 'Anna: "no sesame"'],
    });
  });

  it("gives no warning when nothing is restricted", async () => {
    saveHousehold(person("Anna"), person("Bo", "none", " "));
    const result = await plan({});
    expect(textOf(result)).not.toContain("WARNING");
    expect(textOf(result)).not.toContain("Left out");
    expect(structuredOf(result)).toMatchObject({ exclusions: [], uncheckedRestrictions: [] });
  });

  it("says what was left out when no plan is possible", async () => {
    saveHousehold(person("Anna", "no pork", "vegetarian"));
    const text = textOf(await plan({ days: 5 }));
    expect(text).toContain("Could not find a valid");
    expect(text).toContain("Left out: pork");
    expect(text).toContain('Anna: "vegetarian"');
  });
});

describe("the built-in recipes", () => {
  const limits = { maxPerProtein: 9, maxPerCuisine: 9, maxSlowDays: 9 };

  /** How many built-in recipes a dairy exclusion leaves, with this pantry. */
  async function leftWithoutDairy(pantrySet: Set<string>): Promise<number> {
    vi.mocked(store.getRecipes).mockResolvedValue(defaultRecipes);
    const { scored } = await scoreAllRecipes({
      preferredStoreNames: new Set(),
      pantrySet,
      householdSize: 2,
    });
    const constraints = { ...limits, excludeProteins: ["dairy"] };
    return scored.filter((r) => findOptimalWeek([r], 1, constraints) !== null).length;
  }

  it("leaves the same recipes with milk and butter in the pantry as without", async () => {
    expect(await leftWithoutDairy(new Set())).toBe(7);
    expect(await leftWithoutDairy(new Set(["mælk", "smør"]))).toBe(7);
  });
});

describe("the two tools together", () => {
  it("describe the exclusions with the same text", () => {
    const [plan, score] = ["plan_and_shop", "score_recipes"].map(
      (tool) => stub.tools.get(tool)?.schema.excludeProteins.description,
    );
    expect(plan).toBe(score);
  });
});

describe("update_household and the planner", () => {
  /** What each of them says it cannot check, once this person is saved. */
  async function uncheckedBy(anna: Person) {
    const people = [anna];
    saveHousehold(anna);
    vi.mocked(store.updateHousehold).mockResolvedValue(await store.getHousehold());
    const saved = textOf(await callTool(stub, "update_household", { people }));
    const planned = structuredOf(await callTool(stub, "score_recipes", {}));
    return {
      household: saved.match(/cannot check: (.*?)\. Every plan/)?.[1] ?? "",
      planner: (planned.uncheckedRestrictions as string[]).join(", "),
    };
  }

  it.each(["no tofu", "Tofu-free", "no chicken", "no pork", "none"])(
    "both say that %j is checked",
    async (restriction) => {
      expect(await uncheckedBy(person("Anna", restriction))).toEqual({
        household: "",
        planner: "",
      });
    },
  );

  it.each(["tofu", "vegetarian", "no sesame"])(
    "both say that %j is not checked",
    async (restriction) => {
      const unchecked = `Anna: "${restriction}"`;
      expect(await uncheckedBy(person("Anna", restriction))).toEqual({
        household: unchecked,
        planner: unchecked,
      });
    },
  );
});

describe("score_recipes only", () => {
  it("refuses an unknown exclusion even when no plan is asked for", async () => {
    const result = await callTool(stub, "score_recipes", { excludeProteins: ["banana"] });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Unknown dietary exclusion: "banana"');
  });

  it("refuses an unknown word in allowProteinOnDays", async () => {
    const result = await callTool(stub, "score_recipes", {
      excludeProteins: ["pork"],
      allowProteinOnDays: { banana: [1] },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain('Unknown dietary exclusion: "banana"');
  });

  it("applies a day exception to a saved restriction", async () => {
    saveHousehold(person("Anna", "no pork"));
    const planWithPorkOn = (days: number[]) =>
      callTool(stub, "score_recipes", {
        optimize: true,
        days: 5,
        maxPerProtein: 9,
        allowProteinOnDays: { Pork: days },
      });

    const tuesday = await planWithPorkOn([2]);
    const plan = structuredOf(tuesday).plan as { days: Array<{ name: string }> };
    expect(plan.days[1].name).toBe("Bacon soup");
    expect(textOf(tuesday)).toContain("Left out: pork (except on day 2)");
    expect(structuredOf(await planWithPorkOn([])).plan).toBeNull();
  });
});
