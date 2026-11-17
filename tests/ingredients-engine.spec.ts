import { test, expect } from "@playwright/test";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  composeDishes,
  normalizeSelection,
  randomSelection,
  STAPLE_OPTIONS,
} from "../src/features/ingredients/compose";
import { INGREDIENTS, RECIPES } from "../src/features/ingredients/recipes";
import type { IngredientId } from "../src/features/ingredients/contracts";

const publicFile = (path: string) =>
  fileURLToPath(new URL(`../public${path}`, import.meta.url));

test.describe("recipe data", () => {
  test("ids and images are unique and resolvable", () => {
    const ids = new Set(RECIPES.map((recipe) => recipe.id));
    expect(ids.size).toBe(RECIPES.length);
    expect(INGREDIENTS.length).toBeGreaterThanOrEqual(14);
    expect(RECIPES.length).toBeGreaterThanOrEqual(45);
    for (const recipe of RECIPES) {
      expect(recipe.name.length).toBeGreaterThan(1);
      expect(recipe.tags.length).toBeGreaterThan(0);
      expect(recipe.description.length).toBeGreaterThan(4);
      expect(recipe.core.length).toBeGreaterThan(0);
      expect(recipe.core.length).toBeLessThanOrEqual(2);
      expect(existsSync(publicFile(recipe.image))).toBe(true);
    }
  });

  test("every ingredient is reachable and rules are well formed", () => {
    const ingredientIds = new Set(INGREDIENTS.map((item) => item.id));
    for (const recipe of RECIPES) {
      for (const id of [...recipe.core, ...recipe.support]) {
        expect(ingredientIds.has(id)).toBe(true);
      }
      for (const id of recipe.support) {
        expect(recipe.core).not.toContain(id);
      }
      expect(recipe.support.length).toBeLessThanOrEqual(2);
    }
    // Rice and noodles are staples only: keeping them out of the plate list is
    // what stops "select 面条 but lock 米饭" from being expressible.
    expect(ingredientIds.has("rice")).toBe(false);
    expect(ingredientIds.has("noodles")).toBe(false);
    for (const item of INGREDIENTS) {
      const usedInCore = RECIPES.filter((recipe) =>
        recipe.core.includes(item.id),
      );
      expect(usedInCore.length, item.id).toBeGreaterThanOrEqual(2);
    }
    for (const staple of ["rice", "noodles"] as const) {
      expect(
        RECIPES.filter((recipe) => recipe.staple === staple).length,
        staple,
      ).toBeGreaterThanOrEqual(6);
    }
  });
});

