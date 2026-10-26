import { useRef, useState } from "react";
import type { RefObject } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  ChefHat,
  Check,
  ChevronDown,
  Dice5,
  Heart,
  Plus,
  Sparkles,
  X,
} from "lucide-react";
import type {
  Ingredient,
  IngredientId,
  IngredientRecommendationRequest,
  StapleId,
} from "./contracts";
import { INGREDIENTS, PREVIEW_DISHES } from "./preview-data";
import "./ingredients.css";

type Props = {
  onBack: () => void;
  onPreviewAction: (request: IngredientRecommendationRequest) => void;
};

export default function IngredientPage({ onBack, onPreviewAction }: Props) {
  const [selected, setSelected] = useState<IngredientId[]>([]);
  const [staple, setStaple] = useState<StapleId>("any");
  const [saved, setSaved] = useState<string[]>([]);
  const [over, setOver] = useState(false);
  const plate = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  const request: IngredientRecommendationRequest = {
    ingredientIds: selected,
    staple,
    limit: 3,
    campusId: "zzist",
  };
  function toggle(id: IngredientId) {
    setSelected((list) =>
      list.includes(id) ? list.filter((i) => i !== id) : [...list, id],
    );
  }
  function add(id: IngredientId) {
    setSelected((list) => (list.includes(id) ? list : [...list, id]));
  }

  return (
    <div className="ingredients-screen">
      <header className="ingredients-header">
        <button className="icon-button" aria-label="返回首页" onClick={onBack}>
          <ArrowLeft size={23} />
        </button>
        <span>一人食，也有好灵感</span>
        <span className="ui-preview-badge">UI 预览</span>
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
        <section className="ingredient-lab" aria-label="食材选择预览">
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
                      {selected.map((id) => {
                        const item = INGREDIENTS.find((i) => i.id === id)!;
                        return (
                          <motion.button
                            key={id}
                            layout={!reduced}
                            initial={{ scale: 0.5 }}
                            animate={{ scale: 1 }}
                            className="plated-item"
                            aria-label={`移除${item.label}`}
                            onClick={() => toggle(id)}
                          >
                            <img
                              src={`/emoji/${item.emojiCode}.svg`}
                              alt={item.label}
                            />
                            <span>
                              <X size={8} />
                            </span>
                          </motion.button>
                        );
                      })}
                    </div>
                    <b>今天想吃这 {selected.length} 样</b>
                    <span>点一下，可以拿出餐盘</span>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
            <span className="plate-sparkle one">✦</span>
            <span className="plate-sparkle two">✧</span>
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
          <label className="staple-selector">
            <img src="/emoji/1f35a.svg" alt="" />
            <select
              aria-label="锁定主食"
              value={staple}
              onChange={(e) => setStaple(e.target.value as StapleId)}
            >
              <option value="any">主食随心</option>
              <option value="rice">锁定米饭</option>
              <option value="noodles">锁定面条</option>
            </select>
            <ChevronDown size={14} />
          </label>
          <button
            className="random-preview"
            onClick={() => onPreviewAction(request)}
          >
            <Dice5 size={22} />
            随机来点<span>待接入</span>
          </button>
        </div>
        <div className="ingredient-status">
          <div>
            {selected.length ? (
              <>
                <Check size={13} /> 已放入{" "}
                {selected
                  .map((id) => INGREDIENTS.find((i) => i.id === id)!.label)
                  .join("、")}
              </>
            ) : (
              <>
                <Plus size={13} /> 点一点食材，试试装盘的小快乐
              </>
            )}
          </div>
          {selected.length > 0 && (
            <button onClick={() => setSelected([])}>清空</button>
          )}
        </div>
        <button
          className="primary full synthesize-preview"
          onClick={() => onPreviewAction(request)}
        >
          <Sparkles size={18} />
          看看这份灵感
          <ArrowRight size={18} />
        </button>
        <section className="recipe-preview">
          <div className="recipe-preview-heading">
            <span className="little-ray">〟</span>
            <h2>
              先看看这 <b>3</b> 道菜
            </h2>
            <Sparkles size={18} />
          </div>
          <p>静态示意卡片 · 不随食材生成推荐</p>
          <div className="preview-recipes">
            {PREVIEW_DISHES.map((dish, i) => (
              <article key={dish.id}>
                <div className="preview-recipe-image">
                  <img src={dish.image} alt={`${dish.name}的示意配图`} />
                  <span>示意</span>
                </div>
                <div className="preview-recipe-body">
                  <div>
                    <h3>{dish.name}</h3>
                    <button
                      aria-label={`${saved.includes(dish.id) ? "取消预览收藏" : "预览收藏"}${dish.name}`}
                      className={saved.includes(dish.id) ? "hearted" : ""}
                      onClick={() =>
                        setSaved((list) =>
                          list.includes(dish.id)
                            ? list.filter((id) => id !== dish.id)
                            : [...list, dish.id],
                        )
                      }
                    >
                      <Heart
                        size={14}
                        fill={saved.includes(dish.id) ? "currentColor" : "none"}
                      />
                    </button>
                  </div>
                  <div className="preview-recipe-tags">
                    <span>{i === 0 ? "面食" : "米饭"}</span>
                    <span>
                      {i === 0 ? "家常味" : i === 1 ? "很下饭" : "香喷喷"}
                    </span>
                  </div>
                  <p>{dish.description}</p>
                </div>
              </article>
            ))}
          </div>
        </section>
        <div className="ingredient-preview-notice">
          <span>UI PREVIEW</span>
          <p>
            食材合成页面已就位。推荐算法和好友房间联动将在后续接入，本页不会生成菜谱或商家结果。
          </p>
        </div>
      </main>
    </div>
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
  const selectedOnStart = useRef(false);
  return (
    <motion.button
      className={`ingredient-pick ingredient-${index} ${selected ? "picked" : ""}`}
      aria-label={`选择${ingredient.label}`}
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
      }}
      onDrag={(_, info) => {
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
        if (!dragging.current) onToggle();
      }}
    >
      <span className="ingredient-art">
        <img
          src={`/emoji/${ingredient.emojiCode}.svg`}
          alt=""
          draggable={false}
        />
        {selected && (
          <i>
            <Check size={10} />
          </i>
        )}
      </span>
      <b>{ingredient.label}</b>
    </motion.button>
  );
}
