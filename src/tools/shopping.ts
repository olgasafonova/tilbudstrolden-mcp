import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { exclusionNotes, planExclusions } from "../exclusions.js";
import { getLocale } from "../locales.js";
import * as store from "../store.js";
import { findOptimalWeek } from "../week-planner.js";
import {
  generateShoppingListOutput,
  type MealPlanOutput,
  planAndShopOutput,
  toExclusionOutput,
  toMealPlanOutput,
} from "./output-schemas.js";
import { scoreAllRecipes } from "./scoring.js";
import { defaultStoresNote, errorResult, excludeProteinsArg, resolveStoreScope } from "./shared.js";
import { buildShoppingListResult } from "./shopping-list.js";

interface ShoppingListArgs {
  recipes: string[];
  people?: number;
  excludePantry: boolean;
}

async function handleGenerateShoppingList({ recipes, people, excludePantry }: ShoppingListArgs) {
  try {
    const allRecipes = await store.getRecipes();

    const selectedRecipes = allRecipes.filter((r) =>
      recipes.some((n) => r.name.toLowerCase() === n.toLowerCase()),
    );

    if (selectedRecipes.length === 0) {
      const available = allRecipes.map((r) => r.name);
      return {
        content: [
          {
            type: "text" as const,
            text: `No matching recipes found. Available: ${available.join(", ") || "none (add recipes first)"}`,
          },
        ],
        structuredContent: {
          status: "no_matching_recipes" as const,
          availableRecipes: available,
          shoppingList: null,
        },
      };
    }

    const household = await store.getHousehold();
    const householdSize = people ?? (household.people.length || household.defaultServings);

    const { text, data } = await buildShoppingListResult(
      selectedRecipes,
      householdSize,
      undefined,
      excludePantry,
    );
    return {
      content: [{ type: "text" as const, text }],
      structuredContent: { status: "ok" as const, availableRecipes: [], shoppingList: data },
    };
  } catch (err) {
    return errorResult(
      `Failed to generate shopping list: ${err instanceof Error ? err.message : err}`,
    );
  }
}

interface PlanArgs {
  days: number;
  people?: number;
  maxPerProtein: number;
  maxPerCuisine: number;
  maxSlowDays: number;
  excludeProteins?: string[];
  slowOnlyOnDays?: number[];
  preferCuisines?: Record<string, number>;
}

/** Render the day-by-day plan header, basket estimate, and one line per day */
function formatMealPlan(
  plan: MealPlanOutput,
  days: number,
  householdSize: number,
  currency: string,
): string[] {
  const parts: string[] = [`# ${days}-day meal plan (${householdSize} people)\n`];

  parts.push(`Estimated basket: ~${Math.round(plan.totalCost)} ${currency}`);
  if (plan.sharedSavings > 0) {
    parts.push(`Shared ingredient savings: ~${Math.round(plan.sharedSavings)} ${currency}`);
  }
  parts.push("");

  for (const r of plan.days) {
    parts.push(
      `Day ${r.day}: ${r.name} (~${Math.round(r.estimatedCost)} ${currency}) [${r.proteinType}, ${r.cuisineType}, ${r.complexity}]`,
    );
  }

  return parts;
}

