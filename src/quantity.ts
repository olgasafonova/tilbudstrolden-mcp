// Quantity parsing, pack-based shopping cost and quantity aggregation.
// Split out of scoring.ts; pure helpers with no scoring logic.

import type { Offer } from "./api.js";

// --- Quantity parsing ---

export interface ParsedQuantity {
  amount: number;
  unit: string; // normalized: "g", "ml", "stk", or original if unknown
}

/** Multipliers to convert common SI/retail units to base units (g or ml). */
const UNIT_CONVERSIONS: Record<string, { base: string; factor: number }> = {
  g: { base: "g", factor: 1 },
  kg: { base: "g", factor: 1000 },
  ml: { base: "ml", factor: 1 },
  cl: { base: "ml", factor: 10 },
  dl: { base: "ml", factor: 100 },
  l: { base: "ml", factor: 1000 },
  stk: { base: "stk", factor: 1 },
};

/**
 * Parse a recipe quantity string into amount + normalized unit.
 * Returns null for unparseable quantities ("efter smag", "3 fed", etc.)
 */
export function parseQuantity(qty: string): ParsedQuantity | null {
  const trimmed = qty.trim().toLowerCase();

  // Match patterns: "500g", "500 g", "1.5 kg", "0,5 L"
  const match = trimmed.match(/^(\d+(?:[.,]\d+)?)\s*([a-zæøå]+)$/);
  if (!match) return null;

  const amount = Number.parseFloat(match[1].replace(",", "."));
  if (Number.isNaN(amount) || amount <= 0) return null;

  const rawUnit = match[2];
  const conversion = UNIT_CONVERSIONS[rawUnit];
  if (!conversion) return null;

  return { amount: amount * conversion.factor, unit: conversion.base };
}

// --- Shopping cost (whole packs) ---

export interface ShoppingCost {
  /** Quantity needed scaled for household */
  quantityNeeded: number;
  /** Normalized unit ("g", "ml", "stk") */
  unitNeeded: string;
  /** How much one pack contains (in base units) */
  packSize: number;
  /** Whole packs you must buy */
  packsNeeded: number;
  /** Sticker price per pack */
  pricePerPack: number;
  /** Total at the register: packsNeeded × pricePerPack */
  totalCost: number;
  /** Leftover quantity after cooking */
  leftover: number;
  /** Formatted unit price string from offer */
  unitPrice: string | null;
}

interface OfferPackInfo {
  packSize: number;
  baseUnit: string;
  price: number;
}

/** One recipe's need for an ingredient, and the household it is cooked for. */
export interface RecipePortion {
  /** Recipe quantity string, e.g. "500 g" */
  quantity: string;
  recipeServings: number;
  householdSize: number;
}

function servingScale(portion: RecipePortion): number {
  return portion.recipeServings > 0 ? portion.householdSize / portion.recipeServings : 1;
}

/** A portion's quantity in base units, scaled for the household. Null when unparseable. */
export function scaledQuantity(portion: RecipePortion): ParsedQuantity | null {
  const parsed = parseQuantity(portion.quantity);
  if (!parsed) return null;
  return { amount: parsed.amount * servingScale(portion), unit: parsed.unit };
}

function positivePrice(offer: Offer): number | null {
  return offer.price !== null && offer.price > 0 ? offer.price : null;
}

/** What one pack of the offer holds, in base units. Null when quantity or unit is unusable. */
function offerContents(offer: Offer): ParsedQuantity | null {
  const conversion = UNIT_CONVERSIONS[offer.unit?.toLowerCase() ?? ""];
  const quantity = offer.quantity ?? 0;
  // Written as a negated > so a NaN quantity is rejected too.
  if (!conversion || !(quantity > 0)) return null;
  return { amount: quantity * conversion.factor, unit: conversion.base };
}

/** Pack size in base units + price, or null when offer can't be normalized to a pack. */
function getOfferPackInfo(offer: Offer): OfferPackInfo | null {
  const price = positivePrice(offer);
  const contents = offerContents(offer);
  if (price === null || contents === null) return null;
  return { packSize: contents.amount, baseUnit: contents.unit, price };
}

/** The offer's pack when it is sold in the same base unit as the needed quantity. */
function comparablePack(offer: Offer, needed: ParsedQuantity | null): OfferPackInfo | null {
  const pack = needed ? getOfferPackInfo(offer) : null;
  return pack && pack.baseUnit === needed?.unit ? pack : null;
}

