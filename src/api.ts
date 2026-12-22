// etilbudsavis.dk / Tjek API client (offers, dealers).
//
// Transport lives in http.ts and payload parsing in offer-parsing.ts; this
// module is the endpoint surface the tools call.

import { fetchJsonCached, MAX_CONCURRENT, withConcurrencyLimit } from "./http.js";
import {
  type Dealer,
  type Offer,
  parseOffer,
  type RawOffer,
  type RawOfferWithCountry,
} from "./offer-parsing.js";

export type { Dealer, Offer } from "./offer-parsing.js";

const BASE_URL = "https://api.etilbudsavis.dk/v2";

/**
 * Largest `limit` the Tjek API accepts on any list endpoint. Above it the API
 * answers 400 PAGINATION_INVALID_LIMIT.
 */
export const API_MAX_LIMIT = 100;

/** Clamp a requested page size to what the API accepts (1 to API_MAX_LIMIT). */
function apiLimit(n: number): string {
  return String(Math.min(Math.max(1, Math.floor(n)), API_MAX_LIMIT));
}

/** Which national catalogue a request applies to. Defaults to Denmark. */
export interface CountryScope {
  country?: string;
}

export interface DealSearch extends CountryScope {
  query: string;
  limit?: number;
  /**
   * Restrict the search to these dealers. Without it the API ranks offers from
   * every store in the country, so a small limit can leave a household's own
   * stores with no results at all once the caller filters to them.
   */
  dealerIds?: string[];
}

export interface BatchDealSearch extends CountryScope {
  queries: string[];
  limit?: number;
  dealerIds?: string[];
}

export interface StoreOffersQuery {
  dealerId: string;
  limit?: number;
}

// --- Country-based store filter ---

const dealerCacheByCountry = new Map<string, Set<string>>();

/** Fetch and cache dealer IDs for a country (used for DK where /dealers works). */
export async function getDealerIds(scope: CountryScope = {}): Promise<Set<string>> {
  const country = scope.country ?? "DK";
  const cached = dealerCacheByCountry.get(country);
  if (cached) return cached;
  const dealers = await listStores({ country });
  const ids = new Set(dealers.map((d) => d.id));
  dealerCacheByCountry.set(country, ids);
  return ids;
}

/** Clear the dealer cache (for testing). */
export function clearDealerCache(): void {
  dealerCacheByCountry.clear();
}

export async function searchDeals(search: DealSearch): Promise<Offer[]> {
  const country = search.country ?? "DK";
  const limit = search.limit ?? 20;

  // Request extra to compensate for filtering non-matching results, but never
  // past the API's cap: limit 34 asked for 102 and the API refused it.
  const params = new URLSearchParams({
    query: search.query,
    limit: apiLimit(limit * 3),
    country_id: country,
  });
  if (search.dealerIds?.length) params.set("dealer_ids", search.dealerIds.join(","));
  const raw = await fetchJsonCached<RawOffer[]>(`${BASE_URL}/offers/search?${params}`);

  if (country === "DK") {
    // DK: /dealers endpoint works, use allow-list for best accuracy
    const dealerIds = await getDealerIds({ country });
    return raw
      .map(parseOffer)
      .filter((o) => dealerIds.has(o.storeId))
      .slice(0, limit);
  }

  // NO/SE/FI: /dealers endpoint ignores country_id, so filter by dealer.country
  // from the raw response instead
  return raw
    .filter((o) => {
      const dc = (o as RawOfferWithCountry).dealer?.country?.id;
      return !dc || dc === country;
    })
    .map(parseOffer)
    .slice(0, limit);
}

export async function getStoreOffers(query: StoreOffersQuery): Promise<Offer[]> {
  const params = new URLSearchParams({
    dealer_id: query.dealerId,
    limit: apiLimit(query.limit ?? 50),
  });
  const raw = await fetchJsonCached<RawOffer[]>(`${BASE_URL}/offers?${params}`);
  return raw.map(parseOffer);
}