async function handlePlanAndShop(args: PlanArgs) {
  try {
    const { days, people } = args;
    const household = await store.getHousehold();
    const locale = getLocale(household.country);
    const pantry = await store.getPantry();
    const pantrySet = new Set(pantry.map((p) => p.toLowerCase()));
    const scope = resolveStoreScope(household, locale);
    const householdSize = people ?? (household.people.length || household.defaultServings);
    // Before any offers are fetched, so an unknown exclusion is refused at once.
    const exclusions = planExclusions(args, household, await store.getRecipes());

    const { scored, dealMap: cachedDeals } = await scoreAllRecipes({
      preferredStoreNames: scope.names,
      pantrySet,
      householdSize,
      locale,
      dealerIds: scope.dealerIds,
    });

    if (scored.length < days) {
      return errorResult(
        `Need at least ${days} recipes to plan ${days} days, but only ${scored.length} recipes exist. Add more with add_recipe.`,
      );
    }

    const bestPlan = findOptimalWeek(scored, days, {
      maxPerProtein: args.maxPerProtein,
      maxPerCuisine: args.maxPerCuisine,
      maxSlowDays: args.maxSlowDays,
      excludeProteins: exclusions.excludeProteins,
      slowOnlyOnDays: args.slowOnlyOnDays,
      preferCuisines: args.preferCuisines,
      ingredientTags: locale.ingredientTags,
    });

    const notes = exclusionNotes(exclusions);
    if (!bestPlan) {
      return errorResult(
        [
          "Could not find a valid meal plan with the variety constraints. Try relaxing maxPerProtein, maxPerCuisine, or maxSlowDays.",
          ...notes,
        ].join("\n"),
      );
    }

    const plan = toMealPlanOutput(bestPlan.recipes);
    const parts = formatMealPlan(plan, days, householdSize, locale.currency);
    if (scope.usingDefaults) notes.push(defaultStoresNote(locale));
    parts.splice(1, 0, ...notes.map((note) => `${note}\n`));

    // Generate shopping list for the planned recipes
    const allRecipes = await store.getRecipes();
    const plannedRecipes = allRecipes.filter((r) =>
      bestPlan.recipes.some((p) => p.name.toLowerCase() === r.name.toLowerCase()),
    );

    parts.push("\n---\n");
    const shopping = await buildShoppingListResult(plannedRecipes, householdSize, cachedDeals);
    parts.push(shopping.text);

    return {
      content: [{ type: "text" as const, text: parts.join("\n") }],
      structuredContent: {
        days,
        householdSize,
        currency: locale.currency,
        usingDefaultStores: scope.usingDefaults,
        plan,
        shoppingList: shopping.data,
        ...toExclusionOutput(exclusions),
      },
    };
  } catch (err) {
    return errorResult(`Failed to plan: ${err instanceof Error ? err.message : err}`);
  }
}

export function registerShoppingTools(server: McpServer): void {
  server.registerTool(
    "generate_shopping_list",
    {
      description:
        "Deal-optimized shopping list from specific recipes, grouped by store. USE WHEN: preparing to shop for chosen recipes ('shopping list for Bolognese and Chili'). Aggregates quantities across recipes, computes pack sizes, flags expiring deals. NOT FOR: deciding what to cook (use score_recipes or plan_and_shop first). Requires recipes to exist (see add_recipe).",
      inputSchema: {
        recipes: z.array(z.string()).describe("Recipe names"),
        people: z
          .number()
          .optional()
          .describe("Household size (overrides stored household config)"),
        excludePantry: z
          .boolean()
          .optional()
          .default(true)
          .describe("Skip pantry items (default true)"),
      },
      outputSchema: generateShoppingListOutput,
      annotations: { title: "Generate Shopping List", readOnlyHint: true, openWorldHint: true },
    },
    handleGenerateShoppingList,
  );

  server.registerTool(
    "plan_and_shop",
    {
      description:
        "Score recipes, optimize a weekly meal plan, and generate a shopping list in one step. USE WHEN: 'plan my week', 'what should we eat?', 'make a meal plan with shopping list'. This is the main entry point for weekly dinner planning. NOT FOR: shopping for specific pre-chosen recipes (use generate_shopping_list). Returns meal plan (day-by-day with costs) followed by deal-optimized shopping list grouped by store.",
      inputSchema: {
        days: z.number().optional().default(7).describe("Days to plan (default 7)"),
        people: z.number().optional().describe("Household size (overrides stored config)"),
        maxPerProtein: z
          .number()
          .optional()
          .default(2)
          .describe("Max same protein in plan (default 2)"),
        maxPerCuisine: z
          .number()
          .optional()
          .default(2)
          .describe("Max same cuisine in plan (default 2)"),
        maxSlowDays: z.number().optional().default(2).describe("Max slow-cook days (default 2)"),
        excludeProteins: excludeProteinsArg,
        slowOnlyOnDays: z
          .array(z.number())
          .optional()
          .describe("Restrict slow recipes to these days (1-indexed). E.g. [6, 7]"),
        preferCuisines: z
          .record(z.string(), z.number())
          .optional()
          .describe('Soft cuisine preferences: {"asian": 3} = prefer at least 3 Asian dishes'),
      },
      outputSchema: planAndShopOutput,
      annotations: { title: "Plan and Shop", readOnlyHint: true, openWorldHint: true },
    },
    handlePlanAndShop,
  );
}