function buildShoppingCost(
  offer: Offer,
  pack: OfferPackInfo,
  needed: ParsedQuantity,
): ShoppingCost {
  const packsNeeded = Math.ceil(needed.amount / pack.packSize);
  return {
    quantityNeeded: Math.round(needed.amount),
    unitNeeded: needed.unit,
    packSize: Math.round(pack.packSize),
    packsNeeded,
    pricePerPack: pack.price,
    totalCost: packsNeeded * pack.price,
    leftover: Math.round(packsNeeded * pack.packSize - needed.amount),
    unitPrice: offer.pricePerUnit,
  };
}

/**
 * Compute actual ingredient cost based on unit pricing, quantity needed,
 * and household serving scale. Falls back to sticker price when unit
 * comparison isn't possible.
 */
export function computeIngredientCost(offer: Offer, portion: RecipePortion): number {
  const price = positivePrice(offer);
  if (price === null) return 0;

  const needed = scaledQuantity(portion);
  const pack = comparablePack(offer, needed);
  if (!needed || !pack) return price * servingScale(portion);

  const unitPrice = pack.price / pack.packSize;
  return Math.round(unitPrice * needed.amount * 100) / 100;
}

/**
 * Compute how many whole packs to buy and the real register cost.
 * Returns null when units can't be compared (fall back to sticker price).
 */
export function computeShoppingCost(offer: Offer, portion: RecipePortion): ShoppingCost | null {
  const needed = scaledQuantity(portion);
  const pack = comparablePack(offer, needed);
  return needed && pack ? buildShoppingCost(offer, pack, needed) : null;
}

/**
 * Compute shopping cost from a pre-computed total quantity in base units.
 * Used when quantities are aggregated across multiple recipes.
 */
export function computeShoppingCostFromTotal(
  offer: Offer,
  total: ParsedQuantity,
): ShoppingCost | null {
  if (total.amount <= 0) return null;
  const pack = comparablePack(offer, total);
  return pack ? buildShoppingCost(offer, pack, total) : null;
}

/**
 * Sum multiple recipe quantities (each scaled for household) into a total.
 * Returns null if any quantity is unparseable or units are incompatible.
 */
export function aggregateQuantities(
  contributions: Array<{
    quantity: string;
    recipeServings: number;
  }>,
  householdSize: number,
): { totalAmount: number; unit: string } | null {
  const parts = contributions.map((c) =>
    scaledQuantity({ quantity: c.quantity, recipeServings: c.recipeServings, householdSize }),
  );
  const unit = parts[0]?.unit;
  if (unit === undefined) return null;
  if (!parts.every((p): p is ParsedQuantity => p?.unit === unit)) return null;

  const amount = parts.reduce((sum, p) => sum + p.amount, 0);
  if (amount <= 0) return null;
  return { totalAmount: roundTotal({ amount, unit }), unit };
}

// Float noise from scaling (0.1 * 3 = 0.30000000000000004) must not push a
// countable total up a whole item.
const CEIL_EPSILON = 1e-9;

/**
 * Round an aggregated total to something you can buy. Countable items round up:
 * four recipes each needing 0.75 onion need 3 onions, and 1.25 lemons means
 * buying 2. Weights and volumes round to the nearest whole unit.
 */
function roundTotal(total: ParsedQuantity): number {
  return total.unit === "stk" ? Math.ceil(total.amount - CEIL_EPSILON) : Math.round(total.amount);
}

/**
 * Round one recipe's scaled share for display. Countable items keep two
 * decimals so the parts visibly add up to the total ("0.75 stk" four times is
 * 3 stk); rounding each part to a whole item showed "1 + 1 + 1 + 1 = 3".
 */
export function roundShare(share: ParsedQuantity): number {
  return share.unit === "stk" ? Math.round(share.amount * 100) / 100 : Math.round(share.amount);
}

/** Larger display units per base unit, biggest first: 1500 g shows as kg, 250 ml as dl. */
const DISPLAY_UNITS: Record<string, { from: number; label: string }[]> = {
  g: [{ from: 1000, label: "kg" }],
  ml: [
    { from: 1000, label: "L" },
    { from: 100, label: "dl" },
  ],
};

/**
 * Format a base-unit quantity for human display.
 * Converts 1500g -> "1.5 kg", 250ml -> "2.5 dl", etc.
 */
export function formatQuantity(q: ParsedQuantity): string {
  const display = DISPLAY_UNITS[q.unit]?.find((d) => q.amount >= d.from);
  if (!display) return `${q.amount} ${q.unit}`;
  return `${(q.amount / display.from).toFixed(1).replace(/\.0$/, "")} ${display.label}`;
}
