// Weekly meal plan optimization: variety constraints and the search for the
// cheapest valid week. Split out of scoring.ts.

import { resolveExclusions } from "./exclusions.js";
import {
  calculateBasketCost,
  exclusionTagsFor,
  findExcludedTag,
  type ScoredRecipe,
} from "./scoring.js";

// --- Variety constraints ---

export interface VarietyConstraints {
  maxPerProtein: number;
  maxPerCuisine: number;
  maxSlowDays: number;
  /**
   * Dietary exclusions: ["pork", "dairy", "nuts", ...]. Checks both proteinType and ingredient
   * names. The valid words are in exclusions.ts; any other word is refused.
   */
  excludeProteins?: string[];
  /** Per-tag day exceptions (1-indexed): {"pork": [2]} = allow pork on day 2. Same words. */
  allowProteinOnDays?: Record<string, number[]>;
  /** Restrict slow recipes to these days only (1-indexed), e.g. [6, 7] for weekends */
  slowOnlyOnDays?: number[];
  /** Soft cuisine preferences: {"asian": 3} = prefer at least 3 Asian dishes. Best-effort. */
  preferCuisines?: Record<string, number>;
  /** Locale-specific ingredient tag patterns for dietary exclusion matching */
  ingredientTags?: Record<string, string[]>;
}

/** The constraints of one plan, with the excluded tags of every recipe looked up once. */
interface PlanConstraints extends VarietyConstraints {
  excludedTags: Map<ScoredRecipe, string[]>;
}

/** Compute a penalty for unmet cuisine preferences. Higher = further from target. */
export function cuisinePreferencePenalty(
  combo: ScoredRecipe[],
  preferCuisines: Record<string, number>,
): number {
  const counts: Record<string, number> = {};
  for (const r of combo) {
    counts[r.cuisineType] = (counts[r.cuisineType] ?? 0) + 1;
  }
  let penalty = 0;
  for (const [cuisine, target] of Object.entries(preferCuisines)) {
    const actual = counts[cuisine] ?? 0;
    if (actual < target) penalty += (target - actual) * 50;
  }
  return penalty;
}

/**
 * Every excluded tag a recipe falls under: by its recipe type, or by an ingredient
 * (catches bacon in "vegetarian" recipes, etc.). All of them count, not just the
 * first: a day exception for pork must not let the milk in the same recipe through.
 * Pantry ingredients count too: milk you already have is still milk.
 */
function findExcludedTags(recipe: ScoredRecipe, constraints: VarietyConstraints): string[] {
  const typeTags = exclusionTagsFor(recipe.proteinType);
  const inPantry = recipe.pantryIngredients.map((name) => ({ name }));
  const allIngredients = [...recipe.ingredients, ...inPantry];
  return (constraints.excludeProteins ?? []).filter(
    (tag) =>
      typeTags.includes(tag) ||
      findExcludedTag(allIngredients, [tag], constraints.ingredientTags) !== null,
  );
}

/**
 * Add the excluded tags per recipe. The search tries hundreds of thousands of
 * weeks, so it must not go through the word lists again for each one.
 */
function withExcludedTags(
  scored: ScoredRecipe[],
  constraints: VarietyConstraints,
): PlanConstraints {
  const excludedTags = new Map(scored.map((r) => [r, findExcludedTags(r, constraints)]));
  return { ...constraints, excludedTags };
}

function excludedTagsOf(recipe: ScoredRecipe, constraints: PlanConstraints): string[] {
  return constraints.excludedTags.get(recipe) ?? findExcludedTags(recipe, constraints);
}

/** The days on which an excluded tag is allowed after all. */
function exceptionDays(tag: string, constraints: VarietyConstraints): number[] {
  return constraints.allowProteinOnDays?.[tag] ?? [];
}

