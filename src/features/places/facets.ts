import type { CampusConfig, Restaurant } from "../../types";

export type CategoryFacet = {
  name: string;
  count: number;
  emoji: string;
};

function uniqueOrdered(configured: string[], present: string[]) {
  const set = new Set(present);
  return [
    ...configured.filter((name) => set.has(name)),
    ...present.filter((name) => !configured.includes(name)),
  ];
}

export function regionFacets(
  catalog: Restaurant[],
  campus: CampusConfig,
) {
  return uniqueOrdered(
    campus.regions ?? [],
    catalog.map((restaurant) => restaurant.region),
  );
}

export function categoryFacets(
  catalog: Restaurant[],
  campus: CampusConfig,
): CategoryFacet[] {
  const counts = new Map<string, number>();
  for (const restaurant of catalog) {
    counts.set(restaurant.category, (counts.get(restaurant.category) ?? 0) + 1);
  }
  const configured = (campus.categories ?? []).map((category) => ({
    name: category.name,
    emoji: category.emoji,
  }));
  const names = uniqueOrdered(
    configured.map((category) => category.name),
    [...counts.keys()],
  );
  return names.map((name) => ({
    name,
    count: counts.get(name) ?? 0,
    emoji:
      configured.find((category) => category.name === name)?.emoji ?? "🍽",
  }));
}

export function hasRealVendors(catalog: Restaurant[]) {
  return catalog.some((restaurant) => !restaurant.demo);
}
