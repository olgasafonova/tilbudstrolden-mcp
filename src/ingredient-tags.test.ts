/**
 * The word lists behind the dietary exclusions, checked ingredient by ingredient:
 * products that contain an allergen without having it in their name (fish in
 * Worcestershire sauce), and names that only look like one (oyster mushrooms).
 */

import { describe, expect, it } from "vitest";
import { defaultRecipes } from "./default-recipes.js";
import { type CountryCode, getLocale } from "./locales.js";
import { findExcludedTag, INGREDIENT_TAGS } from "./scoring.js";

/** Every tag an ingredient falls under, in the order of INGREDIENT_TAGS. */
function tagsOf(name: string, country: CountryCode = "DK"): string[] {
  const { ingredientTags } = getLocale(country);
  return Object.keys(ingredientTags).filter(
    (tag) => findExcludedTag([{ name }], [tag], ingredientTags) !== null,
  );
}

const builtInNames = [
  ...new Set(defaultRecipes.flatMap((r) => r.ingredients.map((i) => i.name))),
].sort();

/**
 * Every built-in ingredient that falls under a tag; any other falls under none.
 * Kokosmel, Kokosmælk and Kartoffelmel are harmless, but "mel" and "mælk" catch them.
 */
const BUILT_IN: Record<string, string[]> = {
  pork: [
    "Bacon",
    "Brystflæsk",
    "Chorizo",
    "Hakket svinekød",
    "Salsiccia",
    "Svinekam",
    "Svinekotelet",
    "Svinekød i strimler",
    "Wienerpølser",
  ],
  beef: ["Hakket oksekød", "Oksebouillon", "Oksekød", "Oksekød (i tern)", "Oksekød (mørbrad)"],
  lamb: [],
  fish: [
    "Fiskesauce",
    "Gul karrypasta",
    "Laks",
    "Laks (frossen)",
    "Rød karrypasta",
    "Rødspættefilet",
    "Worcestershiresauce",
  ],
  shellfish: ["Gul karrypasta", "Rejer", "Rød karrypasta", "Østerssauce"],
  dairy: [
    "Chorizo",
    "Creme fraiche",
    "Crème fraîche",
    "Fløde",
    "Kaffefløde",
    "Kokosmælk",
    "Margarine",
    "Mozzarella",
    "Mælk",
    "Parmesan",
    "Persillesovs",
    "Pesto",
    "Piskefløde",
    "Smør",
    "Wienerpølser",
  ],
  gluten: [
    "Brødskiver",
    "Gul karrypasta",
    "Hvedemel",
    "Kartoffelmel",
    "Ketjap manis",
    "Kokosmel",
    "Lasagneplader",
    "Lys sojasauce",
    "Mel",
    "Mørk sojasauce",
    "Nudler",
    "Pasta",
    "Persillesovs",
    "Rasp",
    "Rugbrød",
    "Rød karrypasta",
    "Sojasauce",
    "Spaghetti",
    "Tortilla wraps",
    "Worcestershiresauce",
    "Ægnudler",
    "Østerssauce",
  ],
  beans: ["Ketjap manis", "Kidneybønner", "Lys sojasauce", "Mørk sojasauce", "Sojasauce"],
  nuts: ["Cashewnødder", "Pesto", "Rosépeber"],
  egg: ["Lasagneplader", "Nudler", "Pesto", "Remoulade", "Æg", "Ægnudler"],
};

describe("the built-in ingredients", () => {
  it("covers every tag", () => {
    expect(Object.keys(BUILT_IN)).toEqual(Object.keys(INGREDIENT_TAGS));
  });

  it.each(Object.entries(BUILT_IN))("%s catches the ingredients that contain it", (tag, names) => {
    expect(builtInNames.filter((name) => tagsOf(name).includes(tag))).toEqual(names);
  });
});

type Names = Record<CountryCode, string[]>;

