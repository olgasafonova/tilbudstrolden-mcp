import { describe, expect, it } from "vitest";
import type { Offer } from "./api.js";
import {
  buildMatchContext,
  calculateBasketCost,
  findBestDeal,
  isModifierPosition,
  SCORE,
  type ScoredRecipe,
  scoreDealMatchCtx,
} from "./scoring.js";
import type { Ingredient } from "./store.js";

// --- Test helpers ---

function makeOffer(overrides: Partial<Offer> = {}): Offer {
  return {
    id: "test-1",
    heading: "Hakket oksekød 7-10%",
    description: null,
    price: 45,
    prePrice: null,
    currency: "DKK",
    quantity: 400,
    unit: "g",
    pricePerUnit: "112.50 kr/kg",
    store: "Netto",
    storeId: "9ba51",
    validFrom: "2026-03-25",
    validUntil: "2026-04-03",
    imageUrl: null,
    ...overrides,
  };
}

function makeIngredient(overrides: Partial<Ingredient> = {}): Ingredient {
  return {
    name: "oksekød",
    quantity: "500g",
    searchTerms: ["hakket oksekød", "oksekød"],
    category: "meat",
    ...overrides,
  };
}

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

// --- scoreDealMatch ---

describe("scoreDealMatch", () => {
  it("returns 0 for null price", () => {
    const offer = makeOffer({ price: null });
    const ing = makeIngredient();
    expect(scoreDealMatchCtx(offer, ing, "oksekød", buildMatchContext(new Set()))).toBe(0);
  });

  it("returns 0 for zero price", () => {
    const offer = makeOffer({ price: 0 });
    const ing = makeIngredient();
    expect(scoreDealMatchCtx(offer, ing, "oksekød", buildMatchContext(new Set()))).toBe(0);
  });

  it("returns base score for a basic match with no preferences", () => {
    const offer = makeOffer({ heading: "Hakket oksekød" });
    const ing = makeIngredient({ category: "dairy" }); // non-meat to skip form detection
    const score = scoreDealMatchCtx(offer, ing, "oksekød", buildMatchContext(new Set()));
    expect(score).toBe(SCORE.BASE + SCORE.PARTIAL_MATCH_BONUS);
  });

  it("gives exact match bonus when heading starts with search term", () => {
    const offer = makeOffer({ heading: "oksekød 7-10%" });
    const ing = makeIngredient({ category: "dairy" });
    const score = scoreDealMatchCtx(offer, ing, "oksekød", buildMatchContext(new Set()));
    expect(score).toBe(SCORE.BASE + SCORE.EXACT_MATCH_BONUS);
  });

  it("gives preferred store bonus", () => {
    const offer = makeOffer({ store: "Netto" });
    const ing = makeIngredient({ category: "dairy" });
    const preferred = new Set(["Netto"]);
    const score = scoreDealMatchCtx(offer, ing, "oksekød", buildMatchContext(preferred));
    expect(score).toBeGreaterThan(SCORE.BASE);
  });

  it("penalizes non-preferred stores", () => {
    const offer = makeOffer({ store: "Bilka" });
    const ing = makeIngredient({ category: "dairy" });
    const preferred = new Set(["Netto"]);
    const score = scoreDealMatchCtx(offer, ing, "oksekød", buildMatchContext(preferred));
    expect(score).toBeLessThan(SCORE.BASE);
  });

  it("penalizes processed meat products", () => {
    const offer = makeOffer({ heading: "Røget laks" });
    const ing = makeIngredient({ category: "meat" });
    const score = scoreDealMatchCtx(offer, ing, "laks", buildMatchContext(new Set()));
    expect(score).toBeLessThan(SCORE.BASE);
  });

  it("bonuses raw meat indicators", () => {
    const offer = makeOffer({ heading: "Fersk hakket oksekød" });
    const ing = makeIngredient({ category: "meat" });
    const score = scoreDealMatchCtx(offer, ing, "oksekød", buildMatchContext(new Set()));
    expect(score).toBeGreaterThan(SCORE.BASE);
  });

  it("penalizes bundle uncertainty for processed bundles", () => {
    const offer = makeOffer({ heading: "Rejer, kold- eller varmrøget laks" });
    const ing = makeIngredient({ category: "meat" });
    const score = scoreDealMatchCtx(offer, ing, "laks", buildMatchContext(new Set()));
    expect(score).toBeLessThan(SCORE.VIABILITY_THRESHOLD);
  });

  it("does not apply meat processing rules to non-meat categories", () => {
    const offer = makeOffer({ heading: "Røget ost" });
    const ing = makeIngredient({ category: "dairy" });
    const score = scoreDealMatchCtx(offer, ing, "ost", buildMatchContext(new Set()));
    // Should get base + partial match, no processing penalty
    expect(score).toBe(SCORE.BASE + SCORE.PARTIAL_MATCH_BONUS);
  });

  it("penalizes modifier position (term after preposition)", () => {
    const offer = makeOffer({ heading: "Tunfilet i olivenolie" });
    const ing = makeIngredient({ category: "pantry" });
    const score = scoreDealMatchCtx(offer, ing, "olivenolie", buildMatchContext(new Set()));
    // Should get modifier penalty, well below confident threshold
    expect(score).toBeLessThan(SCORE.CONFIDENT_THRESHOLD);
  });

  it("does not penalize when term is the primary product", () => {
    const offer = makeOffer({ heading: "Olivenolie extra virgin" });
    const ing = makeIngredient({ category: "pantry" });
    const score = scoreDealMatchCtx(offer, ing, "olivenolie", buildMatchContext(new Set()));
    expect(score).toBe(SCORE.BASE + SCORE.EXACT_MATCH_BONUS);
  });

  it("penalizes when term not found at all in heading", () => {
    const offer = makeOffer({ heading: "Vaseline lotion" });
    const ing = makeIngredient({ category: "pantry" });
    const score = scoreDealMatchCtx(offer, ing, "MSG", buildMatchContext(new Set()));
    expect(score).toBe(0);
  });
});

