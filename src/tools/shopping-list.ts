import type { Offer } from "../api.js";
import { searchDealsBatch } from "../api.js";
import { getLocale } from "../locales.js";
import {
  aggregateQuantities,
  computeShoppingCost,
  computeShoppingCostFromTotal,
  formatQuantity,
  roundShare,
  scaledQuantity,
} from "../quantity.js";
import { expandSearchTerms, findBestDeal } from "../scoring.js";
import * as store from "../store.js";
import type { ShoppingItemOutput, ShoppingListOutput } from "./output-schemas.js";
import { daysUntilExpiry, expiryTag, resolveStoreScope } from "./shared.js";

/** Ingredient data aggregated across multiple recipes */
interface AggregatedIngredient {
  name: string;
  searchTerms: string[];
  category: string;
  contributions: Array<{
    quantity: string;
    recipeServings: number;
    recipeName: string;
  }>;
  fromRecipes: string[];
}

/** Collect and aggregate ingredients across recipes, skipping pantry items */
function mergeIntoExisting(
  existing: AggregatedIngredient,
  recipe: store.Recipe,
  ing: store.Ingredient,
): void {
  existing.fromRecipes.push(recipe.name);
  existing.contributions.push({
    quantity: ing.quantity,
    recipeServings: recipe.servings,
    recipeName: recipe.name,
  });
  for (const t of ing.searchTerms) {
    if (!existing.searchTerms.includes(t)) existing.searchTerms.push(t);
  }
}

function makeAggregated(recipe: store.Recipe, ing: store.Ingredient): AggregatedIngredient {
  return {
    name: ing.name,
    searchTerms: [...ing.searchTerms],
    category: ing.category,
    contributions: [
      {
        quantity: ing.quantity,
        recipeServings: recipe.servings,
        recipeName: recipe.name,
      },
    ],
    fromRecipes: [recipe.name],
  };
}

function collectIngredients(
  selectedRecipes: store.Recipe[],
  pantrySet: Set<string>,
): Map<string, AggregatedIngredient> {
  const allIngredients = new Map<string, AggregatedIngredient>();
  for (const recipe of selectedRecipes) {
    for (const ing of recipe.ingredients) {
      const key = ing.name.toLowerCase();
      if (pantrySet.has(key)) continue;
      const existing = allIngredients.get(key);
      if (existing) {
        mergeIntoExisting(existing, recipe, ing);
      } else {
        allIngredients.set(key, makeAggregated(recipe, ing));
      }
    }
  }
  return allIngredients;
}

function formatTotal(total: { totalAmount: number; unit: string }): string {
  return formatQuantity({ amount: total.totalAmount, unit: total.unit });
}

/** Build human-readable display quantity, aggregating across recipes */
function buildDisplayQuantity(
  ing: AggregatedIngredient,
  householdSize: number,
): { displayQty: string; aggregated: ReturnType<typeof aggregateQuantities> } {
  const aggregated = aggregateQuantities(ing.contributions, householdSize);

  let displayQty: string;
  if (ing.contributions.length > 1 && aggregated) {
    const perRecipe = ing.contributions
      .map((c) => {
        const share = scaledQuantity({ ...c, householdSize });
        if (!share) return c.quantity;
        return formatQuantity({ amount: roundShare(share), unit: share.unit });
      })
      .join(" + ");
    displayQty = `${perRecipe} = ${formatTotal(aggregated)}`;
  } else if (aggregated) {
    displayQty = formatTotal(aggregated);
  } else {
    displayQty = ing.contributions.map((c) => c.quantity).join(" + ");
  }

  return { displayQty, aggregated };
}