function isProteinExcludedOnDay(
  recipe: ScoredRecipe,
  day: number,
  constraints: PlanConstraints,
): boolean {
  return excludedTagsOf(recipe, constraints).some(
    (tag) => !exceptionDays(tag, constraints).includes(day),
  );
}

function isSlowOnAllowedDay(
  recipe: ScoredRecipe,
  day: number,
  constraints: VarietyConstraints,
): boolean {
  if (recipe.complexity !== "slow") return true;
  if (!constraints.slowOnlyOnDays) return true;
  return constraints.slowOnlyOnDays.includes(day);
}

/** Check if a recipe is allowed on a specific day (1-indexed). */
function isAllowedOnDay(recipe: ScoredRecipe, day: number, constraints: PlanConstraints): boolean {
  if (isProteinExcludedOnDay(recipe, day, constraints)) return false;
  if (!isSlowOnAllowedDay(recipe, day, constraints)) return false;
  return true;
}

/** Running variety counts for a plan being built or checked. */
interface VarietyTally {
  proteinCount: Record<string, number>;
  cuisineCount: Record<string, number>;
  slowCount: number;
}

function newTally(): VarietyTally {
  return { proteinCount: {}, cuisineCount: {}, slowCount: 0 };
}

function countOf(counts: Record<string, number>, key: string): number {
  return counts[key] ?? 0;
}

function recordInTally(tally: VarietyTally, recipe: ScoredRecipe): void {
  tally.proteinCount[recipe.proteinType] = countOf(tally.proteinCount, recipe.proteinType) + 1;
  tally.cuisineCount[recipe.cuisineType] = countOf(tally.cuisineCount, recipe.cuisineType) + 1;
  if (recipe.complexity === "slow") tally.slowCount++;
}

/** True when the tally, with this recipe already recorded, breaks a variety limit. */
function exceedsLimits(
  tally: VarietyTally,
  recipe: ScoredRecipe,
  constraints: VarietyConstraints,
): boolean {
  if (countOf(tally.proteinCount, recipe.proteinType) > constraints.maxPerProtein) return true;
  if (countOf(tally.cuisineCount, recipe.cuisineType) > constraints.maxPerCuisine) return true;
  return tally.slowCount > constraints.maxSlowDays;
}

function isValidCombo(combo: ScoredRecipe[], constraints: PlanConstraints): boolean {
  const tally = newTally();
  return combo.every((recipe, i) => {
    if (!isAllowedOnDay(recipe, i + 1, constraints)) return false;
    recordInTally(tally, recipe);
    return !exceedsLimits(tally, recipe, constraints);
  });
}

/** False for a recipe that is excluded on every day: an excluded tag with no day exception. */
function canAppearInWeek(recipe: ScoredRecipe, constraints: PlanConstraints): boolean {
  return excludedTagsOf(recipe, constraints).every(
    (tag) => exceptionDays(tag, constraints).length > 0,
  );
}

/**
 * Find optimal weekly meal plan: cheapest basket cost while respecting variety.
 * Uses positional assignment to support day-specific constraints
 * (e.g. "no pork except Tuesday", "slow only on weekends").
 * Brute-force permutations for small sets (<=12), greedy for larger.
 * Throws on an exclusion it does not know, so no caller can plan around one.
 */
export function findOptimalWeek(
  scored: ScoredRecipe[],
  days: number,
  requested: VarietyConstraints,
): { recipes: ScoredRecipe[]; basketCost: number } | null {
  const resolved = { ...requested, ...resolveExclusions(requested, scored) };
  const constraints = withExcludedTags(scored, resolved);
  const filtered = scored.filter((r) => canAppearInWeek(r, constraints));
  if (filtered.length === 0 || filtered.length < days) return null;

  return filtered.length <= 12
    ? findOptimalBrute(filtered, days, constraints)
    : findOptimalGreedy(filtered, days, constraints);
}

/** Variety tally plus the names already picked by the greedy selector. */
interface GreedyState {
  used: Set<string>;
  tally: VarietyTally;
}