/** The built-in ingredients as they are called in each country, and the tags of each. */
const PRODUCTS: Array<[tags: string[], names: Names]> = [
  [
    ["fish", "gluten"],
    {
      DK: ["Worcestershiresauce", "Worcester sauce", "Engelsk sauce", "Engelsk sovs"],
      NO: ["Worcestershiresaus", "Worcestersaus"],
      SE: ["Worcestershiresås", "Worcestersås"],
      FI: ["Worcestershirekastike", "Worcester-kastike"],
    },
  ],
  [
    ["gluten", "beans"],
    {
      DK: ["Sojasauce", "Soja sauce", "Soyasauce", "Sojasovs", "Soja", "Soya, lys", "Soy sauce"],
      NO: ["Soyasaus", "Soya saus", "Sojasaus", "Soya", "Lys soya", "Soy sauce"],
      SE: ["Sojasås", "Soja", "Japansk soja", "Soja (mörk)", "Soy sauce"],
      FI: ["Soijakastike", "Soija", "Tumma soija", "Soijaa", "Soy sauce"],
    },
  ],
  [
    ["gluten", "beans"],
    {
      DK: ["Ketjap manis", "Kecap manis"],
      NO: ["Ketjap manis", "Kecap manis"],
      SE: ["Ketjap manis", "Kecap manis"],
      FI: ["Ketjap manis", "Kecap manis"],
    },
  ],
  [
    ["shellfish", "gluten"],
    {
      DK: ["Østerssauce", "Østerssovs", "Østers sauce", "Oyster sauce"],
      NO: ["Østerssaus", "Østers saus", "Oyster sauce"],
      SE: ["Oyster sauce"],
      FI: ["Osterikastike", "Oyster sauce"],
    },
  ],
  [
    ["fish"],
    {
      DK: ["Fiskesauce", "Fish sauce", "Rødspættefilet"],
      NO: ["Fiskesaus", "Fish sauce", "Rødspettefilet"],
      SE: ["Fisksås", "Fish sauce", "Rödspättafilé", "Rödspättefilé"],
      FI: ["Kalakastike", "Fish sauce", "Punakampela"],
    },
  ],
  [
    ["fish", "shellfish"],
    {
      DK: ["Rød currypaste", "Red curry paste"],
      NO: ["Rød currypaste", "Rød karripaste", "Red curry paste"],
      SE: ["Röd currypaste", "Red curry paste"],
      FI: ["Punainen currytahna", "Red curry paste"],
    },
  ],
  [
    ["dairy", "nuts", "egg"],
    {
      DK: ["Pesto", "Grøn pesto"],
      NO: ["Pesto", "Grønn pesto"],
      SE: ["Pesto", "Grön pesto"],
      FI: ["Pesto", "Vihreä pesto"],
    },
  ],
  [
    ["nuts"],
    {
      DK: ["Rosépeber", "Rosepeber", "Rosa peber"],
      NO: ["Rosépepper", "Rosepepper", "Rosa pepper"],
      SE: ["Rosépeppar", "Rosepeppar", "Rosa peppar"],
      FI: ["Rosépippuri", "Roseepippuri"],
    },
  ],
  [
    ["dairy"],
    {
      DK: ["Margarine", "Creme fraiche", "Crème fraiche", "Cremefraiche", "Crème fraîche"],
      NO: ["Margarin", "Creme fraiche", "Crème fraiche", "Crème fraîche"],
      SE: ["Margarin", "Creme fraiche", "Crème fraiche", "Crème fraîche"],
      FI: ["Margariini", "Creme fraiche", "Crème fraîche", "Parmesaani"],
    },
  ],
  [
    ["dairy", "gluten"],
    {
      DK: ["Persillesovs", "Persillesauce"],
      NO: ["Persillesaus"],
      SE: ["Persiljesås"],
      FI: ["Persiljakastike"],
    },
  ],
  [["egg"], { DK: ["Remoulade"], NO: ["Remulade"], SE: ["Remoulad"], FI: ["Remouladekastike"] }],
  [
    ["gluten", "egg"],
    {
      DK: ["Nudler", "Wok nudler", "Lasagneplader", "Friske lasagne plader"],
      NO: ["Nudler", "Wok nudler", "Lasagneplater"],
      SE: ["Nudlar", "Wok nudlar", "Lasagneplattor"],
      FI: ["Nuudelit", "Wok nuudelit", "Lasagnelevyt"],
    },
  ],
  [
    ["gluten"],
    {
      DK: ["Spagetti"],
      NO: ["Spagetti", "Strøkavring"],
      SE: ["Spagetti"],
      FI: ["Spaghetti"],
    },
  ],
  [
    ["beef"],
    {
      DK: ["Oksebouillon"],
      NO: ["Oksebuljong", "Kjøttbuljong", "Storfebuljong"],
      SE: ["Oxbuljong", "Köttbuljong"],
      FI: ["Lihaliemi", "Lihaliemikuutio", "Naudanlihaliemi"],
    },
  ],
  [
    ["beef"],
    {
      DK: ["Oksefond", "Hakket oksekød", "Oksekød (mørbrad)"],
      NO: ["Storfekjøtt", "Kvernet oksekjøtt", "Karbonadedeig"],
      SE: ["Oxfond", "Oxfilé", "Nötfärs"],
      FI: ["Naudanjauheliha", "Naudan jauheliha", "Naudan sisäfilee"],
    },
  ],
  [
    ["pork"],
    {
      DK: ["Salsiccia", "Svinekam", "Svinekotelet"],
      NO: ["Salsiccia", "Svinekam", "Svinekotelett", "Svinekoteletter"],
      SE: ["Salsiccia", "Fläskkarré", "Fläskkotlett"],
      FI: ["Salsiccia", "Sianjauheliha", "Sian jauheliha", "Porsaankyljys", "Porsaan ulkofilee"],
    },
  ],
  [
    ["pork", "dairy"],
    {
      DK: ["Chorizo", "Wienerpølser"],
      NO: ["Chorizo", "Wienerpølser"],
      SE: ["Chorizo", "Wienerkorv"],
      FI: ["Chorizo", "Nakit"],
    },
  ],
];