/** Format a single ingredient's deal match into a shopping list line */
function formatIngredientDeal(
  ing: AggregatedIngredient,
  best: Offer,
  confidence: "high" | "low",
  displayQty: string,
  aggregated: ReturnType<typeof aggregateQuantities>,
  householdSize: number,
  currencySymbol: string,
): { line: string; cost: number } {
  const storeName = best.store;
  const validTo = best.validUntil?.slice(0, 10) ?? "unknown";
  const conf = confidence === "low" ? " ⚠" : "";
  const expiry = expiryTag(best.validUntil);

  let shopping = aggregated
    ? computeShoppingCostFromTotal(best, {
        amount: aggregated.totalAmount,
        unit: aggregated.unit,
      })
    : null;
  if (!shopping) {
    shopping = computeShoppingCost(best, {
      ...ing.contributions[0],
      householdSize,
    });
  }

  if (shopping) {
    const packInfo =
      shopping.packsNeeded > 1
        ? `${shopping.packsNeeded} x ${shopping.pricePerPack} ${currencySymbol}`
        : `${shopping.pricePerPack} ${currencySymbol}`;
    const leftoverInfo =
      shopping.leftover > 0
        ? ` (${formatQuantity({ amount: shopping.leftover, unit: shopping.unitNeeded })} leftover)`
        : "";
    return {
      line: `${ing.name}: need ${displayQty} -> ${packInfo} = ${shopping.totalCost} ${currencySymbol} [${formatQuantity({ amount: shopping.packSize, unit: shopping.unitNeeded })}/pack${shopping.unitPrice ? `, ${shopping.unitPrice}` : ""}]${leftoverInfo} -- ${best.heading} @ ${storeName} until ${validTo}${expiry}${conf}`,
      cost: shopping.totalCost,
    };
  }

  return {
    line: `${ing.name} (${displayQty}): ${best.heading} - ${best.price} ${best.currency}${best.pricePerUnit ? ` (${best.pricePerUnit})` : ""} @ ${storeName} until ${validTo}${expiry}${conf}`,
    cost: best.price ?? 0,
  };
}

async function resolveDealMap(
  existingDealMap: Map<string, Offer[]> | undefined,
  ingredients: ReturnType<typeof collectIngredients>,
  locale: ReturnType<typeof getLocale>,
  dealerIds: string[],
): Promise<Map<string, Offer[]>> {
  if (existingDealMap) return existingDealMap;
  const allSearchTerms = new Set<string>();
  for (const [, ing] of ingredients) {
    for (const term of expandSearchTerms(ing.searchTerms, locale.synonymMap))
      allSearchTerms.add(term);
  }
  return searchDealsBatch({
    queries: [...allSearchTerms],
    limit: 8,
    country: locale.country,
    dealerIds,
  });
}

interface IngredientShoppingResult {
  storeName?: string;
  storeLine?: string;
  regular?: string;
  uncertain?: string;
  expiring?: string;
  cost: number;
  item: ShoppingItemOutput;
}

function uncertainAlternativesLine(
  ing: AggregatedIngredient,
  best: Offer,
  candidates: { offer: Offer; score: number }[],
): string {
  const alts = candidates
    .slice(1)
    .map((c) => `${c.offer.heading} - ${c.offer.price} ${c.offer.currency} @ ${c.offer.store}`)
    .join("; ");
  return `${ing.name}: picked "${best.heading}" but also found: ${alts}`;
}

/** Everything a single ingredient needs to be matched against deals and priced */
interface ShoppingContext {
  dealMap: Map<string, Offer[]>;
  preferredStores: Set<string>;
  locale: ReturnType<typeof getLocale>;
  householdSize: number;
}

/** The structured form of one shopping list line */
function toShoppingItem(
  ing: AggregatedIngredient,
  quantity: string,
  match: {
    confidence: ShoppingItemOutput["confidence"];
    cost: number;
    best?: Offer;
  },
): ShoppingItemOutput {
  const { best } = match;
  return {
    name: ing.name,
    category: ing.category,
    quantity,
    fromRecipes: [...ing.fromRecipes],
    confidence: match.confidence,
    cost: match.cost,
    deal: best
      ? {
          heading: best.heading,
          price: best.price,
          currency: best.currency,
          store: best.store,
          validUntil: best.validUntil ?? null,
        }
      : null,
    expiringSoon: best ? daysUntilExpiry(best.validUntil) <= 2 : false,
  };
}

