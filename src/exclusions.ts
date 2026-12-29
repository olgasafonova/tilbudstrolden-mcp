// Dietary exclusions: which words the week planner understands, and which it
// refuses. An exclusion the planner cannot check must never pass in silence,
// because it can stand for an allergy. Every exclusion goes through here:
// tool arguments, day exceptions and restrictions saved in the household.

import { EXCLUSION_SYNONYMS, exclusionTagsFor, INGREDIENT_TAGS } from "./scoring.js";
import type { Household, Person, Recipe } from "./store.js";

/** The words that are checked against ingredient names. */
const INGREDIENT_WORDS = Object.keys(INGREDIENT_TAGS);

/**
 * Recipe types that are always accepted, also when no saved recipe has them.
 * They match the recipe type only, never the ingredients.
 */
const RECIPE_TYPE_WORDS = ["chicken", "vegetarian"];

const SYNONYM_LIST = [...EXCLUSION_SYNONYMS]
  .map(([word, tags]) => `${word} (${tags.join(" and ")})`)
  .join(", ");

const WORD_LIST = `${INGREDIENT_WORDS.join(", ")}; also ${SYNONYM_LIST}`;

/** The valid words, for tool descriptions and messages without a recipe library at hand. */
export const EXCLUSION_OPTIONS = `${WORD_LIST}; and recipe types, such as ${RECIPE_TYPE_WORDS.join(", ")} or a type used by a saved recipe`;

/** Exclusions as the caller wrote them. */
interface ExclusionRequest {
  excludeProteins?: string[];
  allowProteinOnDays?: Record<string, number[]>;
}

/** Exclusions in the planner's own words: known tags only, no synonyms or capitals. */
interface ResolvedExclusions {
  excludeProteins: string[];
  allowProteinOnDays: Record<string, number[]>;
}

/** A recipe in the library, as far as exclusions need to know it. */
type TypedRecipe = Pick<Recipe, "proteinType">;

const unique = (words: string[]) => [...new Set(words)];

/** The recipe types that count as valid words, given the recipes in the library. */
function recipeTypeWords(recipes: TypedRecipe[]): string[] {
  const inUse = recipes.flatMap((r) => exclusionTagsFor(r.proteinType)).filter((t) => t !== "");
  return unique([...RECIPE_TYPE_WORDS, ...inUse]).filter((t) => !INGREDIENT_WORDS.includes(t));
}

const isKnown = (word: string, validTags: string[]) =>
  exclusionTagsFor(word).every((tag) => validTags.includes(tag));

function refuseUnknownWords(words: string[], recipes: TypedRecipe[]): void {
  const typeWords = recipeTypeWords(recipes);
  const unknown = words.filter((word) => !isKnown(word, [...INGREDIENT_WORDS, ...typeWords]));
  if (unknown.length === 0) return;
  throw new Error(
    `Unknown dietary exclusion: ${unknown.map((word) => `"${word.trim()}"`).join(", ")}. ` +
      "Nothing was planned, because the plan could contain what you want left out. " +
      `Valid words: ${WORD_LIST}; and the recipe types ${typeWords.join(", ")}.`,
  );
}

/** Day exceptions per tag. Two keys that mean the same tag add up. */
function resolveDayExceptions(exceptions: Record<string, number[]>): Record<string, number[]> {
  const resolved: Record<string, number[]> = {};
  for (const [word, days] of Object.entries(exceptions)) {
    for (const tag of exclusionTagsFor(word)) {
      resolved[tag] = [...(resolved[tag] ?? []), ...days];
    }
  }
  return resolved;
}

/** Translate exclusions into the planner's words. Throws on any word it does not know. */
export function resolveExclusions(
  { excludeProteins = [], allowProteinOnDays = {} }: ExclusionRequest,
  recipes: TypedRecipe[],
): ResolvedExclusions {
  refuseUnknownWords([...excludeProteins, ...Object.keys(allowProteinOnDays)], recipes);
  return {
    excludeProteins: unique(excludeProteins.flatMap(exclusionTagsFor)),
    allowProteinOnDays: resolveDayExceptions(allowProteinOnDays),
  };
}

// --- Restrictions saved in the household ---

/** Saved text that restricts nothing; get_household prints an empty list as "none". */
const NO_RESTRICTION = ["", "none"];

/**
 * The tags behind a saved restriction, or null when the planner cannot check it.
 * "no chicken" and "chicken-free" say what to leave out. A bare recipe type does
 * not: "vegetarian" is what a person eats, so it must not remove those recipes.
 */
function restrictionTags(restriction: string, recipes: TypedRecipe[]): string[] | null {
  const text = restriction.trim().toLowerCase();
  if (NO_RESTRICTION.includes(text)) return [];
  const word = text.replace(/^no[\s-]+/, "").replace(/[\s-]+free$/, "");
  const typeWords = word === text ? [] : recipeTypeWords(recipes);
  return isKnown(word, [...INGREDIENT_WORDS, ...typeWords]) ? exclusionTagsFor(word) : null;
}

interface SavedRestrictions {
  tags: string[];
  /** Restrictions the planner cannot check, as `Anna: "vegetarian"`. */
  unchecked: string[];
}

/** Sort everyone's saved restrictions into tags to leave out and text to warn about. */
export function readSavedRestrictions(people: Person[], recipes: TypedRecipe[]): SavedRestrictions {
  const saved: SavedRestrictions = { tags: [], unchecked: [] };
  for (const { name, dietaryRestrictions } of people) {
    for (const restriction of dietaryRestrictions) {
      const tags = restrictionTags(restriction, recipes);
      if (tags) saved.tags.push(...tags);
      else saved.unchecked.push(`${name}: "${restriction}"`);
    }
  }
  return saved;
}

// --- What the planning tools use ---

/** Every exclusion for one plan, plus the saved restrictions it cannot check. */
export interface PlanExclusions extends ResolvedExclusions {
  unchecked: string[];
}

/**
 * Combine the exclusions asked for in the call with those saved in the household.
 * An unknown word in the call throws. Unknown saved text is reported instead of
 * refused: a refusal would push people to delete a note about an allergy to get a plan.
 */
export function planExclusions(
  request: ExclusionRequest,
  household: Household,
  recipes: TypedRecipe[],
): PlanExclusions {
  const saved = readSavedRestrictions(household.people, recipes);
  const excludeProteins = [...(request.excludeProteins ?? []), ...saved.tags];
  const resolved = resolveExclusions({ ...request, excludeProteins }, recipes);
  return { ...resolved, unchecked: saved.unchecked };
}

/** Lines that tell the reader of a plan what was left out and what was not checked. */
export function exclusionNotes(exclusions: PlanExclusions): string[] {
  const { excludeProteins, allowProteinOnDays, unchecked } = exclusions;
  const notes: string[] = [];
  if (excludeProteins.length > 0) {
    const leftOut = excludeProteins.map((tag) => {
      const days = allowProteinOnDays[tag];
      return days?.length ? `${tag} (except on day ${days.join(", ")})` : tag;
    });
    notes.push(
      `Left out: ${leftOut.join(", ")}. This includes the household's saved dietary restrictions.`,
    );
  }
  if (unchecked.length > 0) {
    notes.push(
      `WARNING: not checked, so the recipes may break these saved dietary restrictions: ${unchecked.join(", ")}. ` +
        'Check each recipe against them, or save what to leave out with update_household, such as "no pork".',
    );
  }
  return notes;
}
