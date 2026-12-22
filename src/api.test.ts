import { afterEach, describe, expect, it, vi } from "vitest";
import { getStoreOffers, searchDeals, searchDealsBatch } from "./api.js";
import { clearResponseCache } from "./http.js";

// Records every requested URL and answers each with an empty offer list.
function stubFetch(): string[] {
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      urls.push(url);
      return new Response("[]", { status: 200 });
    }),
  );
  return urls;
}

afterEach(() => {
  clearResponseCache();
  vi.unstubAllGlobals();
});

describe("searchDeals dealer filter", () => {
  it("asks the API for the household's stores only when dealerIds are given", async () => {
    const urls = stubFetch();
    await searchDeals({ query: "kylling", country: "SE", dealerIds: ["9ba51", "71c90"] });
    const search = new URL(urls[0]);
    expect(search.searchParams.get("dealer_ids")).toBe("9ba51,71c90");
  });

  it("searches every store when no dealerIds are given", async () => {
    const urls = stubFetch();
    await searchDeals({ query: "kylling", country: "SE" });
    expect(new URL(urls[0]).searchParams.has("dealer_ids")).toBe(false);
  });
});

describe("batch search within the household's stores", () => {
  const rawOffer = (id: string, heading: string, dealer = "n1") => ({
    id,
    heading,
    dealer_id: dealer,
    pricing: { price: 10, pre_price: null, currency: "DKK" },
  });

  /** Answer /offers from per-store lists; honours offset unless told to ignore it. */
  function stubStores(lists: Record<string, unknown[]>, { ignoreOffset = false } = {}): URL[] {
    const urls: URL[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = new URL(input);
        urls.push(url);
        const list = lists[url.searchParams.get("dealer_id") ?? ""] ?? [];
        const offset = ignoreOffset ? 0 : Number(url.searchParams.get("offset"));
        return new Response(JSON.stringify(list.slice(offset, offset + 100)), { status: 200 });
      }),
    );
    return urls;
  }

  const filler = (n: number) => Array.from({ length: n }, (_, i) => rawOffer(`f${i}`, `Vare ${i}`));

  it("reads each store's list once, however many queries there are", async () => {
    const urls = stubStores({
      n1: [rawOffer("a", "Danske LØG"), rawOffer("b", "Hakket kylling")],
      l1: [rawOffer("c", "Kyllingebryst", "l1")],
    });
    const deals = await searchDealsBatch({
      queries: ["løg", "kylling", "Kylling", "laks", "løg"],
      dealerIds: ["n1", "l1", "n1"],
    });
    expect(urls.map((u) => u.pathname)).toEqual(["/v2/offers", "/v2/offers"]);
    const ids = Object.fromEntries([...deals].map(([q, offers]) => [q, offers.map((o) => o.id)]));
    expect(ids).toEqual({ løg: ["a"], kylling: ["b", "c"], Kylling: ["b", "c"], laks: [] });
  });

  it("reads past the first 100 offers", async () => {
    const urls = stubStores({ n1: [...filler(200), rawOffer("last", "Smør")] });
    const deals = await searchDealsBatch({ queries: ["smør"], dealerIds: ["n1"] });
    expect(deals.get("smør")?.map((o) => o.id)).toEqual(["last"]);
    expect(urls).toHaveLength(3);
  });

  it("stops when a page brings nothing new", async () => {
    const urls = stubStores({ n1: filler(150) }, { ignoreOffset: true });
    await searchDealsBatch({ queries: ["vare"], dealerIds: ["n1"] });
    expect(urls).toHaveLength(2);
  });

  it("stops after 10 pages", async () => {
    const urls = stubStores({ n1: filler(2000) });
    await searchDealsBatch({ queries: ["vare"], dealerIds: ["n1"] });
    expect(urls).toHaveLength(10);
  });

  it("asks nothing the second time, or when there is nothing to look for", async () => {
    const urls = stubStores({ n1: [rawOffer("a", "Løg")] });
    await searchDealsBatch({ queries: [], dealerIds: ["n1"] });
    expect(urls).toHaveLength(0);
    await searchDealsBatch({ queries: ["løg"], dealerIds: ["n1"] });
    await searchDealsBatch({ queries: ["kylling"], dealerIds: ["n1"] });
    expect(urls).toHaveLength(1);
  });
});

describe("request page size", () => {
  const limitOf = (url: string) => new URL(url).searchParams.get("limit");

  it("overfetches three times a small search limit", async () => {
    const urls = stubFetch();
    await searchDeals({ query: "kylling", country: "SE", limit: 10 });
    expect(limitOf(urls[0])).toBe("30");
  });

  it("caps a search's overfetch at 100, the API's maximum", async () => {
    const urls = stubFetch();
    await searchDeals({ query: "kylling", country: "SE", limit: 34 });
    expect(limitOf(urls[0])).toBe("100");
  });

  it("caps every query in a batch search at 100", async () => {
    const urls = stubFetch();
    await searchDealsBatch({ queries: ["løg", "kylling"], country: "SE", limit: 50 });
    expect(urls).toHaveLength(2);
    for (const u of urls) expect(limitOf(u)).toBe("100");
  });

  it("caps a store's offer list at 100", async () => {
    const urls = stubFetch();
    await getStoreOffers({ dealerId: "71c90", limit: 250 });
    expect(limitOf(urls[0])).toBe("100");
  });

  it("never sends a limit below 1", async () => {
    const urls = stubFetch();
    await getStoreOffers({ dealerId: "71c90", limit: 0 });
    expect(limitOf(urls[0])).toBe("1");
  });
});

describe("listStores paging", () => {
  it("reads every page of dealers, not just the first 100", async () => {
    const page = (start: number, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `d${start + i}`,
        name: `Store ${start + i}`,
        website: null,
        logo: null,
        country: { id: "DK" },
      }));
    const pages = [page(0, 100), page(100, 100), page(200, 3)];
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        const offset = Number(new URL(url).searchParams.get("offset"));
        return new Response(JSON.stringify(pages[offset / 100] ?? []), { status: 200 });
      }),
    );
    const { listStores } = await import("./api.js");
    const stores = await listStores({ country: "DK" });
    expect(stores).toHaveLength(203);
    expect(stores.at(-1)?.id).toBe("d202");
    expect(urls).toHaveLength(3);
  });
});