function processIngredientForList(
  ing: AggregatedIngredient,
  ctx: ShoppingContext,
): IngredientShoppingResult {
  const { dealMap, preferredStores, locale, householdSize } = ctx;
  const result = findBestDeal(ing, dealMap, preferredStores, locale);
  const { displayQty, aggregated } = buildDisplayQuantity(ing, householdSize);

  if (!result.best) {
    return {
      regular: `${ing.name} (${displayQty}) [${ing.fromRecipes.join(", ")}]`,
      cost: 0,
      item: toShoppingItem(ing, displayQty, { confidence: "none", cost: 0 }),
    };
  }

  const best = result.best;
  const { line, cost } = formatIngredientDeal(
    ing,
    best,
    result.confidence as "high" | "low",
    displayQty,
    aggregated,
    householdSize,
    locale.currencySymbol,
  );

  const out: IngredientShoppingResult = {
    storeName: best.store,
    storeLine: line,
    cost,
    item: toShoppingItem(ing, displayQty, {
      confidence: result.confidence,
      cost,
      best,
    }),
  };

  if (out.item.expiringSoon) {
    const validTo = best.validUntil?.slice(0, 10) ?? "unknown";
    out.expiring = `${ing.name}: deal at ${best.store} ${expiryTag(best.validUntil).trim().toLowerCase()} (${validTo})`;
  }

  if (result.confidence === "low" && result.candidates.length > 1) {
    out.uncertain = uncertainAlternativesLine(ing, best, result.candidates);
  }

  return out;
}

/** A shopping list as human text plus the same list as structured data */
export interface ShoppingListBuild {
  text: string;
  data: ShoppingListOutput;
}

/** Build the shopping list output shared by generate_shopping_list and plan_and_shop */
export async function buildShoppingListResult(
  selectedRecipes: store.Recipe[],
  householdSize: number,
  existingDealMap?: Map<string, Offer[]>,
  excludePantry = true,
): Promise<ShoppingListBuild> {
  const pantry = excludePantry ? await store.getPantry() : [];
  const pantrySet = new Set(pantry.map((p) => p.toLowerCase()));
  const household = await store.getHousehold();
  const locale = getLocale(household.country);
  const scope = resolveStoreScope(household, locale);

  const data: ShoppingListOutput = {
    recipes: selectedRecipes.map((r) => r.name),
    householdSize,
    currency: locale.currency,
    estimatedTotal: 0,
    items: [],
    skippedPantry: findSkippedPantry(pantry, selectedRecipes),
  };

  const allIngredients = collectIngredients(selectedRecipes, pantrySet);
  if (allIngredients.size === 0) {
    return {
      text: "All ingredients are in your pantry. Nothing to buy!",
      data,
    };
  }

  const dealMap = await resolveDealMap(existingDealMap, allIngredients, locale, scope.dealerIds);
  const tally = tallyIngredients(allIngredients, {
    dealMap,
    preferredStores: scope.names,
    locale,
    householdSize,
  });

  const text = formatShoppingOutput({
    ...tally,
    selectedRecipes,
    householdSize,
    skippedPantry: data.skippedPantry,
    currencySymbol: locale.currencySymbol,
  });
  return {
    text,
    data: { ...data, estimatedTotal: Math.round(tally.grandTotal * 100) / 100, items: tally.items },
  };
}

/** Text-only form of buildShoppingListResult */
export async function buildShoppingList(
  selectedRecipes: store.Recipe[],
  householdSize: number,
  existingDealMap?: Map<string, Offer[]>,
  excludePantry = true,
): Promise<string> {
  const { text } = await buildShoppingListResult(
    selectedRecipes,
    householdSize,
    existingDealMap,
    excludePantry,
  );
  return text;
}

/** Running totals collected while matching each ingredient against the deal map */
interface ShoppingTally {
  byStore: Map<string, string[]>;
  regularPrice: string[];
  uncertainItems: string[];
  expiringWarnings: string[];
  grandTotal: number;
  items: ShoppingItemOutput[];
}

function addToTally(tally: ShoppingTally, r: IngredientShoppingResult): void {
  tally.grandTotal += r.cost;
  tally.items.push(r.item);
  if (r.expiring) tally.expiringWarnings.push(r.expiring);
  if (r.uncertain) tally.uncertainItems.push(r.uncertain);
  if (r.regular) tally.regularPrice.push(r.regular);
  if (r.storeName && r.storeLine) {
    const storeList = tally.byStore.get(r.storeName) ?? [];
    storeList.push(r.storeLine);
    tally.byStore.set(r.storeName, storeList);
  }
}

/** A copy whose lists can grow without touching the original. */
function copyIngredient(ing: AggregatedIngredient): AggregatedIngredient {
  return {
    ...ing,
    searchTerms: [...ing.searchTerms],
    contributions: [...ing.contributions],
    fromRecipes: [...ing.fromRecipes],
  };
}

