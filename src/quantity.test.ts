import { describe, expect, it } from "vitest";
import type { Offer } from "./api.js";
import {
  aggregateQuantities,
  computeIngredientCost,
  computeShoppingCost,
  parseQuantity,
  roundShare,
} from "./quantity.js";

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

// --- parseQuantity ---

describe("parseQuantity", () => {
  it("parses grams", () => {
    expect(parseQuantity("500 g")).toEqual({ amount: 500, unit: "g" });
  });

  it("parses grams without space", () => {
    expect(parseQuantity("500g")).toEqual({ amount: 500, unit: "g" });
  });

  it("parses kilograms and converts to grams", () => {
    expect(parseQuantity("1 kg")).toEqual({ amount: 1000, unit: "g" });
  });

  it("parses deciliters and converts to ml", () => {
    expect(parseQuantity("1 dl")).toEqual({ amount: 100, unit: "ml" });
  });

  it("parses liters and converts to ml", () => {
    expect(parseQuantity("0,5 l")).toEqual({ amount: 500, unit: "ml" });
  });

  it("parses stk", () => {
    expect(parseQuantity("2 stk")).toEqual({ amount: 2, unit: "stk" });
  });

  it("parses cl", () => {
    expect(parseQuantity("33 cl")).toEqual({ amount: 330, unit: "ml" });
  });

  it("returns null for unparseable quantities", () => {
    expect(parseQuantity("efter smag")).toBeNull();
  });

  it("returns null for unknown units", () => {
    expect(parseQuantity("3 fed")).toBeNull();
    expect(parseQuantity("2 spsk")).toBeNull();
    expect(parseQuantity("2 stængler")).toBeNull();
  });

  it("returns null for zero amount", () => {
    expect(parseQuantity("0 g")).toBeNull();
  });

  it("handles decimal with period", () => {
    expect(parseQuantity("1.5 kg")).toEqual({ amount: 1500, unit: "g" });
  });
});

// --- computeIngredientCost ---

describe("computeIngredientCost", () => {
  it("computes cost based on unit price and recipe quantity", () => {
    // Offer: 400g for 45 DKK = 112.5 kr/kg. Recipe needs 500g for 4 servings, household of 4.
    const offer = makeOffer({ price: 45, quantity: 400, unit: "g" });
    const cost = computeIngredientCost(offer, {
      quantity: "500 g",
      recipeServings: 4,
      householdSize: 4,
    });
    // 45/400 * 500 * (4/4) = 56.25
    expect(cost).toBeCloseTo(56.25, 2);
  });

  it("scales by household size vs recipe servings", () => {
    // Same offer, but household of 2 eating a recipe for 4
    const offer = makeOffer({ price: 45, quantity: 400, unit: "g" });
    const cost = computeIngredientCost(offer, {
      quantity: "500 g",
      recipeServings: 4,
      householdSize: 2,
    });
    // 45/400 * 500 * (2/4) = 28.125
    expect(cost).toBeCloseTo(28.13, 2);
  });

  it("handles kg recipe vs g offer", () => {
    // Offer: 400g for 45 DKK. Recipe: 1 kg. Household matches servings.
    const offer = makeOffer({ price: 45, quantity: 400, unit: "g" });
    const cost = computeIngredientCost(offer, {
      quantity: "1 kg",
      recipeServings: 4,
      householdSize: 4,
    });
    // 45/400 * 1000 * 1 = 112.5
    expect(cost).toBeCloseTo(112.5, 2);
  });

  it("handles dl recipe vs ml offer", () => {
    // Offer: 1000ml for 20 DKK. Recipe: 2 dl (200ml).
    const offer = makeOffer({ price: 20, quantity: 1000, unit: "ml" });
    const cost = computeIngredientCost(offer, {
      quantity: "2 dl",
      recipeServings: 4,
      householdSize: 4,
    });
    // 20/1000 * 200 * 1 = 4
    expect(cost).toBeCloseTo(4, 2);
  });

  it("falls back to sticker price * scale for unknown units", () => {
    const offer = makeOffer({ price: 25 });
    const cost = computeIngredientCost(offer, {
      quantity: "3 fed",
      recipeServings: 4,
      householdSize: 4,
    });
    // Can't parse "fed", falls back to 25 * (4/4) = 25
    expect(cost).toBe(25);
  });

  it("falls back to sticker price * scale when offer has no quantity", () => {
    const offer = makeOffer({ price: 30, quantity: null, unit: null });
    const cost = computeIngredientCost(offer, {
      quantity: "500 g",
      recipeServings: 4,
      householdSize: 2,
    });
    // 30 * (2/4) = 15
    expect(cost).toBe(15);
  });

  it("falls back when units are incompatible (g vs ml)", () => {
    const offer = makeOffer({ price: 20, quantity: 500, unit: "ml" });
    const cost = computeIngredientCost(offer, {
      quantity: "500 g",
      recipeServings: 4,
      householdSize: 4,
    });
    // Incompatible units, falls back to 20 * (4/4) = 20
    expect(cost).toBe(20);
  });

  it("returns 0 for null price", () => {
    const offer = makeOffer({ price: null });
    expect(
      computeIngredientCost(offer, { quantity: "500 g", recipeServings: 4, householdSize: 4 }),
    ).toBe(0);
  });

  it("returns 0 for zero price", () => {
    const offer = makeOffer({ price: 0 });
    expect(
      computeIngredientCost(offer, { quantity: "500 g", recipeServings: 4, householdSize: 4 }),
    ).toBe(0);
  });
});

