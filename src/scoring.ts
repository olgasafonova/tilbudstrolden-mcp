// Deal scoring: matching offers to ingredients, basket cost and dietary tags.
// Quantity and pack cost live in quantity.ts, week planning in week-planner.ts.

import type { Offer } from "./api.js";
import type { Locale } from "./locales.js";
import type { Ingredient } from "./store.js";

// --- Types ---

export interface DealCandidate {
  heading: string;
  price: number;
  store: string;
  score: number;
}

export interface ScoredIngredient {
  name: string;
  quantity: string;
  category: string;
  bestDeal: { heading: string; price: number; store: string } | null;
  estimatedCost: number;
  confidence: "high" | "low" | "none";
  candidates?: DealCandidate[];
}

export interface ScoredRecipe {
  name: string;
  servings: number;
  complexity: string;
  proteinType: string;
  cuisineType: string;
  estimatedCost: number;
  dealCoverage: number;
  /** What there is to buy: ingredients in the pantry are not in here. */
  ingredients: ScoredIngredient[];
  /** Names of the ingredients in the pantry: no price, but still in the food. */
  pantryIngredients: string[];
}

// --- Product form indicators ---

export const PROCESSED_INDICATORS = [
  "røget",
  "varmrøget",
  "koldrøget",
  "kold-",
  "marineret",
  "marinerede",
  "pålæg",
  "pålægssalat",
  "stegt",
  "paneret",
  "panerede",
  "gravad",
  "tørret",
  "dåse",
  "konserves",
  "salat",
  "postej",
  "leverpostej",
  "rullepølse",
  "spegepølse",
];

export const RAW_INDICATORS = [
  "hakket",
  "filet",
  "hel ",
  "hele ",
  "fersk",
  "frossen",
  "frosne",
  "rå",
  "udskæring",
  "strimler",
  "terninger",
  "skiver",
  "udbenede",
  "bryst",
  "overlår",
  "underlår",
  "lår",
  "mørbrad",
  "nakke",
  "bov",
];

/**
 * Headings containing these terms are not raw grocery ingredients.
 * Matched against lowercased heading; returns 0 immediately.
 */
export const NON_INGREDIENT_INDICATORS = [
  // Garden / DIY products
  "frø,",
  "frø ",
  "såfrø",
  "blomsterløg",
  // Ready meals and prepared dishes
  "tærte",
  "omelet",
  "gratin",
  "gryderet",
  "færdigret",
  "risretter",
  "risret",
  "snack pot",
  "kopnudler",
  "instant ",
  "flødekartofler",
  // Non-food products
  "vaseline",
  "shampoo",
  "sæbe",
  "opvask",
  // Beverages when searching for food items
  "sodavand",
  "energidrik",
  "skummetmælk", // flavored milk drink, not cooking milk
  // Pizza / ready food
  "pizza",
];

// --- Scoring weights ---

export const SCORE = {
  BASE: 50,
  PREFERRED_STORE_BONUS: 10,
  NON_PREFERRED_PENALTY: -20,
  PROCESSED_PENALTY: -60,
  RAW_BONUS: 15,
  BUNDLE_UNCERTAINTY_PENALTY: -30,
  EXACT_MATCH_BONUS: 20,
  PARTIAL_MATCH_BONUS: 5,
  /** Search term appears after a preposition (i, med, og) = probably not the product */
  MODIFIER_PENALTY: -40,
  /** Search term not found in heading at all */
  NO_MATCH_PENALTY: -50,
  /** Minced offer for a whole cut (breast, fillet): drops below viability */
  FORM_MISMATCH_PENALTY: -60,
  VIABILITY_THRESHOLD: 30,
  /** Above this = auto-accept; below = show candidates for Claude to validate */
  CONFIDENT_THRESHOLD: 55,
} as const;

// --- Search term synonyms ---

/**
 * Maps Danish ingredient terms to synonyms used in store flyers.
 * Expands search coverage for deal matching.
 */