function pushUnique(target: string[], items: string[]): void {
  for (const item of items) if (!target.includes(item)) target.push(item);
}

/** Fold a second ingredient that buys the same offer into the one that owns it. */
function absorbIngredient(owner: AggregatedIngredient, ing: AggregatedIngredient): void {
  owner.name = `${owner.name} + ${ing.name}`;
  owner.contributions.push(...ing.contributions);
  pushUnique(owner.fromRecipes, ing.fromRecipes);
  pushUnique(owner.searchTerms, ing.searchTerms);
}

/**
 * Merge ingredients whose best deal is the same offer. Recipes name one product
 * differently ("Kyllingebryst" in one, "Kyllingefilet" in another), and each
 * name used to be priced on its own, so a plan bought the same pack twice. The
 * merged line sums both needs and is priced once.
 */
function mergeSharedOffers(
  allIngredients: Map<string, AggregatedIngredient>,
  ctx: ShoppingContext,
): Map<string, AggregatedIngredient> {
  const byOffer = new Map<string, AggregatedIngredient>();
  const merged = new Map<string, AggregatedIngredient>();
  for (const [key, ing] of allIngredients) {
    const offerId = findBestDeal(ing, ctx.dealMap, ctx.preferredStores, ctx.locale).best?.id;
    const owner = offerId ? byOffer.get(offerId) : undefined;
    if (owner) {
      absorbIngredient(owner, ing);
      continue;
    }
    const copy = copyIngredient(ing);
    merged.set(key, copy);
    if (offerId) byOffer.set(offerId, copy);
  }
  return merged;
}

function tallyIngredients(
  allIngredients: Map<string, AggregatedIngredient>,
  ctx: ShoppingContext,
): ShoppingTally {
  const tally: ShoppingTally = {
    byStore: new Map(),
    regularPrice: [],
    uncertainItems: [],
    expiringWarnings: [],
    grandTotal: 0,
    items: [],
  };
  for (const [, ing] of mergeSharedOffers(allIngredients, ctx)) {
    addToTally(tally, processIngredientForList(ing, ctx));
  }
  return tally;
}

function bulletSection(header: string, items: string[]): string[] {
  if (items.length === 0) return [];
  const lines = [header];
  for (const item of items) lines.push(`- ${item}`);
  lines.push("");
  return lines;
}

function storeSection(storeName: string, items: string[]): string[] {
  const lines = [`## ${storeName} (${items.length} items)`];
  for (let i = 0; i < items.length; i++) {
    lines.push(`${i + 1}. ${items[i]}`);
  }
  lines.push("");
  return lines;
}

function findSkippedPantry(pantry: string[], recipes: store.Recipe[]): string[] {
  return pantry.filter((p) =>
    recipes.some((r) => r.ingredients.some((i) => i.name.toLowerCase() === p.toLowerCase())),
  );
}

/** Format the final shopping list text from categorized data */
function formatShoppingOutput(ctx: {
  selectedRecipes: store.Recipe[];
  householdSize: number;
  grandTotal: number;
  byStore: Map<string, string[]>;
  regularPrice: string[];
  uncertainItems: string[];
  expiringWarnings: string[];
  skippedPantry: string[];
  currencySymbol: string;
}): string {
  const parts: string[] = [
    `Shopping list for: ${ctx.selectedRecipes.map((r) => r.name).join(", ")} (${ctx.householdSize} people)`,
    `Estimated register total (deals only): ~${Math.round(ctx.grandTotal)} ${ctx.currencySymbol}`,
    "",
  ];

  parts.push(...bulletSection(`## ⏰ Buy first (expiring soon)`, ctx.expiringWarnings));

  for (const [storeName, items] of ctx.byStore) {
    parts.push(...storeSection(storeName, items));
  }

  parts.push(
    ...bulletSection(
      `## Buy at regular price (${ctx.regularPrice.length} items)`,
      ctx.regularPrice,
    ),
  );
  parts.push(...bulletSection(`## ⚠ Uncertain matches (verify these)`, ctx.uncertainItems));

  if (ctx.skippedPantry.length > 0) {
    parts.push(`## Skipped (in pantry): ${ctx.skippedPantry.join(", ")}`);
  }

  return parts.join("\n");
}
