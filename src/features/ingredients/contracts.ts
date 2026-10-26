/** Integration seam only. No recommendation service or generation logic is wired yet. */
export type IngredientId =
  | "beef"
  | "tomato"
  | "egg"
  | "noodles"
  | "rice"
  | "chicken"
  | "potato"
  | "pepper";
export type StapleId = "any" | "rice" | "noodles";
export interface Ingredient {
  id: IngredientId;
  label: string;
  emojiCode: string;
}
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
  provenance: { kind: "preview" | "verified"; source: string | null };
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
export const INGREDIENT_FEATURE = {
  mode: "ui-preview",
  recommendationServiceConnected: false,
  proposedEndpoint: "/api/v1/ingredient-recommendations",
} as const;

// Future room integration must use verified restaurant IDs from the provider;
// preview cards are never inserted into an active double-person room.
export interface IngredientRoomContext {
  recommendationRequestId: string;
  ingredientIds: IngredientId[];
  verifiedRestaurantIds: string[];
}