export const SYNONYM_MAP: Record<string, string[]> = {
  svinekød: ["grisekød", "grise-"],
  "hakket svinekød": ["hakket grisekød", "grise- og kalvekød"],
  svinefars: ["grisefars"],
  oksekød: ["okse-"],
  oksefars: ["hakket oksekød"],
  kyllingebryst: ["kylling"],
  kyllingefilet: ["kylling"],
  kyllingelår: ["kylling", "kyllingeunderlår"],
  kyllingestykker: ["kylling", "hel kylling"],
  rejer: ["skalrejer"],
};

/**
 * Expand search terms with synonyms for better flyer matching.
 * Uses locale-specific synonym map, falling back to DK defaults.
 */
export function expandSearchTerms(
  terms: string[],
  synonymMap: Record<string, string[]> = SYNONYM_MAP,
): string[] {
  const expanded = new Set(terms);
  for (const term of terms) {
    for (const syn of synonymMap[term.toLowerCase()] ?? []) expanded.add(syn);
  }
  return [...expanded];
}

/**
 * Danish prepositions that indicate the search term after them
 * is a modifier/addition, not the primary product.
 * "Tunfilet i olivenolie" → olivenolie is a modifier.
 */
const MODIFIER_PREPOSITIONS = [" i ", " med ", " og ", " på ", " til ", " fra "];

/**
 * Check if the search term appears only in a modifier position
 * (after a preposition), not as the primary product.
 */
export function isModifierPosition(
  heading: string,
  term: string,
  prepositions: string[] = MODIFIER_PREPOSITIONS,
): boolean {
  const idx = heading.indexOf(term);
  // Absent, or it starts the heading and so is the primary product
  if (idx <= 0) return false;

  const before = heading.slice(0, idx);
  return prepositions.some((prep) => before.includes(prep));
}

interface MatchIndicators {
  nonIngredient: string[];
  processed: string[];
  raw: string[];
  bundlePatterns: string[];
  modifierPrepositions: string[];
  minced: string[];
  wholeCut: string[];
}

/** Everything needed to score a deal that stays constant across one ingredient search. */
export interface MatchContext {
  preferredStores: Set<string>;
  indicators: MatchIndicators;
}

function resolveIndicators(locale?: Locale): MatchIndicators {
  return {
    nonIngredient: locale?.nonIngredientIndicators ?? NON_INGREDIENT_INDICATORS,
    processed: locale?.processedIndicators ?? PROCESSED_INDICATORS,
    raw: locale?.rawIndicators ?? RAW_INDICATORS,
    bundlePatterns: locale?.bundlePatterns ?? [" eller ", " el. "],
    modifierPrepositions: locale?.modifierPrepositions ?? MODIFIER_PREPOSITIONS,
    minced: locale?.mincedIndicators ?? ["hakket", "fars"],
    wholeCut: locale?.wholeCutIndicators ?? ["bryst", "filet", "lår", "mørbrad", "kotelet"],
  };
}

/** Build the per-search scoring context from preferred stores and an optional locale. */
export function buildMatchContext(preferredStores: Set<string>, locale?: Locale): MatchContext {
  return { preferredStores, indicators: resolveIndicators(locale) };
}

// Case-insensitive: API returns "føtex" but users type "Føtex" or "Foetex".
// Returns the matched-store bonus, or null if the offer should be rejected.
function preferredStoreScore(offer: Offer, preferredStores: Set<string>): number | null {
  if (preferredStores.size === 0) return 0;
  const offerStore = offer.store.toLowerCase();
  const isPreferred = [...preferredStores].some((ps) => ps.toLowerCase() === offerStore);
  return isPreferred ? SCORE.PREFERRED_STORE_BONUS : null;
}

/** One offer heading under scoring: lower-cased once, with the indicators to read it by. */
interface HeadingMatch {
  heading: string;
  ind: MatchIndicators;
  /** "X eller Y" style heading: which product you get is uncertain */
  isBundle: boolean;
}

function readHeading(offer: Offer, ind: MatchIndicators): HeadingMatch {
  const heading = offer.heading.toLowerCase();
  return { heading, ind, isBundle: ind.bundlePatterns.some((p) => heading.includes(p)) };
}

