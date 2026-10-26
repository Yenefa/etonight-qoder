import type { Ingredient, IngredientDishRecommendation } from "./contracts";

export const INGREDIENTS: Ingredient[] = [
  { id: "beef", label: "牛肉", emojiCode: "1f969" },
  { id: "tomato", label: "番茄", emojiCode: "1f345" },
  { id: "egg", label: "鸡蛋", emojiCode: "1f95a" },
  { id: "noodles", label: "面条", emojiCode: "1f35c" },
  { id: "chicken", label: "鸡腿", emojiCode: "1f357" },
  { id: "pepper", label: "青椒", emojiCode: "1fad1" },
  { id: "potato", label: "土豆", emojiCode: "1f954" },
  { id: "rice", label: "米饭", emojiCode: "1f35a" },
];

/** Explicit static design specimens, independent of selected ingredients. */
export const PREVIEW_DISHES: IngredientDishRecommendation[] = [
  {
    id: "preview-tomato-noodles",
    name: "番茄鸡蛋面",
    image: "/images/noodles.jpg",
    description: "酸甜开胃，暖暖一大碗。",
    matchedIngredientIds: ["tomato", "egg", "noodles"],
    restaurantIds: [],
    provenance: { kind: "preview", source: null },
  },
  {
    id: "preview-potato-rice",
    name: "土豆牛肉饭",
    image: "/images/rice.jpg",
    description: "软糯入味，很有满足感。",
    matchedIngredientIds: ["potato", "beef", "rice"],
    restaurantIds: [],
    provenance: { kind: "preview", source: null },
  },
  {
    id: "preview-pepper-chicken",
    name: "青椒鸡丁盖饭",
    image: "/images/chicken.jpg",
    description: "鲜香下饭，晚饭就要香。",
    matchedIngredientIds: ["pepper", "chicken", "rice"],
    restaurantIds: [],
    provenance: { kind: "preview", source: null },
  },
];
