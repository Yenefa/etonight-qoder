import type { FlavorFilter, IngredientId, StapleId } from "./contracts.ts";

/** Keep this whitelist in sync with IngredientId in contracts.ts. */
export const AI_INGREDIENT_IDS = [
  "beef",
  "tomato",
  "egg",
  "noodles",
  "rice",
  "chicken",
  "potato",
  "pepper",
  "mushroom",
  "greens",
  "shrimp",
  "onion",
  "eggplant",
  "corn",
  "bacon",
  "fishball",
] as const satisfies readonly IngredientId[];

export const AI_STAPLES = ["any", "rice", "noodles"] as const satisfies readonly StapleId[];
export const AI_FLAVORS = ["any", "filling", "light", "quick"] as const satisfies readonly FlavorFilter[];
export const AI_UNSUPPORTED_CODES = ["budget", "duration", "unknown_ingredient"] as const;

export type AiUnsupportedCode = (typeof AI_UNSUPPORTED_CODES)[number];

export interface AiPreferences {
  ingredientIds: IngredientId[];
  avoidIngredientIds: IngredientId[];
  staple: StapleId;
  flavor: FlavorFilter;
}

export interface AiParseRequest {
  requestId: string;
  text: string;
}

export interface AiValidatedModelOutput extends AiPreferences {
  unsupported: AiUnsupportedCode[];
}

export interface AiParseResponse {
  ok: true;
  requestId: string;
  preferences: AiPreferences;
  unsupported: AiUnsupportedCode[];
  summary: string;
  usage: {
    remaining: number;
    dailyLimit: number;
  };
}

export const AI_UNSUPPORTED_LABELS: Record<AiUnsupportedCode, string> = {
  budget: "预算",
  duration: "烹饪时长",
  unknown_ingredient: "未知食材",
};

export type AiContractErrorCode = "INVALID_REQUEST" | "AI_INVALID_RESPONSE";

export class AiContractError extends Error {
  readonly code: AiContractErrorCode;

  constructor(code: AiContractErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "AiContractError";
    this.code = code;
  }
}

const REQUEST_KEYS = ["requestId", "text"];
const RESPONSE_KEYS = ["ok", "requestId", "preferences", "unsupported", "summary", "usage"];
const PREFERENCE_KEYS = ["ingredientIds", "avoidIngredientIds", "staple", "flavor"];
const USAGE_KEYS = ["remaining", "dailyLimit"];
const MODEL_OUTPUT_KEYS = [...PREFERENCE_KEYS, "unsupported"];
const MAX_INGREDIENT_ARRAY_LENGTH = 16;
const UNPAIRED_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?:^|[^\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export const AI_INGREDIENT_LABELS: Record<IngredientId, string> = {
  beef: "牛肉",
  tomato: "番茄",
  egg: "鸡蛋",
  noodles: "面条",
  rice: "米饭",
  chicken: "鸡肉",
  potato: "土豆",
  pepper: "青椒",
  mushroom: "香菇",
  greens: "青菜",
  shrimp: "虾仁",
  onion: "洋葱",
  eggplant: "茄子",
  corn: "玉米",
  bacon: "培根",
  fishball: "鱼丸",
};
export const AI_STAPLE_LABELS: Record<StapleId, string> = {
  any: "随心",
  rice: "米饭",
  noodles: "面条",
};
export const AI_FLAVOR_LABELS: Record<FlavorFilter, string> = {
  any: "不限",
  filling: "下饭",
  light: "清淡",
  quick: "快手",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const keys = Object.keys(value);
  return keys.length === expected.length && expected.every((key) => Object.hasOwn(value, key));
}

function isOneOf<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === "string" && allowed.some((candidate) => candidate === value);
}

function invalidRequest(): never {
  throw new AiContractError("INVALID_REQUEST", "request must contain only a URL-safe requestId and 1–200 characters of text");
}

function invalidModelOutput(): never {
  throw new AiContractError("AI_INVALID_RESPONSE", "model output does not match the preference schema");
}

function invalidResponse(): never {
  throw new AiContractError("AI_INVALID_RESPONSE", "response does not match the AI parse contract");
}

function validateIngredientIds(value: unknown): IngredientId[] {
  if (!Array.isArray(value) || value.length > MAX_INGREDIENT_ARRAY_LENGTH) invalidModelOutput();
  const ids = new Set<IngredientId>();
  for (const item of value) {
    if (!isOneOf(item, AI_INGREDIENT_IDS)) invalidModelOutput();
    ids.add(item);
  }
  return [...ids];
}