/** True when one more of this recipe stays inside every variety limit. */
function hasRoomFor(
  tally: VarietyTally,
  recipe: ScoredRecipe,
  constraints: VarietyConstraints,
): boolean {
  if (countOf(tally.proteinCount, recipe.proteinType) >= constraints.maxPerProtein) return false;
  if (countOf(tally.cuisineCount, recipe.cuisineType) >= constraints.maxPerCuisine) return false;
  return recipe.complexity !== "slow" || tally.slowCount < constraints.maxSlowDays;
}

/** Check if a recipe fits the running variety tallies for greedy selection */
function fitsGreedyConstraints(
  recipe: ScoredRecipe,
  day: number,
  constraints: PlanConstraints,
  state: GreedyState,
): boolean {
  if (state.used.has(recipe.name)) return false;
  if (!isAllowedOnDay(recipe, day, constraints)) return false;
  return hasRoomFor(state.tally, recipe, constraints);
}

/** Cheapest-first pick per day. Null as soon as one day has no recipe that fits. */
function pickGreedyDays(
  byBasketValue: ScoredRecipe[],
  days: number,
  constraints: PlanConstraints,
): ScoredRecipe[] | null {
  const state: GreedyState = { used: new Set<string>(), tally: newTally() };
  const picked: ScoredRecipe[] = [];
  for (let day = 1; day <= days; day++) {
    const recipe = byBasketValue.find((r) => fitsGreedyConstraints(r, day, constraints, state));
    if (!recipe) return null;
    picked.push(recipe);
    state.used.add(recipe.name);
    recordInTally(state.tally, recipe);
  }
  return picked;
}

function findOptimalGreedy(
  scored: ScoredRecipe[],
  days: number,
  constraints: PlanConstraints,
): { recipes: ScoredRecipe[]; basketCost: number } | null {
  const byBasketValue = [...scored].sort((a, b) => a.estimatedCost - b.estimatedCost);
  const result = pickGreedyDays(byBasketValue, days, constraints);
  if (!result) return null;

  // Post-fill: swap to improve cuisine preferences if configured
  const improved = constraints.preferCuisines
    ? applyPreferenceSwaps(result, scored, constraints)
    : result;

  const basket = calculateBasketCost(improved);
  return { recipes: improved, basketCost: basket.totalCost };
}

interface SwappableSlot {
  recipe: ScoredRecipe;
  index: number;
}

interface SwapContext {
  result: ScoredRecipe[];
  allRecipes: ScoredRecipe[];
  constraints: PlanConstraints;
  usedNames: Set<string>;
}

function findCuisineCandidates(ctx: SwapContext, cuisine: string): ScoredRecipe[] {
  return ctx.allRecipes
    .filter((r) => r.cuisineType === cuisine && !ctx.usedNames.has(r.name))
    .sort((a, b) => a.estimatedCost - b.estimatedCost);
}

function findSwappableSlots(ctx: SwapContext, cuisine: string): SwappableSlot[] {
  return ctx.result
    .map((r, i) => ({ recipe: r, index: i }))
    .filter((s) => s.recipe.cuisineType !== cuisine)
    .sort((a, b) => b.recipe.estimatedCost - a.recipe.estimatedCost);
}

/** Try each slot until one swap keeps the plan valid. Mutates ctx.result and ctx.usedNames on success. */
function trySwapCandidate(
  ctx: SwapContext,
  candidate: ScoredRecipe,
  swappable: SwappableSlot[],
  cuisine: string,
): boolean {
  for (const slot of swappable) {
    if (ctx.result[slot.index].cuisineType === cuisine) continue; // already swapped
    const backup = ctx.result[slot.index];
    ctx.result[slot.index] = candidate;
    if (isValidCombo(ctx.result, ctx.constraints)) {
      ctx.usedNames.delete(backup.name);
      ctx.usedNames.add(candidate.name);
      return true;
    }
    ctx.result[slot.index] = backup; // revert
  }
  return false;
}

