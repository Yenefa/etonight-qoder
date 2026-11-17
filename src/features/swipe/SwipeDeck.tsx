import { useEffect, useRef } from "react";
import {
  AnimatePresence,
  motion,
  useIsPresent,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useTransform,
} from "motion/react";
import type { MotionValue } from "motion/react";
import { ArrowUpRight, Heart, MapPin, X } from "lucide-react";
import type { CampusConfig, Restaurant } from "../../types";
import { distanceLabel } from "../places/distance";
import { PriceText } from "../catalog/PlaceBadges";

export const SWIPE_FLIGHT_MS = 320;

type Props = {
  restaurants: Restaurant[];
  campus: CampusConfig;
  busy: boolean;
  direction: number | null;
  onChoose: (vote: boolean) => Promise<void>;
  onDetail: () => void;
};

/** Only confirmed server state advances this stack; preview cards are real deck entries. */
export default function SwipeDeck({
  restaurants,
  campus,
  busy,
  direction,
  onChoose,
  onDetail,
}: Props) {
  const progress = useMotionValue(0);
  const lastDirection = useRef(1);
  if (direction !== null) lastDirection.current = direction;
  return (
    <div className="card-stack reference-deck" aria-label="餐饮卡片堆叠">
      <div className="deck-ground" aria-hidden="true" />
      <AnimatePresence initial={false} custom={lastDirection.current}>
        {restaurants
          .slice(0, 3)
          .map((restaurant, index) => (
            <DeckCard
              key={restaurant.id}
              restaurant={restaurant}
              campus={campus}
              index={index}
              busy={busy}
              direction={index === 0 ? direction : null}
              progress={progress}
              onChoose={onChoose}
              onDetail={onDetail}
            />
          ))
          .reverse()}
      </AnimatePresence>
      {busy && (
        <span className="deck-sync-note" role="status">
          正在保存你的选择…
        </span>
      )}
    </div>
  );
}

