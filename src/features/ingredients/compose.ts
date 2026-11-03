import type {
  ComposeOptions,
  ComposeResult,
  ComposedDish,
  FlavorFilter,
  IngredientId,
  Recipe,
  StapleId,
  UnlockSuggestion,
} from "./contracts";
import { INGREDIENTS, RECIPES } from "./recipes";

const INGREDIENT_ORDER = INGREDIENTS.map((item) => item.id);

/** Drop unknown ids and repeated taps so the plate always has a stable shape. */
export function normalizeSelection(ids: IngredientId[]): IngredientId[] {
  const seen = new Set<IngredientId>();
  return ids.filter((id) => {
    if (!INGREDIENT_ORDER.includes(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function stapleFits(recipe: Recipe, staple: StapleId) {
  return staple === "any" || recipe.staple === staple;
}

/**
 * Taste is derived from the existing hand-written tags instead of a second
 * field that could drift away from what the card actually shows.
 */
const FLAVOR_TEST: Record<Exclude<FlavorFilter, "any">, (recipe: Recipe) => boolean> = {
  filling: (recipe) => recipe.tags.some((tag) => tag.includes("下饭")),
  light: (recipe) => recipe.tags.some((tag) => /清淡|清爽/.test(tag)),
  quick: (recipe) => recipe.tags.some((tag) => /分钟|快手/.test(tag)),
};

function flavorFits(recipe: Recipe, flavor: FlavorFilter) {
  if (flavor === "any") return true;
  return FLAVOR_TEST[flavor](recipe);
}

function usesIngredient(recipe: Recipe, id: IngredientId) {
  return recipe.core.includes(id) || recipe.support.includes(id);
}

/** Stable tie-breaker so equal-fit dishes rotate with the plate instead of
 *  always resolving to the alphabetically first recipe id. */
function tieKey(seed: string, id: string) {
  let hash = 2166136261;
  const text = `${seed}#${id}`;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Local, deterministic combination rules.
 *
 * A dish matches only when every one of its core ingredients is on the plate.
 * Support ingredients raise affinity but never gate the result, so a two-item
 * plate can still produce a believable dish instead of an empty screen.
 * Ingredients the dish does not use cost points: picking a fifth item should
 * not promote a dish that ignores half the plate.
 */
export function composeDishes(
  selected: IngredientId[],
  staple: StapleId = "any",
  recipes: Recipe[] = RECIPES,
  options: ComposeOptions = {},
): ComposeResult {
  const picked = normalizeSelection(selected);
  const flavor = options.flavor ?? "any";
  const avoid = options.avoid ?? [];
  const eligible = recipes.filter(
    (recipe) =>
      stapleFits(recipe, staple) &&
      flavorFits(recipe, flavor) &&
      !avoid.some((id) => usesIngredient(recipe, id)),
  );
  // Filters change which dishes are eligible; they must not reshuffle ties
  // between dishes that are eligible either way.
  const seed = `${[...picked].sort().join("|")}@${staple}`;

  const dishes: ComposedDish[] = [];
  for (const recipe of eligible) {
    const matchedCore = recipe.core.filter((id) => picked.includes(id));
    if (matchedCore.length !== recipe.core.length) continue;
    const matchedSupport = recipe.support.filter((id) => picked.includes(id));
    const unused = picked.filter(
      (id) => !recipe.core.includes(id) && !recipe.support.includes(id),
    );
    const stapleBonus = staple !== "any" && recipe.staple === staple ? 4 : 0;
    const score =
      recipe.core.length * 20 +
      matchedSupport.length * 6 +
      stapleBonus +
      (unused.length === 0 ? 3 : 0) -
      unused.length * 8;
    dishes.push({ recipe, score, matchedCore, matchedSupport, unused });
  }
  dishes.sort(
    (a, b) =>
      b.score - a.score ||
      a.unused.length - b.unused.length ||
      b.matchedSupport.length - a.matchedSupport.length ||
      tieKey(seed, a.recipe.id) - tieKey(seed, b.recipe.id),
  );

  const suggestions = buildSuggestions(picked, eligible);

  if (!picked.length) {
    return {
      status: {
        state: "no-selection",
        message: "先挑一两样食材，或者点「随机来点」，再按合成看看。",
      },
      dishes: [],
      total: 0,
      suggestions: [],
    };
  }
  if (!dishes.length) {
    return {
      status: {
        state: "no-match",
        message: suggestions.length
          ? "这几样还没凑成一道菜。往下看，加一味就能解锁。"
          : "这几样还没凑成一道菜。换个组合，或者点「随机来点」抓一把。",
      },
      dishes: [],
      total: 0,
      suggestions,
    };
  }
  return {
    status: {
      state: "ok",
      message: `按你选的食材，找到 ${dishes.length} 道可以做的菜。`,
    },
    dishes,
    total: dishes.length,
    suggestions,
  };
}

/** "再加 tomato 能多做 4 道" - only for dishes that need exactly one more item. */
function buildSuggestions(
  picked: IngredientId[],
  eligible: Recipe[],
): UnlockSuggestion[] {
  if (!picked.length) return [];
  const unlocks = new Map<IngredientId, string[]>();
  for (const recipe of eligible) {
    const matchedCore = recipe.core.filter((id) => picked.includes(id));
    if (!matchedCore.length) continue;
    if (matchedCore.length === recipe.core.length) continue;
    const missing = recipe.core.filter((id) => !picked.includes(id));
    if (missing.length > 1) continue;
    const id = missing[0];
    const list = unlocks.get(id) ?? [];
    list.push(recipe.name);
    unlocks.set(id, list);
  }
  return [...unlocks.entries()]
    .map(([ingredient, list]) => ({
      ingredient,
      unlocks: list.length,
      dishes: list.slice(0, 3),
    }))
    .sort(
      (a, b) =>
        b.unlocks - a.unlocks ||
        INGREDIENT_ORDER.indexOf(a.ingredient) -
          INGREDIENT_ORDER.indexOf(b.ingredient),
    )
    .slice(0, 3);
}

/** Random helper for the "随机来点" button. Not part of the pure ranking. */
export function randomSelection(
  count = 3,
  exclude: IngredientId[] = [],
): IngredientId[] {
  const pool = INGREDIENT_ORDER.filter((id) => !exclude.includes(id));
  const picked: IngredientId[] = [];
  while (picked.length < Math.min(count, pool.length)) {
    const index = Math.floor(Math.random() * pool.length);
    picked.push(pool.splice(index, 1)[0]);
  }
  return picked;
}

export const STAPLE_OPTIONS: Array<{ id: StapleId; label: string }> = [
  { id: "any", label: "随心" },
  { id: "rice", label: "米饭" },
  { id: "noodles", label: "面条" },
];

export const FLAVOR_OPTIONS: Array<{ id: FlavorFilter; label: string }> = [
  { id: "any", label: "不限" },
  { id: "filling", label: "下饭" },
  { id: "light", label: "清淡" },
  { id: "quick", label: "快手" },
];