function fillCuisineQuota(ctx: SwapContext, cuisine: string, target: number): void {
  let count = ctx.result.filter((r) => r.cuisineType === cuisine).length;
  if (count >= target) return;

  const candidates = findCuisineCandidates(ctx, cuisine);
  const swappable = findSwappableSlots(ctx, cuisine);

  for (const candidate of candidates) {
    if (count >= target) break;
    if (trySwapCandidate(ctx, candidate, swappable, cuisine)) {
      count++;
    }
  }
}

/** Swap non-preferred recipes for preferred-cuisine ones, maintaining constraint validity */
function applyPreferenceSwaps(
  plan: ScoredRecipe[],
  allRecipes: ScoredRecipe[],
  constraints: PlanConstraints,
): ScoredRecipe[] {
  const prefs = constraints.preferCuisines ?? {};
  const ctx: SwapContext = {
    result: [...plan],
    allRecipes,
    constraints,
    usedNames: new Set(plan.map((r) => r.name)),
  };

  for (const [cuisine, target] of Object.entries(prefs)) {
    fillCuisineQuota(ctx, cuisine, target);
  }
  return ctx.result;
}

/** Ordered permutations of size k (day assignment matters for per-day constraints). */
function* permutations(
  arr: ScoredRecipe[],
  k: number,
  chosen: ScoredRecipe[] = [],
): Generator<ScoredRecipe[]> {
  if (k === 0) {
    yield chosen;
    return;
  }
  for (let i = 0; i < arr.length; i++) {
    const rest = [...arr.slice(0, i), ...arr.slice(i + 1)];
    yield* permutations(rest, k - 1, [...chosen, arr[i]]);
  }
}

/** Unordered combinations of size k (used when no day-specific constraints apply). */
function* combinations(arr: ScoredRecipe[], k: number, start = 0): Generator<ScoredRecipe[]> {
  if (k === 0) {
    yield [];
    return;
  }
  for (let i = start; i <= arr.length - k; i++) {
    for (const rest of combinations(arr, k - 1, i + 1)) {
      yield [arr[i], ...rest];
    }
  }
}

function hasDayConstraints(constraints: VarietyConstraints): boolean {
  return (
    (constraints.excludeProteins?.length ?? 0) > 0 || (constraints.slowOnlyOnDays?.length ?? 0) > 0
  );
}

interface BestCombo {
  combo: ScoredRecipe[];
  cost: number;
}

/** Pick the cheapest valid combo from a stream, scoring with a soft cuisine-preference penalty. */
function cheapestValidCombo(
  candidateCombos: Generator<ScoredRecipe[]>,
  constraints: PlanConstraints,
): BestCombo | null {
  const prefs = constraints.preferCuisines ?? {};
  let best: BestCombo | null = null;
  for (const combo of candidateCombos) {
    if (!isValidCombo(combo, constraints)) continue;
    const cost = calculateBasketCost(combo).totalCost + cuisinePreferencePenalty(combo, prefs);
    if (!best || cost < best.cost) {
      best = { combo: [...combo], cost };
    }
  }
  return best;
}

function findOptimalBrute(
  scored: ScoredRecipe[],
  days: number,
  constraints: PlanConstraints,
): { recipes: ScoredRecipe[]; basketCost: number } | null {
  const candidateCombos = hasDayConstraints(constraints)
    ? // Permutations needed: order matters for day-specific constraints.
      permutations([...scored].sort((a, b) => a.estimatedCost - b.estimatedCost).slice(0, 10), days)
    : // No day-specific constraints: combinations suffice (faster).
      combinations(scored, days);

  const best = cheapestValidCombo(candidateCombos, constraints);
  if (!best) return null;

  const realCost = calculateBasketCost(best.combo).totalCost;
  return { recipes: best.combo, basketCost: realCost };
}