test.describe("composeDishes", () => {
  test("empty plate asks for ingredients instead of failing", () => {
    const result = composeDishes([]);
    expect(result.status.state).toBe("no-selection");
    expect(result.dishes).toHaveLength(0);
    expect(result.suggestions).toHaveLength(0);
  });

  test("tomato + egg returns every genuine match, best fit first", () => {
    const result = composeDishes(["tomato", "egg"]);
    expect(result.status.state).toBe("ok");
    expect(result.total).toBeGreaterThanOrEqual(5);
    const top = result.dishes[0];
    expect(top.matchedCore.sort()).toEqual(["egg", "tomato"]);
    expect(top.unused).toEqual([]);
    const ids = result.dishes.map((dish) => dish.recipe.id);
    expect(ids).toContain("tomato-egg-noodles");
    expect(ids).toContain("tomato-egg-rice");
    expect(ids).toContain("tomato-salad");
    expect(
      result.dishes.every((dish) => dish.matchedCore.length === dish.recipe.core.length),
    ).toBe(true);
  });

  test("a locked staple filters dishes and never returns another staple", () => {
    const result = composeDishes(["tomato", "egg", "potato"], "rice");
    expect(result.status.state).toBe("ok");
    expect(result.dishes.length).toBeGreaterThan(0);
    for (const dish of result.dishes) expect(dish.recipe.staple).toBe("rice");
    expect(result.dishes[0].score).toBeGreaterThan(0);
  });

  test("support ingredients boost ranking, stray ingredients push it down", () => {
    const withoutSupport = composeDishes(["beef", "potato"]);
    const withSupport = composeDishes(["beef", "potato", "pepper"]);
    const id = "beef-potato-rice";
    const base = withoutSupport.dishes.find((d) => d.recipe.id === id)!;
    const boosted = withSupport.dishes.find((d) => d.recipe.id === id)!;
    expect(boosted.score).toBeGreaterThan(base.score);
    expect(boosted.matchedSupport).toEqual(["pepper"]);

    const noisy = composeDishes(["tomato", "egg", "potato"]).dishes.find(
      (d) => d.recipe.id === "tomato-egg-noodles",
    )!;
    const clean = composeDishes(["tomato", "egg"]).dishes.find(
      (d) => d.recipe.id === "tomato-egg-noodles",
    )!;
    expect(noisy.score).toBeLessThan(clean.score);
    expect(noisy.unused).toEqual(["potato"]);
  });

  test("ranking is deterministic and total equals the ranked list", () => {
    const a = composeDishes(["chicken", "pepper", "egg"]);
    const b = composeDishes(["egg", "pepper", "chicken"]);
    expect(a.dishes.map((d) => d.recipe.id)).toEqual(
      b.dishes.map((d) => d.recipe.id),
    );
    expect(a.dishes).toHaveLength(a.total);
    for (let i = 1; i < a.dishes.length; i += 1) {
      expect(a.dishes[i - 1].score).toBeGreaterThanOrEqual(a.dishes[i].score);
    }
  });

  test("no match explains what to add next", () => {
    const result = composeDishes(["chicken"]);
    expect(result.status.state).toBe("no-match");
    expect(result.dishes).toHaveLength(0);
    expect(result.suggestions.length).toBeGreaterThan(0);
    const ids = result.suggestions.map((item) => item.ingredient);
    expect(ids).toContain("pepper");
    for (const item of result.suggestions) {
      expect(item.unlocks).toBeGreaterThan(0);
      expect(item.dishes.length).toBeGreaterThan(0);
    }
    const unlocked = composeDishes(["chicken", "pepper"]);
    expect(unlocked.dishes.some((dish) => dish.recipe.id === "pepper-chicken-rice")).toBe(true);
  });

  test("unknown or repeated ingredient ids are ignored", () => {
    const once = composeDishes(["tomato", "egg"]);
    const twice = composeDishes([
      "tomato",
      "tomato",
      "egg",
      "egg",
      "bogus" as IngredientId,
    ]);
    expect(twice.total).toBe(once.total);
    expect(normalizeSelection(["egg", "egg", "tomato"])).toEqual([
      "egg",
      "tomato",
    ]);
  });

  test("unknown ids from another build are dropped, not matched", () => {
    const result = composeDishes(
      ["rice", "noodles", "tomato", "egg"] as IngredientId[],
      "rice",
    );
    expect(result.dishes.length).toBeGreaterThan(0);
    for (const dish of result.dishes) {
      expect(dish.recipe.staple).toBe("rice");
      // Dropped staples must not count as "unused" leftovers either.
      expect(dish.unused).not.toContain("rice");
      expect(dish.unused).not.toContain("noodles");
    }
  });

  test("extra ingredients demote a dish that ignores them", () => {
    const clean = composeDishes(["beef", "tomato"], "noodles");
    const noisy = composeDishes(["beef", "tomato", "pepper", "potato"], "noodles");
    const cleanTop = clean.dishes[0];
    const noisySame = noisy.dishes.find((d) => d.recipe.id === cleanTop.recipe.id)!;
    expect(noisySame.score).toBeLessThan(cleanTop.score);
    expect(noisySame.unused.length).toBeGreaterThan(0);
  });

  test("randomSelection never repeats and respects the exclusion list", () => {
    for (let i = 0; i < 20; i += 1) {
      const picked = randomSelection(3, ["tomato"]);
      expect(new Set(picked).size).toBe(picked.length);
      expect(picked).toHaveLength(3);
      expect(picked).not.toContain("tomato");
      for (const id of picked) {
        expect(INGREDIENTS.some((item) => item.id === id)).toBe(true);
      }
    }
  });

  test("re-rolling the plate is not a no-op", () => {
    // randomSelection is what the dice uses; it must never return the excluded set.
    const first = randomSelection(3, []);
    const second = randomSelection(3, [first[0]]);
    expect(second).not.toContain(first[0]);
    expect(new Set(second).size).toBe(second.length);
  });

  test("staple options cover the three UI states", () => {
    expect(STAPLE_OPTIONS.map((option) => option.id)).toEqual([
      "any",
      "rice",
      "noodles",
    ]);
  });

  test("taste filter only keeps dishes whose tags claim that taste", () => {
    const result = composeDishes(["tomato", "egg"], "any", RECIPES, {
      flavor: "light",
    });
    expect(result.dishes.length).toBeGreaterThan(0);
    for (const dish of result.dishes) {
      expect(dish.recipe.tags.join(" ")).toMatch(/清淡|清爽/);
    }
    const quick = composeDishes(["tomato", "egg"], "any", RECIPES, {
      flavor: "quick",
    });
    for (const dish of quick.dishes) {
      expect(dish.recipe.tags.join(" ")).toMatch(/分钟|快手/);
    }
  });

  test("avoid drops dishes that use the ingredient in core or support", () => {
    const result = composeDishes(["tomato", "egg"], "any", RECIPES, {
      avoid: ["egg"],
    });
    expect(result.dishes.length).toBeGreaterThan(0);
    for (const dish of result.dishes) {
      expect([...dish.recipe.core, ...dish.recipe.support]).not.toContain(
        "egg",
      );
    }
    // Suggestions must never send the eater back to an avoided ingredient.
    for (const suggestion of result.suggestions) {
      expect(suggestion.ingredient).not.toBe("egg");
    }
  });

  test("avoid and taste combine without leaking excluded dishes", () => {
    const result = composeDishes(["tomato", "egg", "pepper"], "any", RECIPES, {
      flavor: "filling",
      avoid: ["pepper"],
    });
    for (const dish of result.dishes) {
      expect(dish.recipe.tags.join(" ")).toContain("下饭");
      expect([...dish.recipe.core, ...dish.recipe.support]).not.toContain(
        "pepper",
      );
    }
  });
});