// --- isModifierPosition ---

describe("isModifierPosition", () => {
  it("detects term after 'i'", () => {
    expect(isModifierPosition("tunfilet i olivenolie", "olivenolie")).toBe(true);
  });

  it("detects term after 'med'", () => {
    expect(isModifierPosition("pizza med hvidløg", "hvidløg")).toBe(true);
  });

  it("detects term after 'og'", () => {
    expect(isModifierPosition("ost og skinke", "skinke")).toBe(true);
  });

  it("returns false when term starts the heading", () => {
    expect(isModifierPosition("olivenolie extra virgin", "olivenolie")).toBe(false);
  });

  it("returns false when term is not after a preposition", () => {
    expect(isModifierPosition("hakket oksekød 7-10%", "oksekød")).toBe(false);
  });

  it("returns false when term not found", () => {
    expect(isModifierPosition("hakket oksekød", "laks")).toBe(false);
  });
});

// --- findBestDeal ---

describe("findBestDeal", () => {
  it("returns confidence none when no deals match", () => {
    const ing = makeIngredient();
    const dealMap = new Map<string, Offer[]>();
    const result = findBestDeal(ing, dealMap, new Set());
    expect(result.best).toBeNull();
    expect(result.confidence).toBe("none");
    expect(result.candidates).toHaveLength(0);
  });

  it("returns the best-scoring offer", () => {
    const rawOffer = makeOffer({ heading: "Fersk hakket oksekød", price: 50 });
    const processedOffer = makeOffer({
      heading: "Røget oksekød pålæg",
      price: 30,
    });
    const ing = makeIngredient({ searchTerms: ["oksekød"] });
    const dealMap = new Map([["oksekød", [rawOffer, processedOffer]]]);
    const result = findBestDeal(ing, dealMap, new Set());
    expect(result.best).toBe(rawOffer);
  });

  it("picks cheaper offer when scores tie", () => {
    const cheap = makeOffer({
      id: "cheap",
      heading: "Hakket oksekød",
      price: 30,
    });
    const expensive = makeOffer({
      id: "expensive",
      heading: "Hakket oksekød",
      price: 60,
    });
    const ing = makeIngredient({ searchTerms: ["oksekød"], category: "dairy" });
    const dealMap = new Map([["oksekød", [expensive, cheap]]]);
    const result = findBestDeal(ing, dealMap, new Set());
    expect(result.best).toBe(cheap);
  });

  it("searches across multiple search terms", () => {
    const offer = makeOffer({ heading: "Dansk lammekølle", price: 55 });
    const ing = makeIngredient({
      name: "lam",
      searchTerms: ["lammekølle", "lam"],
      category: "meat",
    });
    const dealMap = new Map<string, Offer[]>([
      ["lammekølle", [offer]],
      ["lam", []],
    ]);
    const result = findBestDeal(ing, dealMap, new Set());
    expect(result.best).toBe(offer);
  });

  it("returns high confidence for strong matches", () => {
    const offer = makeOffer({
      heading: "Hakket oksekød 7-10%",
      price: 45,
      store: "Netto",
    });
    const ing = makeIngredient({ searchTerms: ["hakket oksekød"] });
    const preferred = new Set(["Netto"]);
    const dealMap = new Map([["hakket oksekød", [offer]]]);
    const result = findBestDeal(ing, dealMap, preferred);
    expect(result.confidence).toBe("high");
  });

  it("returns low confidence for modifier matches", () => {
    const offer = makeOffer({ heading: "Tunfilet i olivenolie", price: 20 });
    const ing = makeIngredient({
      name: "olivenolie",
      searchTerms: ["olivenolie"],
      category: "pantry",
    });
    const dealMap = new Map([["olivenolie", [offer]]]);
    const result = findBestDeal(ing, dealMap, new Set());
    // Modifier match should be low confidence (if it passes viability at all)
    if (result.best) {
      expect(result.confidence).toBe("low");
    } else {
      expect(result.confidence).toBe("none");
    }
  });

  it("returns up to 3 candidates", () => {
    const offer1 = makeOffer({ id: "a", heading: "Hakket oksekød", price: 45 });
    const offer2 = makeOffer({
      id: "b",
      heading: "Oksekød i strimler",
      price: 55,
    });
    const offer3 = makeOffer({ id: "c", heading: "Fersk oksekød", price: 50 });
    const offer4 = makeOffer({ id: "d", heading: "Dansk oksekød", price: 60 });
    const ing = makeIngredient({ searchTerms: ["oksekød"], category: "dairy" });
    const dealMap = new Map([["oksekød", [offer1, offer2, offer3, offer4]]]);
    const result = findBestDeal(ing, dealMap, new Set());
    expect(result.candidates.length).toBeLessThanOrEqual(3);
  });
});

