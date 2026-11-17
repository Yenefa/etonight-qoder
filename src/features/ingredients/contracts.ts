/** Shared contract for the ingredient-combination feature.
 *  The current implementation runs a local rule engine (see compose.ts) so the
 *  page works offline and without any server route. The recommendation port
 *  below is the seam a future server provider would implement.
 */
export type IngredientId =
  | "beef"
  | "tomato"
  | "egg"
  | "noodles"
  | "rice"
  | "chicken"
  | "potato"
  | "pepper"
  | "mushroom"
  | "greens"
  | "shrimp"
  | "onion"
  | "eggplant"
  | "corn"
  | "bacon"
  | "fishball";
export type StapleId = "any" | "rice" | "noodles";
/** What a dish is anchored on. "any" means it eats on its own (饼、凉菜、汤). */
export type RecipeStaple = "rice" | "noodles" | "any";
/** Coarse taste filter, derived from the hand-written tags on each recipe. */
export type FlavorFilter = "any" | "filling" | "light" | "quick";

export interface Ingredient {
  id: IngredientId;
  label: string;
  emojiCode: string;
}

/** One hand-written dish rule. Kept in data, never generated at runtime. */
export interface Recipe {
  id: string;
  name: string;
  image: string;
  description: string;
  staple: RecipeStaple;
  /** Every core ingredient must be on the plate for the dish to match. */
  core: IngredientId[];
  /** Optional ingredients that add affinity when present. */
  support: IngredientId[];
  tags: string[];
}

export interface ComposedDish {
  recipe: Recipe;
  score: number;
  matchedCore: IngredientId[];
  matchedSupport: IngredientId[];
  /** Selected ingredients this dish does not use. */
  unused: IngredientId[];
}

export interface ComposeStatus {
  state: "no-selection" | "no-match" | "ok";
  message: string;
}

/** Optional constraints layered on top of the plate. */
export interface ComposeOptions {
  /** Taste filter derived from recipe tags; "any" keeps everything. */
  flavor?: FlavorFilter;
  /** Ingredients the eater avoids: dishes using them in core or support drop out. */
  avoid?: IngredientId[];
}

export interface UnlockSuggestion {
  ingredient: IngredientId;
  unlocks: number;
  dishes: string[];
}

export interface ComposeResult {
  status: ComposeStatus;
  /** Ranked best-first; the page shows the first three. */
  dishes: ComposedDish[];
  total: number;
  suggestions: UnlockSuggestion[];
}

/** Future server-backed provider. Not used by the local engine. */
export interface IngredientRecommendationRequest {
  ingredientIds: IngredientId[];
  staple: StapleId;
  limit: 3;
  campusId: "zzist";
}
export interface IngredientDishRecommendation {
  id: string;
  name: string;
  image: string;
  description: string;
  matchedIngredientIds: IngredientId[];
  restaurantIds: string[];
  provenance: { kind: "local-rules" | "verified"; source: string | null };
}
export interface IngredientRecommendationResponse {
  requestId: string;
  dishes: IngredientDishRecommendation[];
  generatedAt: string | null;
}
export interface IngredientRecommendationPort {
  recommend(
    request: IngredientRecommendationRequest,
    signal?: AbortSignal,
  ): Promise<IngredientRecommendationResponse>;
}
/** The only route this feature would call once a server provider exists. */
export const PROPOSED_RECOMMENDATION_ENDPOINT =
  "/api/v1/ingredient-recommendations";

// Future room integration must use verified restaurant IDs from the provider;
// local rule results are never inserted into an active double-person room.
export interface IngredientRoomContext {
  recommendationRequestId: string;
  ingredientIds: IngredientId[];
  verifiedRestaurantIds: string[];
}
