import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { EXCLUSION_OPTIONS, readSavedRestrictions } from "../exclusions.js";
import { isValidCountry, SUPPORTED_COUNTRIES } from "../locales.js";
import * as store from "../store.js";
import { errorResult } from "./shared.js";

const ONBOARDING_TEXT = `No household configured yet. Get started in 3 steps:

1. Set up people and stores: update_household (use list_stores to find dealer IDs)
2. Add pantry staples: update_pantry (salt, pepper, oil, etc.)
3. Add recipes: add_recipe (or use the built-in defaults)

Then run plan_and_shop to get a meal plan with shopping list!`;

function textResult(text: string) {
  return { content: [{ type: "text" as const, text }] };
}

function formatPerson(p: store.Person): string {
  const diet = p.dietaryRestrictions.length > 0 ? p.dietaryRestrictions.join(", ") : "none";
  const days = Object.entries(p.defaultSchedule)
    .filter(([, home]) => home)
    .map(([day]) => day)
    .join(", ");
  return `- ${p.name}: dietary: ${diet} | home: ${days || "all days"}`;
}

async function handleGetHousehold() {
  const household = await store.getHousehold();
  if (household.people.length === 0 && household.stores.length === 0) {
    return textResult(ONBOARDING_TEXT);
  }
  const people = household.people.map(formatPerson);
  const stores = household.stores
    .sort((a, b) => a.priority - b.priority)
    .map((s) => `- ${s.priority}. ${s.name} (${s.dealerId})`);
  return textResult(
    `Household (${household.country} market, default ${household.defaultServings} servings):\n\nPeople:\n${people.join("\n")}\n\nStores (by priority):\n${stores.join("\n")}`,
  );
}

const ALL_DAYS_HOME = {
  monday: true,
  tuesday: true,
  wednesday: true,
  thursday: true,
  friday: true,
  saturday: true,
  sunday: true,
};

interface UpdateHouseholdArgs {
  country?: string;
  people?: Array<{
    name: string;
    dietaryRestrictions: string[];
    defaultSchedule: Record<string, boolean>;
  }>;
  stores?: Array<{ name: string; dealerId: string; priority: number }>;
  defaultServings?: number;
}

/** Translate the tool arguments into a Household patch. Returns null on an invalid country. */
function buildHouseholdUpdates(args: UpdateHouseholdArgs): Partial<store.Household> | null {
  const { country, people, stores: storePrefs, defaultServings } = args;
  const updates: Partial<store.Household> = {};

  if (country) {
    if (!isValidCountry(country)) return null;
    updates.country = country.toUpperCase();
  }
  if (people) {
    updates.people = people.map((p) => ({
      ...p,
      defaultSchedule: { ...ALL_DAYS_HOME, ...p.defaultSchedule },
    }));
  }
  if (storePrefs) updates.stores = storePrefs;
  if (defaultServings) updates.defaultServings = defaultServings;

  return updates;
}

async function handleUpdateHousehold(args: UpdateHouseholdArgs) {
  const updates = buildHouseholdUpdates(args);
  if (!updates) {
    return errorResult(
      `Invalid country code "${args.country}". Supported: ${SUPPORTED_COUNTRIES.join(", ")}`,
    );
  }
  const household = await store.updateHousehold(updates);
  const note = uncheckedNote(updates.people ?? [], await store.peekRecipes());
  return textResult(
    `Household updated: ${household.country} market, ${household.people.length} people, ${household.stores.length} stores, default ${household.defaultServings} servings.${note}`,
  );
}

/**
 * Says which of the restrictions just saved the meal planner cannot check; empty when none.
 * Takes the saved recipes, as the planner does: "no tofu" works once a recipe has that type.
 */
function uncheckedNote(people: store.Person[], recipes: store.Recipe[]): string {
  const { unchecked } = readSavedRestrictions(people, recipes);
  if (unchecked.length === 0) return "";
  return `\n\nSaved, but the meal planner cannot check: ${unchecked.join(", ")}. Every plan will carry a warning instead. To have something left out, save it as "no <word>" or "<word>-free". Words it knows: ${EXCLUSION_OPTIONS}.`;
}

