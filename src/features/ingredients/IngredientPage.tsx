import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChefHat,
  Dice5,
  Eraser,
  Heart,
  Lightbulb,
  MapPin,
  Minus,
  Plus,
  RotateCcw,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import type {
  ComposeResult,
  ComposedDish,
  FlavorFilter,
  Ingredient,
  IngredientId,
  Recipe,
  StapleId,
} from "./contracts";
import type { CampusConfig, Restaurant, RoomTheme } from "../../types";
import { DEFAULT_CAMPUS } from "../places/campus";
import { amapSearchUrl, navigationTarget } from "../places/navigation";
import { INGREDIENTS, INGREDIENT_BY_ID, RECIPES } from "./recipes";
import AiPreferenceComposer from "./AiPreferenceComposer";
import type { AiPreferences } from "./ai-contract";
import { AI_INGREDIENT_IDS, AI_INGREDIENT_LABELS } from "./ai-contract";
import {
  composeDishes,
  FLAVOR_OPTIONS,
  randomSelection,
  STAPLE_OPTIONS,
} from "./compose";
import { DURATION, EASE_OUT, SPRING_SNAP, SPRING_SOFT, STAGGER } from "../../motion";
import "./ingredients.css";

type Props = {
  onBack: () => void;
  initialRecipeId?: string | null;
  catalog?: Restaurant[];
  campus?: CampusConfig;
  onStartRoom?: (theme: RoomTheme) => void;
};

const PAGE_SIZE = 3;
const FAVORITES_KEY = "te-ingredient-favorites";
const PLATE_KEY = "te-ingredient-plate";
const QUICK_STARTS: IngredientId[][] = [
  ["tomato", "egg"],
  ["beef", "potato"],
  ["pepper", "chicken"],
];

type Season = "spring" | "summer" | "autumn" | "winter";
const SEASON_LABEL: Record<Season, string> = {
  spring: "春",
  summer: "夏",
  autumn: "秋",
  winter: "冬",
};
const SEASONAL_STARTS: Record<Season, IngredientId[][]> = {
  spring: [
    ["greens", "egg"],
    ["shrimp", "egg"],
    ["mushroom", "chicken"],
  ],
  summer: [
    ["tomato", "egg"],
    ["corn", "tomato"],
    ["greens", "shrimp"],
  ],
  autumn: [
    ["mushroom", "chicken"],
    ["eggplant", "potato"],
    ["bacon", "potato"],
  ],
  winter: [
    ["beef", "potato"],
    ["fishball", "greens"],
    ["tomato", "beef"],
  ],
};
function currentSeason(month = new Date().getMonth()): Season {
  if (month >= 2 && month <= 4) return "spring";
  if (month >= 5 && month <= 7) return "summer";
  if (month >= 8 && month <= 10) return "autumn";
  return "winter";
}

type PlateState = {
  selected: IngredientId[];
  staple: StapleId;
  flavor: FlavorFilter;
  avoid: IngredientId[];
};

const EMPTY_PLATE: PlateState = {
  selected: [],
  staple: "any",
  flavor: "any",
  avoid: [],
};

const INGREDIENT_IDS = new Set<string>(AI_INGREDIENT_IDS);
const STAPLE_IDS = new Set<string>(["any", "rice", "noodles"]);
const FLAVOR_IDS = new Set<string>(["any", "filling", "light", "quick"]);

/** AI may return staple ids as ingredients; the manual grid still uses INGREDIENTS. */
function ingredientInfo(id: IngredientId): Ingredient {
  return INGREDIENT_BY_ID[id] ?? {
    id,
    label: AI_INGREDIENT_LABELS[id],
    emojiCode: id === "rice" ? "1f35a" : "1f35c",
  };
}

function uniqueIngredients(value: unknown): IngredientId[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<IngredientId>();
  for (const id of value) {
    if (typeof id === "string" && INGREDIENT_IDS.has(id)) {
      seen.add(id as IngredientId);
    }
  }
  return [...seen];
}

/** Restore the plate across visits; anything unrecognised falls back safely. */
function readPlate(): PlateState {
  try {
    const raw = JSON.parse(localStorage.getItem(PLATE_KEY) ?? "null");
    if (!raw || typeof raw !== "object") return EMPTY_PLATE;
    const avoid = uniqueIngredients(raw.avoid);
    const selected = uniqueIngredients(raw.selected).filter(
      (id) => !avoid.includes(id),
    );
    return {
      selected,
      avoid,
      staple:
        typeof raw.staple === "string" && STAPLE_IDS.has(raw.staple)
          ? (raw.staple as StapleId)
          : "any",
      flavor:
        typeof raw.flavor === "string" && FLAVOR_IDS.has(raw.flavor)
          ? (raw.flavor as FlavorFilter)
          : "any",
    };
  } catch {
    return EMPTY_PLATE;
  }
}

function readFavorites(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Clipboard API can be blocked in WebViews and non-secure contexts.
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    return copied;
  } catch {
    return false;
  }
}