function headingHas(m: HeadingMatch, indicators: string[]): boolean {
  return indicators.some((i) => m.heading.includes(i));
}

/** An offer with no usable price, or one that is not a cooking ingredient, scores 0. */
function isScorable(offer: Offer, m: HeadingMatch): boolean {
  if (offer.price === null || offer.price <= 0) return false;
  return !headingHas(m, m.ind.nonIngredient);
}

/** Raw wins over processed when a heading carries both kinds of indicator. */
function rawOrProcessedScore(m: HeadingMatch): number {
  if (headingHas(m, m.ind.raw)) return SCORE.RAW_BONUS;
  return headingHas(m, m.ind.processed) ? SCORE.PROCESSED_PENALTY : 0;
}

function bundledProcessedScore(m: HeadingMatch): number {
  return m.isBundle && headingHas(m, m.ind.processed) ? SCORE.BUNDLE_UNCERTAINTY_PENALTY : 0;
}

// "hakket" counts as a raw indicator, so minced chicken scored as fresh meat
// for a recipe asking for breast. Penalise only an ingredient that names a
// whole cut: a generic "Oksekød" often means minced and may still match.
function scoreMeatForm(m: HeadingMatch, ingredient: Ingredient): number {
  const name = ingredient.name.toLowerCase();
  const wantsCut = m.ind.wholeCut.some((c) => name.includes(c));
  return wantsCut && headingHas(m, m.ind.minced) ? SCORE.FORM_MISMATCH_PENALTY : 0;
}

/** Form scoring that only applies to meat and frozen ingredients. */
function scoreMeatOrFrozen(m: HeadingMatch, ingredient: Ingredient): number {
  if (ingredient.category !== "meat" && ingredient.category !== "frozen") return 0;
  return rawOrProcessedScore(m) + bundledProcessedScore(m) + scoreMeatForm(m, ingredient);
}

/** Penalize ambiguous "X eller Y" / "X el. Y" bundles for all categories. */
function bundleScore(m: HeadingMatch): number {
  return m.isBundle ? SCORE.PARTIAL_MATCH_BONUS - SCORE.EXACT_MATCH_BONUS : 0;
}

function scoreTextMatch(m: HeadingMatch, term: string): number {
  if (m.heading.startsWith(term)) return SCORE.EXACT_MATCH_BONUS;
  if (!m.heading.includes(term)) return SCORE.NO_MATCH_PENALTY;
  return isModifierPosition(m.heading, term, m.ind.modifierPrepositions)
    ? SCORE.MODIFIER_PENALTY
    : SCORE.PARTIAL_MATCH_BONUS;
}

/**
 * Score a deal against an ingredient using a pre-built MatchContext.
 * Internal hot-path entry used when many offers share one context.
 * Returns 0 (no match) to ~100 (perfect match).
 */
export function scoreDealMatchCtx(
  offer: Offer,
  ingredient: Ingredient,
  searchTerm: string,
  ctx: MatchContext,
): number {
  const m = readHeading(offer, ctx.indicators);
  if (!isScorable(offer, m)) return 0;

  const storeBonus = preferredStoreScore(offer, ctx.preferredStores);
  if (storeBonus === null) return 0;

  const score =
    SCORE.BASE +
    storeBonus +
    scoreMeatOrFrozen(m, ingredient) +
    bundleScore(m) +
    scoreTextMatch(m, searchTerm.toLowerCase());
  return Math.max(0, score);
}

export interface DealSearchResult {
  best: Offer | null;
  bestScore: number;
  confidence: "high" | "low" | "none";
  candidates: { offer: Offer; score: number }[];
}

function scoreOffersAcrossTerms(
  searchTerms: string[],
  dealMap: Map<string, Offer[]>,
  scoreFn: (offer: Offer, term: string) => number,
): { offer: Offer; score: number }[] {
  const scored: { offer: Offer; score: number }[] = [];
  for (const term of searchTerms) {
    for (const offer of dealMap.get(term) ?? []) {
      const score = scoreFn(offer, term);
      if (score < SCORE.VIABILITY_THRESHOLD) continue;
      scored.push({ offer, score });
    }
  }
  return scored;
}