/** Harmless names that contain, or nearly contain, a word from the lists. */
const HARMLESS: Names = {
  DK: ["Østershatte", "Ketchup", "Karry", "Persille", "Sort peber", "Rød peberfrugt", "Tomatpuré"],
  NO: ["Østerssopp", "Ketsjup", "Karri", "Persille", "Sort pepper", "Rød paprika", "Tomatpuré"],
  SE: ["Ketchup", "Curry", "Persilja", "Svartpeppar", "Röd paprika", "Tomatpuré"],
  FI: ["Osterivinokas", "Ketsuppi", "Curry", "Persilja", "Mustapippuri", "Kookosliemi"],
};

/** Names that keep one tag and must not pick up another. */
const ONE_TAG_ONLY: Array<[CountryCode, string, string]> = [
  ["DK", "Sojabønner", "beans"],
  ["NO", "Soyabønner", "beans"],
  ["SE", "Sojabönor", "beans"],
  ["FI", "Soijapavut", "beans"],
  ["DK", "Risnudler", "gluten"],
  ["NO", "Risnudler", "gluten"],
  ["SE", "Risnudlar", "gluten"],
  ["FI", "Riisinuudelit", "gluten"],
];

describe.each(["DK", "NO", "SE", "FI"] as const)("products in %s", (country) => {
  const cases = PRODUCTS.flatMap(([tags, names]) =>
    names[country].map((name) => ({ name, tags: tags.join(" and "), expected: tags })),
  );

  it.each(cases)("$name contains $tags", ({ name, expected }) => {
    expect(tagsOf(name, country)).toEqual(expected);
  });

  it.each(HARMLESS[country])("%s is harmless", (name) => {
    expect(tagsOf(name, country)).toEqual([]);
  });
});

it.each(ONE_TAG_ONLY)("in %s, %s falls under %s only", (country, name, tag) => {
  expect(tagsOf(name, country)).toEqual([tag]);
});

// Some brands of stock cubes contain wheat and others don't. They are not in the
// gluten lists, so that soups and stews stay in a gluten-free plan. The README says so.
it.each<[CountryCode, string]>([
  ["DK", "Grøntsagsbouillon"],
  ["DK", "Hønsebouillon"],
  ["NO", "Grønnsaksbuljong"],
  ["SE", "Kycklingbuljong"],
  ["FI", "Kasvisliemikuutio"],
  ["FI", "Kanaliemi"],
])("in %s, %s does not count as gluten", (country, name) => {
  expect(tagsOf(name, country)).toEqual([]);
});

// "ost" (cheese) is inside "ostron" (oyster), so Swedish dairy catches both of these.
it("tells oyster sauce from oyster mushrooms in Swedish", () => {
  expect(tagsOf("Ostronsås", "SE")).toEqual(["shellfish", "dairy", "gluten"]);
  expect(tagsOf("Ostronskivling", "SE")).toEqual(["dairy"]);
});