/** Hard stop per store so a misbehaving API cannot page forever. */
const MAX_OFFER_PAGES = 10;

/** Every current offer at one store, read page by page. */
async function getAllStoreOffers(dealerId: string): Promise<Offer[]> {
  const byId = new Map<string, Offer>();
  for (let page = 0; page < MAX_OFFER_PAGES; page++) {
    const params = new URLSearchParams({
      dealer_id: dealerId,
      limit: String(API_MAX_LIMIT),
      offset: String(page * API_MAX_LIMIT),
    });
    const raw = await fetchJsonCached<RawOffer[]>(`${BASE_URL}/offers?${params}`);
    const seen = byId.size;
    for (const o of raw) byId.set(o.id, parseOffer(o));
    // A short page is the last one; a page with nothing new means offset was ignored.
    if (raw.length < API_MAX_LIMIT || byId.size === seen) break;
  }
  return [...byId.values()];
}

/**
 * Match queries against the stores' own offer lists: a few requests per store,
 * where one search per query took 243 for the starter recipes. Scoring rejects
 * any offer whose heading lacks the search term, so matching on the heading here
 * loses nothing it would have used.
 */
async function matchStoreOffers(
  queries: string[],
  dealerIds: string[],
): Promise<Map<string, Offer[]>> {
  const tasks = [...new Set(dealerIds)].map((id) => () => getAllStoreOffers(id));
  const perStore = await withConcurrencyLimit(tasks, MAX_CONCURRENT);
  const offers = perStore.flat().map((offer) => ({ offer, heading: offer.heading.toLowerCase() }));
  return new Map(
    queries.map((q) => {
      const term = q.toLowerCase();
      return [q, offers.filter((o) => o.heading.includes(term)).map((o) => o.offer)];
    }),
  );
}

/**
 * Find offers for many queries at once, deduplicating queries. Returns a map of
 * query -> matching offers. With dealerIds the stores' offer lists are matched
 * locally and `limit` does not apply; without them each query is one API search.
 */
export async function searchDealsBatch(search: BatchDealSearch): Promise<Map<string, Offer[]>> {
  const unique = [...new Set(search.queries)];
  if (unique.length === 0) return new Map();
  if (search.dealerIds?.length) return matchStoreOffers(unique, search.dealerIds);

  const tasks = unique.map((q) => async () => {
    const offers = await searchDeals({
      query: q,
      limit: search.limit ?? 5,
      country: search.country,
    });
    return [q, offers] as const;
  });

  const results = await withConcurrencyLimit(tasks, MAX_CONCURRENT);
  return new Map(results);
}

/** Page size for /dealers: the most the API allows per request. */
const DEALER_PAGE_SIZE = API_MAX_LIMIT;
/** Hard stop so a misbehaving API cannot page forever (DK had 303 dealers on 26-09-2026). */
const MAX_DEALER_PAGES = 20;

export async function listStores(scope: CountryScope = {}): Promise<Dealer[]> {
  const country = scope.country ?? "DK";

  interface RawDealer {
    id: string;
    name: string;
    website: string | null;
    logo: string | null;
    country: { id: string };
  }

  // Read every page. The first page alone is a fraction of the country: in DK
  // it left out Netto, Lidl and REMA 1000, so getDealerIds' allow-list silently
  // dropped every offer from the three biggest discount chains.
  const byId = new Map<string, RawDealer>();
  for (let page = 0; page < MAX_DEALER_PAGES; page++) {
    const params = new URLSearchParams({
      country_id: country,
      limit: String(DEALER_PAGE_SIZE),
      offset: String(page * DEALER_PAGE_SIZE),
    });
    const raw = await fetchJsonCached<RawDealer[]>(`${BASE_URL}/dealers?${params}`);
    for (const d of raw) byId.set(d.id, d);
    if (raw.length < DEALER_PAGE_SIZE) break;
  }

  return [...byId.values()].map((d) => ({
    id: d.id,
    name: d.name,
    website: d.website,
    logoUrl: d.logo,
    country: d.country?.id ?? country,
  }));
}