export function validateAiParseRequest(value: unknown): AiParseRequest {
  if (!isRecord(value) || !hasExactKeys(value, REQUEST_KEYS)) invalidRequest();
  const { requestId, text } = value;
  if (
    typeof requestId !== "string"
    || !/^[A-Za-z0-9_-]{16,128}$/.test(requestId)
    || typeof text !== "string"
    || UNPAIRED_SURROGATE.test(text)
  ) invalidRequest();

  const normalizedText = text.trim();
  if ([...normalizedText].length < 1 || [...normalizedText].length > 200) invalidRequest();
  return { requestId, text: normalizedText };
}

export function validateAiModelOutput(value: unknown): AiValidatedModelOutput {
  if (!isRecord(value) || !hasExactKeys(value, MODEL_OUTPUT_KEYS)) invalidModelOutput();
  const { ingredientIds, avoidIngredientIds, staple, flavor, unsupported } = value;
  if (!isOneOf(staple, AI_STAPLES) || !isOneOf(flavor, AI_FLAVORS)) invalidModelOutput();
  if (!Array.isArray(unsupported)) invalidModelOutput();

  const normalizedIngredients = validateIngredientIds(ingredientIds);
  const normalizedAvoid = validateIngredientIds(avoidIngredientIds);
  if (normalizedAvoid.some((id) => normalizedIngredients.includes(id))) invalidModelOutput();

  const normalizedUnsupported = new Set<AiUnsupportedCode>();
  for (const code of unsupported) {
    if (!isOneOf(code, AI_UNSUPPORTED_CODES)) invalidModelOutput();
    normalizedUnsupported.add(code);
  }

  return {
    ingredientIds: normalizedIngredients,
    avoidIngredientIds: normalizedAvoid,
    staple,
    flavor,
    unsupported: [...normalizedUnsupported],
  };
}

/** Build display text only from validated enums; never consume model prose. */
export function buildAiSummary(preferences: AiPreferences): string {
  const parts: string[] = [];
  if (preferences.ingredientIds.length > 0) {
    parts.push(preferences.ingredientIds.map((id) => AI_INGREDIENT_LABELS[id]).join("、"));
  }
  if (preferences.staple !== "any") parts.push(AI_STAPLE_LABELS[preferences.staple]);
  if (preferences.flavor !== "any") parts.push(AI_FLAVOR_LABELS[preferences.flavor]);
  if (preferences.avoidIngredientIds.length > 0) {
    parts.push(`不吃${preferences.avoidIngredientIds.map((id) => AI_INGREDIENT_LABELS[id]).join("、")}`);
  }
  return parts.length > 0 ? parts.join("；") : "暂无具体偏好";
}

/** Validate the HTTP envelope as well as the structured preferences it carries. */
export function validateAiParseResponse(value: unknown, expectedRequestId: string): AiParseResponse {
  if (!isRecord(value) || !hasExactKeys(value, RESPONSE_KEYS)) invalidResponse();
  const { ok, requestId, preferences, unsupported, summary, usage } = value;
  if (
    ok !== true
    || typeof requestId !== "string"
    || !/^[A-Za-z0-9_-]{16,128}$/.test(requestId)
    || requestId !== expectedRequestId
    || !isRecord(preferences)
    || !hasExactKeys(preferences, PREFERENCE_KEYS)
    || !Array.isArray(unsupported)
    || !isRecord(usage)
    || !hasExactKeys(usage, USAGE_KEYS)
  ) invalidResponse();

  const validated = validateAiModelOutput({
    ingredientIds: preferences.ingredientIds,
    avoidIngredientIds: preferences.avoidIngredientIds,
    staple: preferences.staple,
    flavor: preferences.flavor,
    unsupported,
  });
  const { remaining, dailyLimit } = usage;
  if (
    typeof remaining !== "number"
    || !Number.isSafeInteger(remaining)
    || remaining < 0
    || typeof dailyLimit !== "number"
    || !Number.isSafeInteger(dailyLimit)
    || dailyLimit < 1
    || typeof summary !== "string"
    || summary !== buildAiSummary(validated)
  ) invalidResponse();

  return {
    ok: true,
    requestId,
    preferences: {
      ingredientIds: validated.ingredientIds,
      avoidIngredientIds: validated.avoidIngredientIds,
      staple: validated.staple,
      flavor: validated.flavor,
    },
    unsupported: validated.unsupported,
    summary,
    usage: { remaining, dailyLimit },
  };
}