function DeckCard({
  restaurant,
  campus,
  index,
  busy,
  direction,
  progress,
  onChoose,
  onDetail,
}: {
  restaurant: Restaurant;
  campus: CampusConfig;
  index: number;
  busy: boolean;
  direction: number | null;
  progress: MotionValue<number>;
  onChoose: Props["onChoose"];
  onDetail: Props["onDetail"];
}) {
  const active = index === 0;
  const present = useIsPresent();
  const reduced = useReducedMotion();
  const x = useMotionValue(0);
  const tilt = useTransform(x, [-220, 220], reduced ? [0, 0] : [-14, 14]);
  const yesOpacity = useTransform(x, [-130, 0, 130], [0.2, 0.96, 1]);
  const noOpacity = useTransform(x, [-130, 0, 130], [1, 0.94, 0.18]);
  const yesScale = useTransform(x, [-130, 0, 130], [0.88, 1, 1.13]);
  const noScale = useTransform(x, [-130, 0, 130], [1.1, 1, 0.88]);
  const backLift = useTransform(progress, [0, 1], [0, -8]);
  const backGrow = useTransform(progress, [0, 1], [1, 1.025]);
  const dragging = useRef(false);
  const flight = Math.min(680, Math.max(520, window.innerWidth));

  useMotionValueEvent(x, "change", (value) => {
    if (active && present) progress.set(Math.min(Math.abs(value) / 160, 1));
  });
  useEffect(() => {
    if (active) progress.set(0);
  }, [active, progress]);

  return (
    <motion.div
      className={`deck-sheet ${active ? "front-sheet" : "preview-sheet"}`}
      style={{
        zIndex: active ? 4 : 3 - index,
        pointerEvents: active && present ? "auto" : "none",
      }}
      aria-hidden={!active || !present}
      initial={{ opacity: 0, y: 20 + index * 10, rotate: -6, scale: 0.94 }}
      animate={{
        x: active
          ? direction === null
            ? 8
            : direction * flight
          : index === 1
            ? -9
            : -17,
        y: active ? (direction === null ? 0 : -32) : index === 1 ? 14 : 26,
        rotate: active
          ? direction === null
            ? 3.2
            : direction * 20
          : index === 1
            ? -5.5
            : -10,
        scale: active ? 1 : index === 1 ? 0.97 : 0.94,
        opacity: active && direction !== null ? 0.08 : 1,
      }}
      variants={{
        depart: (last: number) => ({
          x: reduced ? 0 : last * flight,
          y: reduced ? 0 : -36,
          rotate: reduced ? 0 : last * 22,
          opacity: 0,
          transition: { duration: reduced ? 0.08 : 0.2, ease: "easeOut" },
        }),
      }}
      exit="depart"
      transition={
        direction !== null && active
          ? {
              duration: reduced ? 0.08 : SWIPE_FLIGHT_MS / 1000,
              ease: [0.24, 0.65, 0.45, 1],
            }
          : { type: "spring", stiffness: 290, damping: 23, mass: 0.85 }
      }
    >
      <motion.article
        className={
          active && present
            ? `swipe-card ${busy ? "card-busy" : ""}`
            : active
              ? "swipe-card-outgoing"
              : "stack-preview-card"
        }
        style={
          active
            ? { x, rotate: tilt, y: 0, scale: 1 }
            : { y: backLift, scale: backGrow }
        }
        drag={active && present && !busy ? "x" : false}
        dragConstraints={{ left: 0, right: 0 }}
        dragElastic={0.9}
        dragMomentum={false}
        dragTransition={{ bounceStiffness: 360, bounceDamping: 23 }}
        onDragStart={() => {
          dragging.current = true;
        }}
        onDragEnd={(_, info) => {
          if (!active || busy || !present) return;
          const quickFlick = Math.abs(info.velocity.x) > 650;
          if (Math.abs(info.offset.x) > 78 || quickFlick) {
            const intent =
              quickFlick && Math.abs(info.offset.x) < 100
                ? info.velocity.x
                : info.offset.x;
            void onChoose(intent > 0);
          }
          setTimeout(() => {
            dragging.current = false;
          }, 140);
        }}
      >
        <div className="swipe-food-image">
          <img
            src={restaurant.image}
            alt={active ? `${restaurant.name} · 菜品示意配图` : ""}
            draggable={false}
            loading="eager"
            onError={(e) => {
              e.currentTarget.onerror = null;
              e.currentTarget.src = "/food-fallback.svg";
            }}
          />
          <span className="region-badge">
            <MapPin size={15} fill="currentColor" />
            {restaurant.region}
          </span>
          <span className="photo-caption">
            {restaurant.demo
              ? "示例餐饮 · 示意配图"
              : restaurant.imageSource.note}
          </span>
        </div>
        <div className={active ? "swipe-food-info" : "stack-preview-info"}>
          <div className="food-title-row">
            {active ? <h2>{restaurant.name}</h2> : <h3>{restaurant.name}</h3>}
            <span className="price-pill">
              <PriceText restaurant={restaurant} />
            </span>
          </div>
          <div className="food-meta">
            <span
              className={
                distanceLabel(restaurant, campus)
                  ? "distance-known"
                  : "distance-unknown"
              }
            >
              <MapPin size={13} />
              {distanceLabel(restaurant, campus) ?? "距离待核实"}
            </span>
            <span>
              {restaurant.kind === "stall"
                ? "校门摊位"
                : restaurant.kind === "canteen"
                  ? "食堂档口"
                  : restaurant.region}
            </span>
            <span>{restaurant.category}</span>
          </div>
          <p>{restaurant.description}</p>
          {active && (
            <button
              disabled={busy}
              onClick={() => {
                if (!dragging.current) onDetail();
              }}
            >
              店铺详情
              <ArrowUpRight size={13} />
            </button>
          )}
        </div>
        {active && (
          <>
            <motion.div
              aria-hidden="true"
              className="vote-stamp yes-stamp"
              style={{ opacity: yesOpacity, scale: yesScale }}
            >
              <Heart size={43} fill="currentColor" strokeWidth={1} />
              <b>想吃！</b>
            </motion.div>
            <motion.div
              aria-hidden="true"
              className="vote-stamp no-stamp"
              style={{ opacity: noOpacity, scale: noScale }}
            >
              <X size={39} strokeWidth={3.5} />
              <b>不吃～</b>
            </motion.div>
          </>
        )}
      </motion.article>
      {active && direction !== null && !reduced && (
        <div
          className={`decision-sparks ${direction > 0 ? "spark-yes" : "spark-no"}`}
          aria-hidden="true"
        >
          {Array.from({ length: 8 }, (_, i) => (
            <motion.i
              key={i}
              initial={{ x: 0, y: 0, opacity: 1, scale: 0.4 }}
              animate={{
                x: Math.cos((i * Math.PI) / 4) * (55 + (i % 3) * 8),
                y: Math.sin((i * Math.PI) / 4) * 55,
                opacity: 0,
                scale: 1.2,
                rotate: i * 45,
              }}
              transition={{ duration: 0.45, ease: "easeOut" }}
            />
          ))}
        </div>
      )}
    </motion.div>
  );
}
