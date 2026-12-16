/**
 * Round trip through the real MCP SDK for the tools that declare an
 * outputSchema. The harness in test/mcp-harness.ts mirrors the SDK's output
 * check; this suite proves the SDK itself accepts the schemas: tools/list
 * advertises them as JSON Schema and tools/call validates structuredContent
 * against them (a mismatch would come back as an error result).
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Offer } from "../api.js";
import type { Recipe } from "../store.js";

vi.mock("../api.js", () => ({
  searchDealsBatch: vi.fn(),
  searchDeals: vi.fn(),
  getStoreOffers: vi.fn(),
  listStores: vi.fn(),
}));

vi.mock("../store.js", () => ({
  getRecipes: vi.fn(),
  getHousehold: vi.fn(),
  getPantry: vi.fn(),
}));

const api = await import("../api.js");
const store = await import("../store.js");
const { registerDealTools } = await import("./deals.js");
const { registerScoringTools } = await import("./scoring.js");
const { registerShoppingTools } = await import("./shopping.js");

function recipe(name: string, proteinType: string): Recipe {
  return {
    name,
    servings: 2,
    complexity: "quick",
    cuisineType: proteinType === "beef" ? "italian" : "asian",
    proteinType,
    ingredients: [
      {
        name: "Løg",
        quantity: "1 stk",
        searchTerms: ["løg"],
        category: "produce",
      },
    ],
  };
}

async function connectClient(): Promise<Client> {
  const server = new McpServer({ name: "test", version: "0.0.0" });
  registerDealTools(server);
  registerScoringTools(server);
  registerShoppingTools(server);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

const STRUCTURED_TOOLS = [
  "deals_this_week",
  "generate_shopping_list",
  "get_store_offers",
  "plan_and_shop",
  "score_recipes",
  "search_deals",
];

const onion: Offer = {
  id: "o1",
  heading: "Løg 1 kg",
  description: null,
  price: 10,
  prePrice: 15,
  currency: "DKK",
  quantity: 1000,
  unit: "g",
  pricePerUnit: "10.00 kr/kg",
  store: "Netto",
  storeId: "n1",
  validFrom: "2026-06-10",
  validUntil: "2026-06-30T00:00:00Z",
  imageUrl: null,
};

let client: Client;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(store.getHousehold).mockResolvedValue({
    people: [],
    defaultServings: 2,
    country: "DK",
    stores: [{ name: "Netto", dealerId: "n1", priority: 1 }],
  });
  vi.mocked(store.getPantry).mockResolvedValue([]);
  vi.mocked(store.getRecipes).mockResolvedValue([recipe("A", "beef"), recipe("B", "chicken")]);
  vi.mocked(api.searchDealsBatch).mockResolvedValue(new Map([["løg", [onion]]]));
  vi.mocked(api.searchDeals).mockResolvedValue([onion]);
  vi.mocked(api.getStoreOffers).mockResolvedValue([onion]);
  client = await connectClient();
});

describe("output schemas through the MCP SDK", () => {
  it("advertises an object outputSchema for each planning and deal listing tool", async () => {
    const { tools } = await client.listTools();
    const withSchema = tools.filter((t) => t.outputSchema).map((t) => t.name);
    expect(withSchema.sort()).toEqual(STRUCTURED_TOOLS);
    for (const tool of tools.filter((t) => t.outputSchema)) {
      expect(tool.outputSchema?.type).toBe("object");
    }
  });

  it.each([
    ["score_recipes", { optimize: true, days: 2 }],
    ["generate_shopping_list", { recipes: ["A"] }],
    ["generate_shopping_list", { recipes: ["Nope"] }],
    ["plan_and_shop", { days: 2 }],
    ["search_deals", { query: "løg" }],
    ["get_store_offers", { store: "netto" }],
    ["deals_this_week", {}],
  ])("%s %j passes the SDK's structured output validation", async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent).toBeDefined();
    expect(result.content).toEqual([expect.objectContaining({ type: "text" })]);
  });
});