function dedupOffersByBestScore(
  scored: { offer: Offer; score: number }[],
): { offer: Offer; score: number }[] {
  const byId = new Map<string, { offer: Offer; score: number }>();
  for (const s of scored) {
    const existing = byId.get(s.offer.id);
    if (!existing || s.score > existing.score) byId.set(s.offer.id, s);
  }
  return [...byId.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (a.offer.price ?? 999) - (b.offer.price ?? 999);
  });
}

/**
 * Find the best deal for an ingredient across all its search terms.
 * Returns the best match plus up to 3 candidates for low-confidence matches.
 */
export function findBestDeal(
  ing: { searchTerms: string[]; category: string; name: string },
  dealMap: Map<string, Offer[]>,
  preferredStores: Set<string>,
  locale?: Locale,
): DealSearchResult {
  const searchTerms = expandSearchTerms(ing.searchTerms, locale?.synonymMap);
  const ctx = buildMatchContext(preferredStores, locale);
  const scored = scoreOffersAcrossTerms(searchTerms, dealMap, (offer, term) =>
    scoreDealMatchCtx(offer, ing as Ingredient, term, ctx),
  );
  const sorted = dedupOffersByBestScore(scored);

  if (sorted.length === 0) {
    return { best: null, bestScore: 0, confidence: "none", candidates: [] };
  }

  const top = sorted[0];
  const confidence = top.score >= SCORE.CONFIDENT_THRESHOLD ? "high" : "low";
  return {
    best: top.offer,
    bestScore: top.score,
    confidence,
    candidates: sorted.slice(0, 3),
  };
}

/**
 * Calculate total basket cost for a set of recipes,
 * accounting for shared ingredients (buy once, use in multiple).
 */
export function calculateBasketCost(recipes: ScoredRecipe[]): {
  totalCost: number;
  uniqueIngredients: number;
  sharedSavings: number;
} {
  const seen = new Map<string, number>();
  let totalCost = 0;
  let sharedSavings = 0;
  for (const ing of recipes.flatMap((r) => r.ingredients)) {
    if (!ing.bestDeal) continue;
    const key = ing.name.toLowerCase();
    if (seen.has(key)) {
      sharedSavings += ing.bestDeal.price;
    } else {
      seen.set(key, ing.bestDeal.price);
      totalCost += ing.bestDeal.price;
    }
  }
  return { totalCost, uniqueIngredients: seen.size, sharedSavings };
}

// --- Dietary ingredient tagging ---

/**
 * Maps dietary exclusion keywords to ingredient name patterns.
 * Used to detect excluded ingredients beyond just proteinType.
 * E.g. "pork" catches bacon in a "vegetarian" soup.
 *
 * This is the Danish list; locales.ts has the same tags for the other countries.
 * A tag also lists products that are sold with the allergen in them, such as soy
 * sauce (wheat) and Worcestershire sauce (anchovies). When only some brands have
 * it (milk in chorizo), the product is listed: a recipe wrongly left out does less
 * harm than one that wrongly passes. Stock cubes are the exception: some contain
 * wheat, but they are not listed as gluten.
 *
 * A word matches anywhere in the name, so "mel" finds "hvedemel". With a space on
 * both sides it matches the whole word only: " soja " is soy sauce, not "sojabønner".
 */