export default function IngredientPage({
  onBack,
  initialRecipeId,
  catalog = [],
  campus = DEFAULT_CAMPUS,
  onStartRoom,
}: Props) {
  const [plateState, setPlateState] = useState<PlateState>(readPlate);
  const { selected, staple, flavor, avoid } = plateState;
  const [result, setResult] = useState<ComposeResult | null>(null);
  const [page, setPage] = useState(0);
  const [composing, setComposing] = useState(false);
  const [over, setOver] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [saved, setSaved] = useState<string[]>(readFavorites);
  const [favoritesNotice, setFavoritesNotice] = useState("");
  const [shareNotice, setShareNotice] = useState("");
  const plate = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLHeadingElement>(null);
  const shouldFocusResults = useRef(false);
  const openedSharedRecipe = useRef(false);
  const reduced = useReducedMotion();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Leaving the page mid-compose must not schedule a state update afterwards.
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  // Keep the plate, staple, taste and avoid list for the next visit.
  useEffect(() => {
    try {
      localStorage.setItem(PLATE_KEY, JSON.stringify(plateState));
    } catch {
      // A blocked storage area only costs persistence, not the page.
    }
  }, [plateState]);

  // Move keyboard users to the freshly rendered results, after the DOM commits.
  useEffect(() => {
    if (!shouldFocusResults.current || !result) return;
    shouldFocusResults.current = false;
    resultsRef.current?.focus({ preventScroll: true });
    resultsRef.current?.scrollIntoView({
      behavior: reduced ? "auto" : "smooth",
      block: "start",
    });
  }, [result, reduced]);

  // A shared recipe link opens with that dish already composed, so the recipient
  // sees the same result instead of an empty plate.
  useEffect(() => {
    if (!initialRecipeId || openedSharedRecipe.current) return;
    openedSharedRecipe.current = true;
    const recipe = RECIPES.find((item) => item.id === initialRecipeId);
    if (!recipe) return;
    const next = [...recipe.core, ...recipe.support].filter(
      (id) => INGREDIENT_BY_ID[id],
    );
    const nextStaple: StapleId = recipe.staple === "any" ? "any" : recipe.staple;
    setPlateState({
      selected: next,
      staple: nextStaple,
      flavor: "any",
      avoid: [],
    });
    setResult(composeDishes(next, nextStaple, RECIPES));
    setPage(0);
    shouldFocusResults.current = true;
  }, [initialRecipeId]);

  useEffect(() => {
    if (!shareNotice) return;
    const noticeTimer = setTimeout(() => setShareNotice(""), 3600);
    return () => clearTimeout(noticeTimer);
  }, [shareNotice]);

  const pickedIngredients = selected.map(ingredientInfo);
  const showResult = result && result.status.state !== "no-selection";
  const filtersActive = flavor !== "any" || avoid.length > 0;
  const season = currentSeason();
  const seasonalStarts = SEASONAL_STARTS[season];

  function resetResult() {
    setResult(null);
    setPage(0);
  }
  /** One atomic patch: two taps in the same frame cannot lose one another. */
  function update(patch: (prev: PlateState) => Partial<PlateState>) {
    if (timer.current) clearTimeout(timer.current);
    setComposing(false);
    setPlateState((prev) => ({ ...prev, ...patch(prev) }));
    resetResult();
  }
  function replace(next: IngredientId[], nextStaple: StapleId = staple) {
    update(() => ({ selected: next, staple: nextStaple }));
  }
  function toggle(id: IngredientId) {
    update((prev) => {
      if (prev.selected.includes(id)) {
        return { selected: prev.selected.filter((item) => item !== id) };
      }
      return {
        selected: [...prev.selected, id],
        // Picking an avoided ingredient means the eater changed their mind.
        avoid: prev.avoid.filter((item) => item !== id),
      };
    });
  }
  function add(id: IngredientId) {
    update((prev) => {
      if (prev.selected.includes(id)) return {};
      return {
        selected: [...prev.selected, id],
        avoid: prev.avoid.filter((item) => item !== id),
      };
    });
  }

  function randomize() {
    // The dice re-rolls the whole plate: it must be able to change what is on it.
    let next = randomSelection(3, []);
    if (
      selected.length === next.length &&
      [...selected].sort().join() === [...next].sort().join()
    ) {
      next = randomSelection(3, [next[0]]);
    }
    replace(next);
  }
  function toggleFavorite(id: string) {
    const next = saved.includes(id)
      ? saved.filter((item) => item !== id)
      : [...saved, id];
    try {
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
      setSaved(next);
      setFavoritesNotice("");
    } catch {
      // Storage can be blocked or full: say so instead of pretending it saved.
      setFavoritesNotice("这台设备的浏览器不让存收藏，本次先记在心里。");
    }
  }
  /** Compose keeps the previous result on screen (no teardown, no focus loss). */
  function compose(
    next: IngredientId[] = selected,
    override: {
      staple?: StapleId;
      flavor?: FlavorFilter;
      avoid?: IngredientId[];
    } = {},
    force = false,
  ) {
    if (composing && !force) return;
    if (timer.current) clearTimeout(timer.current);
    setComposing(true);
    const delay = reduced ? 0 : 260;
    const nextStaple = override.staple ?? staple;
    const nextFlavor = override.flavor ?? flavor;
    const nextAvoid = override.avoid ?? avoid;
    timer.current = setTimeout(() => {
      timer.current = null;
      setResult(
        composeDishes(next, nextStaple, RECIPES, {
          flavor: nextFlavor,
          avoid: nextAvoid,
        }),
      );
      setPage(0);
      setComposing(false);
      shouldFocusResults.current = true;
    }, delay);
  }
  function applyAiPreferences(preferences: AiPreferences) {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    setComposing(false);
    const { ingredientIds, staple: nextStaple, flavor: nextFlavor, avoidIngredientIds } = preferences;
    setPlateState({
      selected: ingredientIds,
      staple: nextStaple,
      flavor: nextFlavor,
      avoid: avoidIngredientIds,
    });
    resetResult();
    compose(
      ingredientIds,
      { staple: nextStaple, flavor: nextFlavor, avoid: avoidIngredientIds },
      true,
    );
  }

  function quickStart(ids: IngredientId[]) {
    replace(ids);
    compose(ids);
  }
  /** Favorites are actionable: rebuild the plate from the saved rule and cook. */
  function cookRecipe(recipe: Recipe) {
    const next = [...recipe.core, ...recipe.support].filter(
      (id) => INGREDIENT_BY_ID[id],
    );
    const nextStaple: StapleId = recipe.staple === "any" ? "any" : recipe.staple;
    if (timer.current) clearTimeout(timer.current);
    setComposing(false);
    setPlateState((prev) => ({
      ...prev,
      selected: next,
      staple: nextStaple,
      flavor: "any",
      avoid: [],
    }));
    resetResult();
    compose(next, { staple: nextStaple, flavor: "any", avoid: [] }, true);
  }
  async function shareRecipe(recipe: Recipe) {
    const url = new URL(location.href);
    url.search = "";
    url.searchParams.set("recipe", recipe.id);
    const link = url.toString();
    try {
      if (navigator.share) {
        await navigator.share({
          title: recipe.name,
          text: `今晚吃${recipe.name}？`,
          url: link,
        });
        setShareNotice("菜谱已经分享出去。");
        return;
      }
    } catch (error) {
      if ((error as DOMException)?.name === "AbortError") return;
    }
    const copied = await copyText(link);
    setShareNotice(
      copied
        ? "菜谱链接已复制，发给饭搭子吧。"
        : "复制失败，请手动复制地址栏里的菜谱链接。",
    );
  }
  function pickStaple(next: StapleId) {
    if (next === staple) return; // re-tapping the active chip must not reset
    replace(selected, next);
  }
  function pickFlavor(next: FlavorFilter) {
    if (next === flavor) return;
    update(() => ({ flavor: next }));
  }
  function toggleAvoid(id: IngredientId) {
    update((prev) => {
      const excluded = prev.avoid.includes(id);
      return {
        avoid: excluded
          ? prev.avoid.filter((item) => item !== id)
          : [...prev.avoid, id],
        // A dish cannot honour "不吃 X" while X sits on the plate.
        selected: excluded
          ? prev.selected
          : prev.selected.filter((item) => item !== id),
      };
    });
  }
  function addAndCompose(id: IngredientId) {
    const next = selected.includes(id) ? selected : [...selected, id];
    replace(next);
    compose(next);
  }
  function removeAndCompose(id: IngredientId) {
    const next = selected.filter((item) => item !== id);
    replace(next);
    compose(next);
  }
  function clearFilters() {
    update(() => ({ flavor: "any", avoid: [] }));
  }

  const savedDishes = Object.fromEntries(RECIPES.map((recipe) => [recipe.id, recipe]));
  const mySaved = saved.filter((id) => savedDishes[id]);

  const dishes = result?.dishes ?? [];
  const visible = dishes.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
  const hasMore = dishes.length > (page + 1) * PAGE_SIZE;
  const remaining = Math.max(0, dishes.length - (page + 1) * PAGE_SIZE);
  // Ingredients on the plate that no matched dish actually uses.
  const idle =
    result?.status.state === "ok"
      ? selected.filter(
          (id) =>
            !result.dishes.some(
              (dish) =>
                dish.recipe.core.includes(id) ||
                dish.recipe.support.includes(id),
            ),
        )
      : [];

  return (
    <div className="ingredients-screen">
      <header className="ingredients-header">
        <button className="icon-button" aria-label="返回首页" onClick={onBack}>
          <ArrowLeft size={23} />
        </button>
        <span>一人食，也有好灵感</span>
        <button
          className={`icon-button filter-toggle ${filtersActive ? "active" : ""}`}
          aria-label="口味与忌口"
          aria-expanded={filtersOpen}
          aria-controls="ingredient-filters"
          onClick={() => setFiltersOpen((value) => !value)}
        >
          <SlidersHorizontal size={19} />
          {filtersActive && <i aria-hidden="true" />}
        </button>
      </header>
      <main className="ingredients-main">
        <AnimatePresence initial={false}>
          {filtersOpen && (
            <motion.section
              id="ingredient-filters"
              className="filter-panel"
              initial={reduced ? false : { height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={reduced ? undefined : { height: 0, opacity: 0 }}
              transition={{ duration: DURATION.base, ease: EASE_OUT }}
              aria-label="口味与忌口"
            >
              <div className="filter-panel-inner">
                <div className="filter-row">
                  <span className="filter-label" id="flavor-label">
                    口味
                  </span>
                  <div
                    className="filter-segment"
                    role="group"
                    aria-labelledby="flavor-label"
                  >
                    {FLAVOR_OPTIONS.map((option) => (
                      <button
                        key={option.id}
                        className={flavor === option.id ? "active" : ""}
                        aria-pressed={flavor === option.id}
                        onClick={() => pickFlavor(option.id)}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="filter-row">
                  <span className="filter-label" id="avoid-label">
                    忌口
                  </span>
                  <div
                    className="avoid-chips"
                    role="group"
                    aria-labelledby="avoid-label"
                  >
                    {INGREDIENTS.map((ingredient) => {
                      const on = avoid.includes(ingredient.id);
                      return (
                        <button
                          key={ingredient.id}
                          className={on ? "avoiding" : ""}
                          aria-pressed={on}
                          aria-label={`${on ? "取消忌口" : "忌口"}${ingredient.label}`}
                          onClick={() => toggleAvoid(ingredient.id)}
                        >
                          {ingredient.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            </motion.section>
          )}
        </AnimatePresence>
        <section className="ingredients-intro">
          <span className="eyebrow">A LITTLE MIX, A LITTLE MAGIC</span>
          <h1>
            合成一下，看看吃啥
            <Sparkles size={22} />
          </h1>
          <p>把喜欢的食材，放进今天的小期待。</p>
        </section>

        <AiPreferenceComposer onApply={applyAiPreferences} />

        <section className="ingredient-lab" aria-label="选择食材">
          <div
            className={`mix-plate ${over ? "drop-over" : ""} ${selected.length ? "has-ingredients" : ""} ${composing ? "is-composing" : ""}`}
            ref={plate}
          >
            <div className="plate-inner">
              {!selected.length && (
                <motion.div
                  key="empty"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: DURATION.fast }}
                  className="plate-placeholder"
                >
                  <ChefHat size={36} strokeWidth={1.6} />
                  <b>把喜欢的放进来</b>
                  <span>
                    拖拽或轻点食材
                    <br />
                    给晚饭加一点灵感
                  </span>
                </motion.div>
              )}
              {selected.length > 0 && (
                <div className="plate-selection">
                  <div className={`plate-items count-${selected.length}`}>
                    {pickedIngredients.map((item) => (
                      <motion.button
                        key={item.id}
                        layout={!reduced}
                        className="plated-item"
                        aria-label={`把${item.label}拿出餐盘`}
                        onClick={() => toggle(item.id)}
                      >
                        <motion.img
                          layoutId={reduced ? undefined : `ing-${item.id}`}
                          transition={SPRING_SNAP}
                          src={`/emoji/${item.emojiCode}.svg`}
                          alt=""
                        />
                        <span aria-hidden="true">
                          <X size={8} />
                        </span>
                      </motion.button>
                    ))}
                  </div>
                  <motion.b
                    initial={reduced ? false : { opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: DURATION.fast, delay: 0.08 }}
                  >
                    今天想吃这 {selected.length} 样
                  </motion.b>
                  <motion.span
                    initial={reduced ? false : { opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: DURATION.fast, delay: 0.08 }}
                  >
                    点一下，可以拿出餐盘
                  </motion.span>
                </div>
              )}
            </div>
            <span className="plate-sparkle one" aria-hidden="true">
              ✦
            </span>
            <span className="plate-sparkle two" aria-hidden="true">
              ✧
            </span>
          </div>
          <div className="ingredient-grid" role="group" aria-label="可选食材">
            {INGREDIENTS.map((ingredient, i) => (
              <IngredientButton
                key={ingredient.id}
                ingredient={ingredient}
                index={i}
                selected={selected.includes(ingredient.id)}
                onToggle={() => toggle(ingredient.id)}
                onDrop={() => add(ingredient.id)}
                onOver={setOver}
                plate={plate}
              />
            ))}
          </div>
        </section>

        <div className="ingredient-controls">
          <div className="staple-selector">
            <img src="/emoji/1f35a.svg" alt="" />
            <span className="staple-label" id="staple-label">
              主食
            </span>
            <div
              className="staple-segment"
              role="group"
              aria-labelledby="staple-label"
            >
              {STAPLE_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  className={staple === option.id ? "active" : ""}
                  aria-pressed={staple === option.id}
                  onClick={() => pickStaple(option.id)}
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <div className="quick-actions">
            <button className="random-preview" onClick={randomize}>
              <Dice5 size={18} />
              随机来点
            </button>
            <button
              className="clear-plate"
              onClick={() => replace([])}
              disabled={!selected.length}
            >
              <Eraser size={17} />
              清空
            </button>
          </div>
        </div>

        {filtersActive && (
          <div className="active-filters" aria-label="已启用的筛选">
            <span>筛选中</span>
            {flavor !== "any" && (
              <b>{FLAVOR_OPTIONS.find((option) => option.id === flavor)?.label}</b>
            )}
            {avoid.map((id) => (
              <b key={id}>忌{ingredientInfo(id).label}</b>
            ))}
            <button onClick={clearFilters}>清除</button>
          </div>
        )}

        <p
          className={`compose-status ${result && !composing ? "sr-only" : ""}`}
          role="status"
          aria-live="polite"
        >
          {composing
            ? "正在按你选的食材合成。"
            : (result?.status.message ??
              (selected.length
                ? `已放好 ${selected.length} 样，按「合成这盘看看」试试。`
                : "先挑一两样食材，或者点「随机来点」。"))}
        </p>

        <motion.button
          className="primary full synthesize-preview"
          onClick={() => compose()}
          disabled={!selected.length || composing}
          whileTap={
            reduced || composing || !selected.length ? undefined : { scale: 0.985 }
          }
        >
          {composing ? (
            <>
              <Sparkles size={18} />
              正在合成…
            </>
          ) : (
            <>
              <Sparkles size={18} />
              合成这盘看看
              <ArrowRight size={18} />
            </>
          )}
        </motion.button>

        {favoritesNotice && (
          <p className="favorites-notice" role="status">
            {favoritesNotice}
          </p>
        )}
        {shareNotice && (
          <p className="favorites-notice" role="status">
            {shareNotice}
          </p>
        )}

        {!result && (
          <>
            <section className="quick-starts" aria-label="试试这样搭">
              <div className="quick-starts-heading">
                <Lightbulb size={15} aria-hidden="true" />
                <span>没头绪？试试这样搭</span>
              </div>
              <div className="quick-start-list">
                {QUICK_STARTS.map((ids) => (
                  <button key={ids.join("-")} onClick={() => quickStart(ids)}>
                    <span className="quick-start-art" aria-hidden="true">
                      {ids.map((id) => (
                        <img
                          key={id}
                          src={`/emoji/${INGREDIENT_BY_ID[id].emojiCode}.svg`}
                          alt=""
                        />
                      ))}
                    </span>
                    <span className="quick-start-label">
                      {ids.map((id) => INGREDIENT_BY_ID[id].label).join(" + ")}
                    </span>
                  </button>
                ))}
              </div>
            </section>
            <section
              className="quick-starts seasonal-starts"
              aria-label={`当季灵感 · ${SEASON_LABEL[season]}`}
            >
              <div className="quick-starts-heading">
                <Sparkles size={15} aria-hidden="true" />
                <span>当季灵感 · {SEASON_LABEL[season]}</span>
                <b className="season-badge">应季食材</b>
              </div>
              <div className="quick-start-list">
                {seasonalStarts.map((ids) => (
                  <button key={ids.join("-")} onClick={() => quickStart(ids)}>
                    <span className="quick-start-art" aria-hidden="true">
                      {ids.map((id) => (
                        <img
                          key={id}
                          src={`/emoji/${INGREDIENT_BY_ID[id].emojiCode}.svg`}
                          alt=""
                        />
                      ))}
                    </span>
                    <span className="quick-start-label">
                      {ids.map((id) => INGREDIENT_BY_ID[id].label).join(" + ")}
                    </span>
                  </button>
                ))}
              </div>
            </section>
          </>
        )}

        {showResult && result.status.state === "ok" && (
          <section
            className="compose-results"
            aria-label="合成结果"
            aria-busy={composing}
          >
            <div className="recipe-preview-heading">
              <span className="little-ray" aria-hidden="true">
                〟
              </span>
              <h2 ref={resultsRef} tabIndex={-1}>
                按这盘，可以做{" "}
                <motion.b
                  key={result.total}
                  initial={reduced ? false : { scale: 0.6, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={SPRING_SNAP}
                  style={{ display: "inline-block" }}
                >
                  {result.total}
                </motion.b>{" "}
                道
              </h2>
              <Sparkles size={18} aria-hidden="true" />
            </div>
            <details className="results-note">
              <summary>排序依据</summary>
              <p>
                主料每样 +20，辅料 +6，主食一致 +4；用不上的食材每样 −8。
                同分时先看谁用得更干净，再按当前餐盘换一个稳定顺序。
              </p>
            </details>
            <div className="dish-list">
              {visible.map((dish, index) => (
                <motion.div
                  key={dish.recipe.id}
                  initial={
                    reduced ? false : { opacity: 0, y: 14, scale: 0.97 }
                  }
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  transition={{
                    ...SPRING_SOFT,
                    delay: reduced ? 0 : index * STAGGER,
                  }}
                >
                  {index === 0 && page === 0 ? (
                    <FeaturedDish
                      dish={dish}
                      saved={saved.includes(dish.recipe.id)}
                      onFavorite={() => toggleFavorite(dish.recipe.id)}
                      onShare={() => void shareRecipe(dish.recipe)}
                      extras={
                        <DishVendors
                          recipe={dish.recipe}
                          catalog={catalog}
                          campus={campus}
                          onStartRoom={onStartRoom}
                        />
                      }
                    />
                  ) : (
                    <CompactDish
                      dish={dish}
                      saved={saved.includes(dish.recipe.id)}
                      onFavorite={() => toggleFavorite(dish.recipe.id)}
                      onShare={() => void shareRecipe(dish.recipe)}
                    />
                  )}
                </motion.div>
              ))}
            </div>
            {(idle.length > 0 || result.suggestions.length > 0) && (
              <div className="adjust-row">
                <span className="adjust-heading">还能怎么调</span>
                <div className="adjust-list">
                  {idle.map((id) => (
                    <button
                      key={id}
                      className="adjust-trim"
                      onClick={() => removeAndCompose(id)}
                    >
                      <Minus size={13} aria-hidden="true" />
                      去掉 {INGREDIENT_BY_ID[id].label}
                    </button>
                  ))}
                  {result.suggestions.slice(0, 2).map((item) => (
                    <button
                      key={item.ingredient}
                      className="adjust-add"
                      onClick={() => addAndCompose(item.ingredient)}
                    >
                      <Plus size={13} aria-hidden="true" />
                      加 {INGREDIENT_BY_ID[item.ingredient].label}
                      <b>多 {item.unlocks} 道</b>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="result-actions">
              {(hasMore || page > 0) && (
                <button
                  className="ghost-action"
                  onClick={() => setPage((value) => (hasMore ? value + 1 : 0))}
                >
                  <RotateCcw size={15} aria-hidden="true" />
                  {hasMore ? `换一批（还有 ${remaining} 道）` : "回到最前面"}
                </button>
              )}
              <button className="ghost-action" onClick={() => compose()}>
                <Sparkles size={15} aria-hidden="true" />
                再合成一次
              </button>
            </div>
          </section>
        )}

        {showResult && result.status.state === "no-match" && (
          <section className="compose-empty" aria-label="还没有匹配的菜">
            <ChefHat size={26} aria-hidden="true" />
            <h2 ref={resultsRef} tabIndex={-1}>
              还差一味
            </h2>
            <p>
              {result.suggestions.length
                ? "加下面任意一样，就能解锁对应的做法。"
                : "这盘暂时凑不出菜，换几样再试试。"}
            </p>
            <div className="unlock-list">
              {result.suggestions.length ? (
                result.suggestions.map((item) => (
                  <button
                    key={item.ingredient}
                    onClick={() => {
                      const next = [...selected, item.ingredient];
                      replace(next);
                      compose(next);
                    }}
                  >
                    <img
                      src={`/emoji/${INGREDIENT_BY_ID[item.ingredient].emojiCode}.svg`}
                      alt=""
                    />
                    <span>
                      加 {INGREDIENT_BY_ID[item.ingredient].label}
                      <b>解锁 {item.unlocks} 道</b>
                      <em>{item.dishes.join("、")}</em>
                    </span>
                  </button>
                ))
              ) : (
                <p className="unlock-fallback">
                  换个组合试试，或者点「随机来点」抓一把食材。
                </p>
              )}
            </div>
          </section>
        )}

        {mySaved.length > 0 && (
          <section className="saved-dishes" aria-label="我收藏的菜">
            <div className="quick-starts-heading">
              <Heart size={15} aria-hidden="true" />
              <span>我收藏的菜 · {mySaved.length} 道</span>
            </div>
            <ul className="saved-dish-list">
              {mySaved.map((id) => (
                <li key={id}>
                  <img src={savedDishes[id].image} alt="" />
                  <div>
                    <b>{savedDishes[id].name}</b>
                    <small>
                      {STAPLE_LABEL[savedDishes[id].staple]} ·{" "}
                      {savedDishes[id].tags.join(" · ")}
                    </small>
                  </div>
                  <div className="saved-dish-actions">
                    <button
                      className="saved-cook"
                      aria-label={`再做${savedDishes[id].name}`}
                      onClick={() => cookRecipe(savedDishes[id])}
                    >
                      <RotateCcw size={13} />
                      再做
                    </button>
                    <button
                      className="saved-share"
                      aria-label={`分享${savedDishes[id].name}`}
                      onClick={() => void shareRecipe(savedDishes[id])}
                    >
                      <Share2 size={14} />
                    </button>
                    <button
                      aria-label={`取消收藏${savedDishes[id].name}`}
                      onClick={() => toggleFavorite(id)}
                    >
                      <Heart size={15} fill="currentColor" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        <div className="ingredient-preview-notice">
          <span>LOCAL</span>
          <p>
            按本地规则合成，不联网、不上传食材，也不会创建饭局。图片只是氛围示意，不是真实菜品照片。
          </p>
        </div>
      </main>
    </div>
  );
}

function FavoriteButton({
  saved,
  label,
  size,
  onToggle,
}: {
  saved: boolean;
  label: string;
  size: number;
  onToggle: () => void;
}) {
  const reduced = useReducedMotion();
  const previous = useRef(saved);
  const popped = saved && !previous.current;
  useEffect(() => {
    previous.current = saved;
  }, [saved]);
  return (
    <motion.button
      className={`dish-favorite ${saved ? "saved" : ""}`}
      aria-pressed={saved}
      aria-label={`收藏${label}`}
      onClick={onToggle}
      // Pop only when the heart is turned on, never on the first render.
      animate={popped && !reduced ? { scale: [1, 1.3, 1] } : { scale: 1 }}
      whileTap={reduced ? undefined : { scale: 0.88 }}
      transition={{ duration: DURATION.enter, ease: EASE_OUT }}
    >
      <Heart size={size} fill={saved ? "currentColor" : "none"} />
    </motion.button>
  );
}

function FeaturedDish({
  dish,
  saved,
  onFavorite,
  onShare,
  extras,
}: {
  dish: ComposedDish;
  saved: boolean;
  onFavorite: () => void;
  onShare: () => void;
  extras?: ReactNode;
}) {
  const { recipe } = dish;
  return (
    <article className="dish-card featured">
      <div className="dish-photo">
        <img src={recipe.image} alt={`${recipe.name}的示意配图`} />
        <span className="dish-photo-tag">首推 · 示意配图</span>
        <div className="dish-photo-actions">
          <button
            className="dish-share"
            aria-label={`分享${recipe.name}`}
            onClick={onShare}
          >
            <Share2 size={16} />
          </button>
          <FavoriteButton
            saved={saved}
            label={recipe.name}
            size={17}
            onToggle={onFavorite}
          />
        </div>
      </div>
      <div className="dish-body">
        <div className="dish-title-row">
          <h3>{recipe.name}</h3>
        </div>
        <DishIngredients dish={dish} detailed />
        <p>{recipe.description}</p>
        <div className="dish-tags">
          {recipe.tags.map((tag) => (
            <span key={tag}>{tag}</span>
          ))}
        </div>
        {extras}
      </div>
    </article>
  );
}

function DishVendors({
  recipe,
  catalog,
  campus,
  onStartRoom,
}: {
  recipe: Recipe;
  catalog: Restaurant[];
  campus: CampusConfig;
  onStartRoom?: (theme: RoomTheme) => void;
}) {
  const vendors = catalog
    .filter(
      (vendor) =>
        !vendor.demo &&
        vendor.verification.status === "verified" &&
        vendor.servesRecipeIds?.includes(recipe.id),
    )
    .slice(0, 2);
  const targets = vendors.map((vendor) => ({
    vendor,
    target: navigationTarget(vendor, campus),
  }));
  return (
    <div className="dish-vendors">
      {targets.length > 0 ? (
        <>
          <span className="dish-vendors-title">
            <MapPin size={13} aria-hidden="true" /> 附近能吃到
          </span>
          <div className="dish-vendor-list">
            {targets.map(({ vendor, target }) =>
              target.url ? (
                <a
                  key={vendor.id}
                  className="dish-vendor"
                  href={target.url}
                  target="_blank"
                  rel="noreferrer"
                  title={target.note}
                >
                  <b>{vendor.name}</b>
                  <small>{target.label}</small>
                  <ArrowRight size={12} aria-hidden="true" />
                </a>
              ) : (
                <span key={vendor.id} className="dish-vendor muted">
                  <b>{vendor.name}</b>
                  <small>{target.label}</small>
                </span>
              ),
            )}
          </div>
        </>
      ) : (
        <a
          className="dish-vendor-search"
          href={amapSearchUrl(`${recipe.name} 附近`, campus.city)}
          target="_blank"
          rel="noreferrer"
        >
          <MapPin size={13} aria-hidden="true" /> 去高德搜索附近这道菜
        </a>
      )}
      {onStartRoom && (
        <button
          className="dish-theme-button"
          onClick={() =>
            onStartRoom({ recipeId: recipe.id, name: recipe.name })
          }
        >
          <Users size={14} aria-hidden="true" />
          用这道菜开双人饭局
        </button>
      )}
    </div>
  );
}

function CompactDish({
  dish,
  saved,
  onFavorite,
  onShare,
}: {
  dish: ComposedDish;
  saved: boolean;
  onFavorite: () => void;
  onShare: () => void;
}) {
  const { recipe } = dish;
  return (
    <article className="dish-row">
      <img src={recipe.image} alt={`${recipe.name}的示意配图`} />
      <div className="dish-row-body">
        <div className="dish-title-row">
          <h3>{recipe.name}</h3>
          <div className="dish-title-actions">
            <button
              className="dish-share"
              aria-label={`分享${recipe.name}`}
              onClick={onShare}
            >
              <Share2 size={14} />
            </button>
            <FavoriteButton
              saved={saved}
              label={recipe.name}
              size={15}
              onToggle={onFavorite}
            />
          </div>
        </div>
        <DishIngredients dish={dish} />
        <div className="dish-tags">
          {recipe.tags.map((tag) => (
            <span key={tag}>{tag}</span>
          ))}
        </div>
      </div>
    </article>
  );
}

const STAPLE_LABEL: Record<string, string> = {
  rice: "配米饭",
  noodles: "配面条",
  any: "单吃",
};

function DishIngredients({
  dish,
  detailed = false,
}: {
  dish: ComposedDish;
  detailed?: boolean;
}): ReactNode {
  const unused = dish.unused.map((id) => INGREDIENT_BY_ID[id].label);
  const showFit = detailed || unused.length > 0;
  return (
    <>
      <ul className="dish-ingredients">
        {dish.matchedCore.map((id) => (
          <li key={id} className="core">
            <img src={`/emoji/${INGREDIENT_BY_ID[id].emojiCode}.svg`} alt="" />
            {INGREDIENT_BY_ID[id].label}
          </li>
        ))}
        {dish.matchedSupport.map((id) => (
          <li key={id} className="support">
            <img src={`/emoji/${INGREDIENT_BY_ID[id].emojiCode}.svg`} alt="" />
            {INGREDIENT_BY_ID[id].label}
          </li>
        ))}
        <li className="dish-staple">
          <img
            src={
              dish.recipe.staple === "noodles"
                ? "/emoji/1f35c.svg"
                : dish.recipe.staple === "rice"
                  ? "/emoji/1f35a.svg"
                  : "/emoji/1f37d.svg"
            }
            alt=""
          />
          {STAPLE_LABEL[dish.recipe.staple]}
        </li>
      </ul>
      {showFit && (
        <p className={`dish-fit ${unused.length ? "has-unused" : ""}`}>
          {unused.length ? `没用上：${unused.join("、")}` : "餐盘里的都用上了"}
        </p>
      )}
    </>
  );
}

function IngredientButton({
  ingredient,
  index,
  selected,
  onToggle,
  onDrop,
  onOver,
  plate,
}: {
  ingredient: Ingredient;
  index: number;
  selected: boolean;
  onToggle: () => void;
  onDrop: () => void;
  onOver: (over: boolean) => void;
  plate: RefObject<HTMLDivElement | null>;
}) {
  const dragging = useRef(false);
  const moved = useRef(0);
  const selectedOnStart = useRef(false);
  const reduced = useReducedMotion();
  return (
    <motion.button
      className={`ingredient-pick ingredient-${index} ${selected ? "picked" : ""}`}
      aria-label={`${selected ? "移除" : "选择"}${ingredient.label}`}
      aria-pressed={selected}
      drag
      dragSnapToOrigin
      dragElastic={0.14}
      whileDrag={{ scale: 1.12, zIndex: 10, rotate: -5 }}
      onPointerDown={() => {
        selectedOnStart.current = selected;
      }}
      onDragStart={() => {
        dragging.current = true;
        moved.current = 0;
      }}
      onDrag={(_, info) => {
        moved.current += Math.abs(info.delta.x) + Math.abs(info.delta.y);
        const box = plate.current?.getBoundingClientRect();
        onOver(
          !!box &&
            info.point.x - window.scrollX > box.left &&
            info.point.x - window.scrollX < box.right &&
            info.point.y - window.scrollY > box.top &&
            info.point.y - window.scrollY < box.bottom,
        );
      }}
      onDragEnd={(_, info) => {
        const box = plate.current?.getBoundingClientRect();
        if (
          box &&
          info.point.x - window.scrollX > box.left &&
          info.point.x - window.scrollX < box.right &&
          info.point.y - window.scrollY > box.top &&
          info.point.y - window.scrollY < box.bottom &&
          !selectedOnStart.current
        )
          onDrop();
        onOver(false);
        setTimeout(() => {
          dragging.current = false;
        }, 150);
      }}
      onClick={() => {
        // A slightly jittery tap is still a tap: only a real drag suppresses it.
        if (!dragging.current || moved.current < 10) onToggle();
      }}
    >
      <span className={`ingredient-art ${selected ? "on-plate" : ""}`}>
        {selected ? (
          <img
            className="ingredient-ghost"
            src={`/emoji/${ingredient.emojiCode}.svg`}
            alt=""
            draggable={false}
          />
        ) : (
          <motion.img
            layoutId={reduced ? undefined : `ing-${ingredient.id}`}
            transition={SPRING_SNAP}
            src={`/emoji/${ingredient.emojiCode}.svg`}
            alt=""
            draggable={false}
          />
        )}
        {selected && (
          <i aria-hidden="true">
            <Check size={10} />
          </i>
        )}
      </span>
      <b>{ingredient.label}</b>
    </motion.button>
  );
}