// --- calculateBasketCost ---

describe("calculateBasketCost", () => {
  it("returns zero for empty recipe list", () => {
    const result = calculateBasketCost([]);
    expect(result.totalCost).toBe(0);
    expect(result.uniqueIngredients).toBe(0);
    expect(result.sharedSavings).toBe(0);
  });

  it("sums ingredient prices", () => {
    const recipe = makeRecipe({
      ingredients: [
        {
          name: "oksekød",
          quantity: "500g",
          category: "meat",
          bestDeal: { heading: "Oksekød", price: 45, store: "Netto" },
          estimatedCost: 45,
        },
        {
          name: "tomater",
          quantity: "400g",
          category: "produce",
          bestDeal: { heading: "Tomater", price: 15, store: "Netto" },
          estimatedCost: 15,
        },
      ],
    });
    const result = calculateBasketCost([recipe]);
    expect(result.totalCost).toBe(60);
    expect(result.uniqueIngredients).toBe(2);
  });

  it("deduplicates shared ingredients across recipes", () => {
    const recipe1 = makeRecipe({
      name: "Bolognese",
      ingredients: [
        {
          name: "Oksekød",
          quantity: "500g",
          category: "meat",
          bestDeal: { heading: "Oksekød", price: 45, store: "Netto" },
          estimatedCost: 45,
        },
      ],
    });
    const recipe2 = makeRecipe({
      name: "Chili con carne",
      proteinType: "beef",
      cuisineType: "mexican",
      ingredients: [
        {
          name: "oksekød",
          quantity: "500g",
          category: "meat",
          bestDeal: { heading: "Oksekød", price: 45, store: "Netto" },
          estimatedCost: 45,
        },
      ],
    });
    const result = calculateBasketCost([recipe1, recipe2]);
    expect(result.totalCost).toBe(45); // bought once
    expect(result.sharedSavings).toBe(45); // saved on second recipe
    expect(result.uniqueIngredients).toBe(1);
  });

  it("skips ingredients with no deal", () => {
    const recipe = makeRecipe({
      ingredients: [
        {
          name: "oksekød",
          quantity: "500g",
          category: "meat",
          bestDeal: null,
          estimatedCost: 0,
        },
      ],
    });
    const result = calculateBasketCost([recipe]);
    expect(result.totalCost).toBe(0);
  });
});

// --- minced vs whole cut (bead 86e) ---

describe("findBestDeal meat form", () => {
  const offer = (id: string, heading: string): Offer => ({
    id,
    heading,
    description: null,
    price: 30,
    prePrice: null,
    currency: "DKK",
    quantity: 400,
    unit: "g",
    pricePerUnit: null,
    store: "Lidl",
    storeId: "71c90",
    validFrom: null,
    validUntil: null,
    imageUrl: null,
  });

  it("does not sell minced chicken as chicken breast", () => {
    const deals = new Map([["kylling", [offer("m", "Hakket kylling 7-10%")]]]);
    const result = findBestDeal(
      { name: "Kyllingebryst", searchTerms: ["kylling"], category: "meat" },
      deals,
      new Set(),
    );
    expect(result.best).toBeNull();
  });

  it("prefers the fillet when both are on offer", () => {
    const deals = new Map([
      ["kylling", [offer("m", "Hakket kylling 7-10%"), offer("f", "Kyllingebrystfilet")]],
    ]);
    const result = findBestDeal(
      { name: "Kyllingebryst", searchTerms: ["kylling"], category: "meat" },
      deals,
      new Set(),
    );
    expect(result.best?.id).toBe("f");
  });

  it("still matches minced beef to a minced-beef recipe", () => {
    const deals = new Map([["hakket oksekød", [offer("b", "Hakket oksekød 8-12%")]]]);
    const result = findBestDeal(
      { name: "Hakket oksekød", searchTerms: ["hakket oksekød"], category: "meat" },
      deals,
      new Set(),
    );
    expect(result.best?.id).toBe("b");
  });
});