export const INGREDIENT_TAGS: Record<string, string[]> = {
  pork: [
    "bacon",
    "chorizo",
    "salsiccia",
    "pølse",
    "wienerpølse",
    "flæsk",
    "flæskesteg",
    "brystflæsk",
    "svinekød",
    "svinekam",
    "svinekotelet",
    "grisekød",
    "grisefars",
    "svinefars",
    "mørbrad af gris",
  ],
  beef: ["oksekød", "oksemørbrad", "oksefars", "hakket okse", "oksebouillon", "oksefond"],
  lamb: ["lam", "lammekølle", "lammeculotte"],
  fish: [
    "laks",
    "fisk",
    "rødspætte",
    "torsk",
    "kuller",
    "tun",
    "sild",
    "fish sauce",
    "worcester",
    "engelsk sauce",
    "engelsk sovs",
    "karrypasta",
    "currypasta",
    "currypaste",
    "curry paste",
  ],
  shellfish: [
    "rejer",
    "hummer",
    "muslinger",
    "skalrejer",
    "østerssauce",
    "østerssovs",
    "østers sauce",
    "oyster sauce",
    "karrypasta",
    "currypasta",
    "currypaste",
    "curry paste",
  ],
  dairy: [
    "mælk",
    "fløde",
    "piskefløde",
    "smør",
    "ost",
    "parmesan",
    "mozzarella",
    "fraiche",
    "yoghurt",
    "fraîche",
    "margarin",
    "pesto",
    "persillesovs",
    "persillesauce",
    "chorizo",
    "wienerpølse",
  ],
  gluten: [
    "mel",
    "hvedemel",
    "pasta",
    "spaghetti",
    "nudler",
    "ægnudler",
    "brød",
    "rugbrød",
    "lasagne",
    "tortilla",
    "rasp",
    "spagetti",
    "sojasauce",
    "sojasovs",
    "soyasauce",
    "soyasovs",
    " soja ",
    " soya ",
    "soy sauce",
    "ketjap",
    "kecap",
    "østerssauce",
    "østerssovs",
    "østers sauce",
    "oyster sauce",
    "worcester",
    "engelsk sauce",
    "engelsk sovs",
    "persillesovs",
    "persillesauce",
  ],
  beans: [
    "bønner",
    "kidneybønner",
    "linser",
    "kikærter",
    "soja",
    "soya",
    "soy sauce",
    "ketjap",
    "kecap",
  ],
  nuts: [
    "cashewnødder",
    "mandler",
    "peanuts",
    "nødder",
    "hasselnødder",
    "pesto",
    "rosépeber",
    "rosepeber",
    "rosa peber",
  ],
  egg: ["æg", "remoulade", " nudler ", "lasagne", "pesto"],
};

type NamedIngredient = Pick<ScoredIngredient, "name">;

/** The name in lower case with a space around every word: "Soja (lys)" is " soja lys ". */
function spacedName(name: string): string {
  return ` ${name
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()} `;
}

function anyIngredientMatchesPattern(ingredients: NamedIngredient[], patterns: string[]): boolean {
  return ingredients.some((ing) => {
    const name = spacedName(ing.name);
    return patterns.some((p) => name.includes(p));
  });
}

/** Everyday words for the tags above, each with every tag it stands for. */
export const EXCLUSION_SYNONYMS = new Map([
  ["milk", ["dairy"]],
  ["lactose", ["dairy"]],
  ["nut", ["nuts"]],
  ["peanut", ["nuts"]],
  ["peanuts", ["nuts"]],
  ["shrimp", ["shellfish"]],
  ["shrimps", ["shellfish"]],
  ["prawns", ["shellfish"]],
  ["seafood", ["fish", "shellfish"]],
  ["eggs", ["egg"]],
]);

/**
 * The tags a dietary word stands for; capitals and outer spaces don't matter.
 * A word that is not a synonym comes back as its own tag, known or not.
 */
export function exclusionTagsFor(word: string): string[] {
  const plain = word.trim().toLowerCase();
  return EXCLUSION_SYNONYMS.get(plain) ?? [plain];
}

/**
 * Check if a recipe contains ingredients matching any of the excluded dietary words.
 * Returns the first matched tag, or null if no match. A recipe type such as
 * "chicken" has no ingredient names, so it never matches here; resolveExclusions
 * in exclusions.ts is what refuses words nobody knows.
 */
export function findExcludedTag(
  ingredients: NamedIngredient[],
  exclusions: string[],
  ingredientTags: Record<string, string[]> = INGREDIENT_TAGS,
): string | null {
  const matched = exclusions
    .flatMap(exclusionTagsFor)
    .find((tag) => anyIngredientMatchesPattern(ingredients, ingredientTags[tag] ?? []));
  return matched ?? null;
}
