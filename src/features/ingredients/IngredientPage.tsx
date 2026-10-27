import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChefHat,
  Dice5,
  Heart,
  Lightbulb,
  Plus,
  RotateCcw,
  Sparkles,
  X,
} from "lucide-react";
import type {
  ComposeResult,
  ComposedDish,
  Ingredient,
  IngredientId,
  StapleId,
} from "./contracts";
import { INGREDIENTS, INGREDIENT_BY_ID, RECIPES } from "./recipes";
import { composeDishes, randomSelection, STAPLE_OPTIONS } from "./compose";
import "./ingredients.css";

type Props = { onBack: () => void };

const PAGE_SIZE = 3;
const FAVORITES_KEY = "te-ingredient-favorites";
const QUICK_STARTS: IngredientId[][] = [
  ["tomato", "egg"],
  ["beef", "potato"],
  ["pepper", "chicken"],
];

function readFavorites(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export default function IngredientPage({ onBack }: Props) {
  const [selected, setSelected] = useState<IngredientId[]>([]);
  const [staple, setStaple] = useState<StapleId>("any");
  const [result, setResult] = useState<ComposeResult | null>(null);
  const [page, setPage] = useState(0);
  const [composing, setComposing] = useState(false);
  const [over, setOver] = useState(false);
  const [saved, setSaved] = useState<string[]>(readFavorites);
  const [favoritesNotice, setFavoritesNotice] = useState("");
  const plate = useRef<HTMLDivElement>(null);
  const resultsRef = useRef<HTMLHeadingElement>(null);
  const shouldFocusResults = useRef(false);
  const reduced = useReducedMotion();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Leaving the page mid-compose must not schedule a state update afterwards.
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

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

  const pickedIngredients = selected.map((id) => INGREDIENT_BY_ID[id]);
  const showResult = result && result.status.state !== "no-selection";

  function resetResult() {
    setResult(null);
    setPage(0);
  }
  function update(next: IngredientId[], nextStaple: StapleId = staple) {
    if (timer.current) clearTimeout(timer.current);
    setComposing(false);
    setSelected(next);
    setStaple(nextStaple);
    resetResult();
  }
  function toggle(id: IngredientId) {
    update(
      selected.includes(id)
        ? selected.filter((item) => item !== id)
        : [...selected, id],
    );
  }
  function add(id: IngredientId) {
    if (!selected.includes(id)) update([...selected, id]);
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
    update(next);
  }
  function toggleFavorite(id: string) {
    const next = saved.includes(id)
      ? saved.filter((item) => item !== id)
      : [...saved, id];
    try {
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
      setSaved(next);
    } catch {
      // Storage can be blocked or full: say so instead of pretending it saved.
      setFavoritesNotice("这台设备的浏览器不让存收藏，本次先记在心里。");
    }
  }
  /** Compose keeps the previous result on screen (no teardown, no focus loss). */
  function compose(next: IngredientId[] = selected) {
    if (composing) return;
    if (timer.current) clearTimeout(timer.current);
    setComposing(true);
    const delay = reduced ? 0 : 260;
    timer.current = setTimeout(() => {
      timer.current = null;
      setResult(composeDishes(next, staple));
      setPage(0);
      setComposing(false);
      shouldFocusResults.current = true;
    }, delay);
  }
  function quickStart(ids: IngredientId[]) {
    update(ids);
    compose(ids);
  }
  function pickStaple(next: StapleId) {
    if (next === staple) return; // re-tapping the active chip must not reset
    update(selected, next);
  }

  const savedDishes = Object.fromEntries(RECIPES.map((recipe) => [recipe.id, recipe]));
  const mySaved = saved.filter((id) => savedDishes[id]);

  const dishes = result?.dishes ?? [];
  const visible = dishes.slice(page * PAGE_SIZE, page * PAGE_SIZE + PAGE_SIZE);
  const hasMore = dishes.length > (page + 1) * PAGE_SIZE;
  const remaining = Math.max(0, dishes.length - (page + 1) * PAGE_SIZE);

  return (
    <div className="ingredients-screen">
      <header className="ingredients-header">
        <button className="icon-button" aria-label="返回首页" onClick={onBack}>
          <ArrowLeft size={23} />
        </button>
        <span>一人食，也有好灵感</span>
        <span className="ui-preview-badge">本地合成</span>
      </header>
      <main className="ingredients-main">
        <section className="ingredients-intro">
          <span className="eyebrow">A LITTLE MIX, A LITTLE MAGIC</span>
          <h1>
            合成一下，看看吃啥
            <Sparkles size={22} />
          </h1>
          <p>把喜欢的食材，放进今天的小期待。</p>
        </section>

        <section className="ingredient-lab" aria-label="选择食材">
          <svg className="mix-arrows" viewBox="0 0 360 390" aria-hidden="true">
            <path d="M85 102 Q129 120 144 174M180 82L180 163M280 112Q231 130 219 174M308 237L245 236M80 300Q119 288 129 264M62 192L113 216" />
          </svg>
          <div
            className={`mix-plate ${over ? "drop-over" : ""} ${selected.length ? "has-ingredients" : ""}`}
            ref={plate}
          >
            <div className="plate-inner">
              <AnimatePresence mode="wait">
                {!selected.length ? (
                  <motion.div
                    key="empty"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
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
                ) : (
                  <motion.div
                    key="filled"
                    className="plate-selection"
                    initial={{ scale: 0.9, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                  >
                    <div>
                      {pickedIngredients.map((item) => (
                        <motion.button
                          key={item.id}
                          layout={!reduced}
                          initial={{ scale: 0.5 }}
                          animate={{ scale: 1 }}
                          className="plated-item"
                          aria-label={`把${item.label}拿出餐盘`}
                          onClick={() => toggle(item.id)}
                        >
                          <img
                            src={`/emoji/${item.emojiCode}.svg`}
                            alt=""
                          />
                          <span aria-hidden="true">
                            <X size={8} />
                          </span>
                        </motion.button>
                      ))}
                    </div>
                    <b>今天想吃这 {selected.length} 样</b>
                    <span>点一下，可以拿出餐盘</span>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
            <span className="plate-sparkle one" aria-hidden="true">
              ✦
            </span>
            <span className="plate-sparkle two" aria-hidden="true">
              ✧
            </span>
          </div>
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
          <button className="random-preview" onClick={randomize}>
            <Dice5 size={22} />
            随机来点
          </button>
        </div>

        <div className="ingredient-status">
          <div>
            {selected.length ? (
              <>
                <Check size={13} aria-hidden="true" /> 已放入{" "}
                {pickedIngredients.map((item) => item.label).join("、")}
              </>
            ) : (
              <>
                <Plus size={13} aria-hidden="true" /> 点一点食材，试试装盘的小快乐
              </>
            )}
          </div>
          {selected.length > 0 && (
            <button onClick={() => update([])}>清空</button>
          )}
        </div>

        <button
          className="primary full synthesize-preview"
          onClick={() => compose()}
          aria-disabled={composing}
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
        </button>

        {favoritesNotice && (
          <p className="favorites-notice" role="status">
            {favoritesNotice}
          </p>
        )}

        <p className="compose-status" role="status" aria-live="polite">
          {composing
            ? "正在按你选的食材合成。"
            : result?.status.message ??
              (selected.length
                ? `已放好 ${selected.length} 样，按「合成这盘看看」试试。`
                : "先挑一两样食材，或者点「随机来点」。")}
        </p>

        {!result && (
          <section className="quick-starts" aria-label="试试这样搭">
            <div className="quick-starts-heading">
              <Lightbulb size={15} aria-hidden="true" />
              <span>没头绪？试试这样搭</span>
            </div>
            <div className="quick-start-list">
              {QUICK_STARTS.map((ids) => (
                <button key={ids.join("-")} onClick={() => quickStart(ids)}>
                  {ids.map((id) => (
                    <img
                      key={id}
                      src={`/emoji/${INGREDIENT_BY_ID[id].emojiCode}.svg`}
                      alt=""
                    />
                  ))}
                  <span>
                    {ids.map((id) => INGREDIENT_BY_ID[id].label).join(" + ")}
                  </span>
                </button>
              ))}
            </div>
          </section>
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
                按这盘，可以做 <b>{result.total}</b> 道
              </h2>
              <Sparkles size={18} aria-hidden="true" />
            </div>
            <p className="results-note">
              本地规则合成 · 用到的食材越多、用不上的越少，排得越前
            </p>
            <div className="dish-list">
              {visible.map((dish, index) =>
                index === 0 && page === 0 ? (
                  <FeaturedDish
                    key={dish.recipe.id}
                    dish={dish}
                    saved={saved.includes(dish.recipe.id)}
                    onFavorite={() => toggleFavorite(dish.recipe.id)}
                  />
                ) : (
                  <CompactDish
                    key={dish.recipe.id}
                    dish={dish}
                    saved={saved.includes(dish.recipe.id)}
                    onFavorite={() => toggleFavorite(dish.recipe.id)}
                  />
                ),
              )}
            </div>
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
            <h2>还差一味</h2>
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
                      update(next);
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
                    <small>{savedDishes[id].tags.join(" · ")}</small>
                  </div>
                  <button
                    aria-label={`取消收藏${savedDishes[id].name}`}
                    onClick={() => toggleFavorite(id)}
                  >
                    <Heart size={15} fill="currentColor" />
                  </button>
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

function FeaturedDish({
  dish,
  saved,
  onFavorite,
}: {
  dish: ComposedDish;
  saved: boolean;
  onFavorite: () => void;
}) {
  const { recipe } = dish;
  return (
    <article className="dish-card featured">
      <div className="dish-photo">
        <img src={recipe.image} alt={`${recipe.name}的示意配图`} />
        <span className="dish-photo-tag">首推 · 示意配图</span>
        <button
          className={`dish-favorite ${saved ? "saved" : ""}`}
          aria-pressed={saved}
          aria-label={`收藏${recipe.name}`}
          onClick={onFavorite}
        >
          <Heart size={17} fill={saved ? "currentColor" : "none"} />
        </button>
      </div>
      <div className="dish-body">
        <div className="dish-title-row">
          <h3>{recipe.name}</h3>
        </div>
        <DishIngredients dish={dish} />
        <p>{recipe.description}</p>
        <div className="dish-tags">
          {recipe.tags.map((tag) => (
            <span key={tag}>{tag}</span>
          ))}
        </div>
      </div>
    </article>
  );
}

function CompactDish({
  dish,
  saved,
  onFavorite,
}: {
  dish: ComposedDish;
  saved: boolean;
  onFavorite: () => void;
}) {
  const { recipe } = dish;
  return (
    <article className="dish-row">
      <img src={recipe.image} alt={`${recipe.name}的示意配图`} />
      <div className="dish-row-body">
        <div className="dish-title-row">
          <h3>{recipe.name}</h3>
          <button
            className={`dish-favorite ${saved ? "saved" : ""}`}
            aria-pressed={saved}
            aria-label={`收藏${recipe.name}`}
            onClick={onFavorite}
          >
            <Heart size={15} fill={saved ? "currentColor" : "none"} />
          </button>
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

function DishIngredients({ dish }: { dish: ComposedDish }): ReactNode {
  return (
    <ul className="dish-ingredients">
      {[...dish.matchedCore, ...dish.matchedSupport].map((id) => (
        <li key={id}>
          <img
            src={`/emoji/${INGREDIENT_BY_ID[id].emojiCode}.svg`}
            alt=""
          />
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
      <span className="ingredient-art">
        <img
          src={`/emoji/${ingredient.emojiCode}.svg`}
          alt=""
          draggable={false}
        />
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