const personArg = z.object({
  name: z.string().describe("Name"),
  dietaryRestrictions: z
    .array(z.string())
    .describe(
      "What to leave out of every meal plan, as 'no <word>' or '<word>-free', e.g. 'no pork', 'lactose-free'. Same words as excludeProteins in plan_and_shop. Other text is saved, but the planner can only warn about it.",
    ),
  defaultSchedule: z
    .record(z.string(), z.boolean())
    .describe("Days at home, e.g. {monday: true}. Omitted = true."),
});

async function handleUpdatePantry({ add, remove }: { add: string[]; remove: string[] }) {
  const pantry = await store.updatePantry(add, remove);
  return textResult(`Pantry (${pantry.length} items): ${pantry.join(", ") || "(empty)"}`);
}

async function handleGetPantry() {
  const pantry = await store.getPantry();
  return textResult(
    pantry.length > 0
      ? `Pantry (${pantry.length} items): ${pantry.join(", ")}`
      : "Pantry is empty. Use update_pantry to add staples (salt, pepper, oil, etc.) so they're excluded from shopping lists.",
  );
}

export function registerHouseholdTools(server: McpServer): void {
  server.registerTool(
    "get_household",
    {
      description:
        "Get household config: people, dietary restrictions, preferred stores, servings. USE WHEN: checking current setup before meal planning, verifying store preferences. Returns onboarding guidance if not yet configured.",
      inputSchema: {},
      annotations: { title: "Get Household", readOnlyHint: true, openWorldHint: false },
    },
    handleGetHousehold,
  );

  server.registerTool(
    "update_household",
    {
      description: `Set household members, dietary restrictions, preferred stores, country, servings. USE WHEN: first-time setup or changing household config. Required before shopping lists can filter by preferred stores. TIP: use list_stores to find dealer IDs. Set country to change market: ${SUPPORTED_COUNTRIES.join(", ")}. Returns updated config summary: country, people count, store count, default servings.`,
      inputSchema: {
        country: z
          .string()
          .optional()
          .describe(
            `Country code: ${SUPPORTED_COUNTRIES.join(", ")}. Defaults to DK. Changes which stores and deals are shown.`,
          ),
        people: z.array(personArg).optional().describe("People in household"),
        stores: z
          .array(
            z.object({
              name: z.string().describe("Store name"),
              dealerId: z.string().describe("Dealer ID from list_stores"),
              priority: z.number().describe("1 = closest/default"),
            }),
          )
          .optional()
          .describe("Preferred stores"),
        defaultServings: z.number().optional().describe("Default servings"),
      },
      // Patch semantics: the same args replayed produce the same config. Provided fields
      // replace their previous values wholesale, so destructiveHint stays at its default.
      annotations: { title: "Update Household", idempotentHint: true, openWorldHint: false },
    },
    handleUpdateHousehold,
  );

  server.registerTool(
    "update_pantry",
    {
      description:
        "Add or remove pantry items (excluded from shopping lists). USE WHEN: updating stock after shopping or noting staples you always have. Items are matched case-insensitively. Returns updated pantry item list.",
      inputSchema: {
        add: z.array(z.string()).optional().default([]).describe("Items to add to pantry"),
        remove: z.array(z.string()).optional().default([]).describe("Items to remove from pantry"),
      },
      // Set semantics: replaying the same add/remove lists changes nothing.
      // remove deletes entries, so destructiveHint stays at its default.
      annotations: { title: "Update Pantry", idempotentHint: true, openWorldHint: false },
    },
    handleUpdatePantry,
  );

  server.registerTool(
    "get_pantry",
    {
      description:
        "List pantry items (excluded from shopping lists). USE WHEN: checking what's already stocked before generating a shopping list. Returns list of pantry item names.",
      inputSchema: {},
      annotations: { title: "Get Pantry", readOnlyHint: true, openWorldHint: false },
    },
    handleGetPantry,
  );
}