// --- computeShoppingCost ---

describe("computeShoppingCost", () => {
  it.each([
    {
      // Need 375g (500g × 3/4), pack is 400g
      label: "computes 1 pack when quantity fits",
      pack: { price: 45, quantity: 400, unit: "g" },
      portion: { quantity: "500 g", recipeServings: 4, householdSize: 3 },
      expected: { quantityNeeded: 375, packsNeeded: 1, totalCost: 45, leftover: 25 },
    },
    {
      // Need 625g (500g × 5/4), pack is 400g → need 2
      label: "computes 2 packs when quantity exceeds 1 pack",
      pack: { price: 45, quantity: 400, unit: "g" },
      portion: { quantity: "500 g", recipeServings: 4, householdSize: 5 },
      expected: { packsNeeded: 2, totalCost: 90, leftover: 175 },
    },
    {
      // Need 750g (1kg × 3/4), pack is 400g → need 2
      label: "handles kg recipe vs g offer",
      pack: { price: 45, quantity: 400, unit: "g" },
      portion: { quantity: "1 kg", recipeServings: 4, householdSize: 3 },
      expected: { quantityNeeded: 750, packsNeeded: 2, totalCost: 90 },
    },
    {
      // Need 150ml (2dl × 3/4), pack is 1000ml → 1 pack
      label: "handles dl recipe vs ml offer",
      pack: { price: 20, quantity: 1000, unit: "ml" },
      portion: { quantity: "2 dl", recipeServings: 4, householdSize: 3 },
      expected: { quantityNeeded: 150, packsNeeded: 1, totalCost: 20, leftover: 850 },
    },
  ])("$label", ({ pack, portion, expected }) => {
    const result = computeShoppingCost(makeOffer(pack), portion);
    expect(result).not.toBeNull();
    expect(result).toMatchObject(expected);
  });

  it("returns null for unparseable quantities", () => {
    const offer = makeOffer({ price: 25 });
    expect(
      computeShoppingCost(offer, { quantity: "3 fed", recipeServings: 4, householdSize: 3 }),
    ).toBeNull();
  });

  it("returns null for incompatible units", () => {
    const offer = makeOffer({ price: 20, quantity: 500, unit: "ml" });
    expect(
      computeShoppingCost(offer, { quantity: "500 g", recipeServings: 4, householdSize: 3 }),
    ).toBeNull();
  });
});

// --- aggregateQuantities / roundShare (bead 86e) ---

describe("aggregateQuantities rounding", () => {
  it("rounds countable totals up so you can buy them", () => {
    // Two recipes for 4, household of 2: 1 + 0.5 lemon = 1.5, so buy 2.
    const result = aggregateQuantities(
      [
        { quantity: "2 stk", recipeServings: 4 },
        { quantity: "1 stk", recipeServings: 4 },
      ],
      2,
    );
    expect(result).toEqual({ totalAmount: 2, unit: "stk" });
  });

  it("does not add an item for float noise", () => {
    const result = aggregateQuantities(
      [
        { quantity: "0.1 stk", recipeServings: 1 },
        { quantity: "0.1 stk", recipeServings: 1 },
        { quantity: "0.1 stk", recipeServings: 1 },
      ],
      10,
    );
    // 0.1 * 10 * 3 is 3.0000000000000004 in floating point; still 3 onions.
    expect(result).toEqual({ totalAmount: 3, unit: "stk" });
  });

  it("keeps rounding weights to the nearest gram", () => {
    const result = aggregateQuantities([{ quantity: "250 g", recipeServings: 4 }], 3);
    expect(result).toEqual({ totalAmount: 188, unit: "g" });
  });
});

describe("roundShare", () => {
  it("keeps fractional countable shares so parts add up to the total", () => {
    expect(roundShare({ amount: 0.75, unit: "stk" })).toBe(0.75);
    expect(roundShare({ amount: 1 / 3, unit: "stk" })).toBe(0.33);
  });

  it("rounds weights and volumes to whole units", () => {
    expect(roundShare({ amount: 187.5, unit: "g" })).toBe(188);
    expect(roundShare({ amount: 12.4, unit: "ml" })).toBe(12);
  });
});
