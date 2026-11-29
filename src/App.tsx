import SwipeDeck, { SWIPE_FLIGHT_MS } from "./features/swipe/SwipeDeck";
import MatchConfetti from "./features/swipe/MatchConfetti";
import IngredientPage from "./features/ingredients/IngredientPage";
import { RECIPES } from "./features/ingredients/recipes";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { DURATION, EASE_OUT } from "./motion";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Coffee,
  Copy,
  Heart,
  Home,
  Link2,
  LoaderCircle,
  MapPin,
  MessageCircle,
  Navigation,
  Radio,
  RotateCcw,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Ticket,
  Users,
  UtensilsCrossed,
  WifiOff,
  X,
} from "lucide-react";
import QRCode from "qrcode";
import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";
import { Share } from "@capacitor/share";
import { App as NativeApp } from "@capacitor/app";
import type {
  CampusConfig,
  Campaign,
  Filters,
  Restaurant,
  Room,
  RoomTheme,
} from "./types";
import { DEFAULT_FILTERS } from "./types";
import { DEFAULT_CAMPUS } from "./features/places/campus";
import CategoryRail from "./features/catalog/CategoryRail";
import { navigationTarget } from "./features/places/navigation";
import { distanceLabel } from "./features/places/distance";
import { categoryFacets, hasRealVendors, regionFacets } from "./features/places/facets";
import {
  DistanceText,
  HoursList,
  OpenBadge,
  PhotoCreditLine,
  PriceText,
  VendorBadge,
  VerifiedLine,
} from "./features/catalog/PlaceBadges";
import {
  ApiError,
  getEndpoint,
  inviteUrl,
  native,
  randomId,
  request,
  resetDeviceToken,
  roomRequest,
  storageRead,
  storageWrite,
  validateEndpoint,
} from "./api";

type Modal = "create" | "join" | "campus" | "settings" | "leave" | "help" | null;
type Tab = "home" | "catalog" | "favorites";
const emoji: Record<string, string> = {
  面食: "🍜",
  米饭: "🍚",
  西式: "🍔",
  小吃: "🍗",
  火锅: "🍲",
  轻食: "🥗",
  饮品: "🧋",
  甜品: "🥞",
};

function campusFromCatalog(catalog: Restaurant[]): CampusConfig {
  return {
    ...DEFAULT_CAMPUS,
    regions: [...new Set(catalog.map((restaurant) => restaurant.region))],
    categories: [...new Set(catalog.map((restaurant) => restaurant.category))].map(
      (name) => ({ name, emoji: emoji[name] ?? "🍽" }),
    ),
  };
}

/**
 * A single-campus deployment (or a test fixture) may serve campus.json without
 * campuses.json. In that case the explicit campus must win over the bundled list,
 * otherwise a mocked catalog would be replaced by the shipped multi-campus data.
 */
function mergeCampuses(
  fromApi: CampusConfig[],
  fromStatic: CampusConfig[],
  single: CampusConfig | null,
): CampusConfig[] {
  const list = fromApi.length ? fromApi : fromStatic;
  if (!single) return list;
  // campus.json is the authoritative config for its own campus (it may carry the
  // center/bounds a bundled list lacks). Keep the list for the selector, but let
  // this explicit config win for the matching entry.
  const index = list.findIndex(
    (item) => item.id === single.id || item.name === single.name,
  );
  if (index === -1)
    return [
      ...list,
      { ...single, id: single.id || "default", catalogIds: single.catalogIds ?? [] },
    ];
  const merged = { ...list[index], ...single, id: list[index].id };
  return list.map((item, i) => (i === index ? merged : item));
}

function FoodImage({
  restaurant,
  ...props
}: { restaurant: Restaurant } & React.ImgHTMLAttributes<HTMLImageElement>) {
  return (
    <img
      src={restaurant.image}
      alt={`${restaurant.name} · 菜品示意配图`}
      loading="lazy"
      {...props}
      onError={(e) => {
        e.currentTarget.onerror = null;
        e.currentTarget.src = "/food-fallback.svg";
      }}
    />
  );
}
function Emote({ symbol }: { symbol: string }) {
  return (
    <img
      className="emoji"
      src={
        "/emoji/" +
        Array.from(symbol)
          .filter((c) => c.codePointAt(0) !== 0xfe0f)
          .map((c) => c.codePointAt(0)!.toString(16))
          .join("-") +
        ".svg"
      }
      alt=""
      draggable={false}
    />
  );
}
function Spinner() {
  return <LoaderCircle className="spin" size={19} aria-label="处理中" />;
}
function DemoNote({ small = false }: { small?: boolean }) {
  return (
    <p className={small ? "demo-note small" : "demo-note"}>
      <span>DEMO</span> 示例店铺与价格 · 美食图片仅作示意
    </p>
  );
}
function Avatar({
  guest = false,
  empty = false,
}: {
  guest?: boolean;
  empty?: boolean;
}) {
  return (
    <span className={`avatar ${guest ? "guest" : ""} ${empty ? "empty" : ""}`}>
      {empty ? <Users size={25} /> : <Emote symbol={guest ? "🍅" : "🍙"} />}
    </span>
  );
}

export default function App() {
  const [catalog, setCatalog] = useState<Restaurant[]>([]);
  const [campus, setCampus] = useState<CampusConfig | null>(null);
  const campusRef = useRef<CampusConfig | null>(null);
  useEffect(() => {
    campusRef.current = campus;
  }, [campus]);
  const [campuses, setCampuses] = useState<CampusConfig[]>([]);
  const [campusId, setCampusId] = useState<string>(() =>
    storageRead("te-campus", ""),
  );
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [dismissedCampaigns, setDismissedCampaigns] = useState<string[]>(() =>
    storageRead("te-campaign-dismissed", []),
  );
  const [tab, setTab] = useState<Tab>(() => {
    const value = new URLSearchParams(location.search).get("tab");
    return value === "catalog" || value === "favorites" ? value : "home";
  });
  const [initialRecipeId, setInitialRecipeId] = useState<string | null>(() => {
    const id = new URLSearchParams(location.search).get("recipe");
    return id && RECIPES.some((recipe) => recipe.id === id) ? id : null;
  });
  const [ingredientOpen, setIngredientOpen] = useState(
    () => initialRecipeId !== null,
  );
  const [category, setCategory] = useState("全部");
  const [room, setRoom] = useState<Room | null>(null);
  const roomRef = useRef<Room | null>(null);
  const pendingVote = useRef<{
    code: string;
    round: number;
    submitted: number;
  } | null>(null);
  const queuedRoom = useRef<Room | null>(null);
  const celebrated = useRef("");
  const reducedMotion = useReducedMotion();
  const [saved, setSaved] = useState(() =>
    storageRead<{ code: string; endpoint: string } | null>("te-session", null),
  );
  const [restoring, setRestoring] = useState(!!saved);
  const [modal, setModal] = useState<Modal>(null);
  const [detail, setDetail] = useState<Restaurant | null>(null);
  const [connected, setConnected] = useState(false);
  const [networkError, setNetworkError] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [voteDirection, setVoteDirection] = useState<number | null>(null);
  const busyRef = useRef(false);
  const [toast, setToast] = useState("");
  const [name, setName] = useState(() => storageRead("te-name", "饭搭子"));
  const [joinCode, setJoinCode] = useState(
    () =>
      new URLSearchParams(location.search)
        .get("room")
        ?.toUpperCase()
        .slice(0, 6) ?? "",
  );
  const [filters, setFilters] = useState<Filters>({ ...DEFAULT_FILTERS });
  const [roomTheme, setRoomTheme] = useState<RoomTheme | null>(null);
  const [endpointInput, setEndpointInput] = useState(getEndpoint());
  const [favorites, setFavorites] = useState<string[]>(() =>
    storageRead("te-favorites", []),
  );
  const [qr, setQr] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const creationId = useRef(randomId());
  const [retryNonce, setRetryNonce] = useState(0);

  const notify = useCallback((message: string) => setToast(message), []);
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => setToast(""), 3200);
      return () => clearTimeout(t);
    }
  }, [toast]);
  useEffect(() => {
    const controller = new AbortController();
    fetch("/catalog.json", { signal: controller.signal })
      .then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
      })
      .then(setCatalog)
      .catch(() => {
        if (!controller.signal.aborted)
          setError("美食图鉴加载失败，请重新打开");
      });
    // Read the single-campus config first: a single-campus deployment (or a test
    // fixture) serves campus.json without campuses.json, and that explicit config
    // must win over the bundled multi-campus list.
    const singleCampus = fetch("/campus.json", { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((value) => (value?.name ? (value as CampusConfig) : null))
      .catch(() => null);

    singleCampus.then((single) => {
      if (controller.signal.aborted) return;
      if (single) {
        setCampus(single);
        campusRef.current = single;
      }
      const settle = (list: CampusConfig[]) => {
        if (controller.signal.aborted) return;
        if (!list.length && !single) return;
        setCampuses(mergeCampuses([], list, single));
      };
      request<{ campuses: CampusConfig[] }>(
        "/api/campuses",
        undefined,
        controller.signal,
      )
        .then((data) => {
          const apiList = Array.isArray(data.campuses) ? data.campuses : [];
          if (apiList.length) return settle(apiList);
          fetch("/campuses.json", { signal: controller.signal })
            .then((r) => (r.ok ? r.json() : null))
            .then((list) => settle(Array.isArray(list) ? list : []))
            .catch(() => settle([]));
        })
        .catch(() => {
          fetch("/campuses.json", { signal: controller.signal })
            .then((r) => (r.ok ? r.json() : null))
            .then((list) => settle(Array.isArray(list) ? list : []))
            .catch(() => settle([]));
        });
    });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (connected) {
      const controller = new AbortController();
      request<{ restaurants: Restaurant[] }>(
        "/api/restaurants",
        undefined,
        controller.signal,
      )
        .then((data) => {
          if (!controller.signal.aborted) setCatalog(data.restaurants);
        })
        .catch(() => {});
      return () => controller.abort();
    }
  }, [connected]);
  useEffect(() => {
    if (joinCode && !saved) setModal("join");
  }, []); // invitation opens the real join flow
  useEffect(() => {
    // A shared recipe opens the ingredient page once; drop the query so a
    // later reload starts from the home screen like every other entry.
    const params = new URLSearchParams(location.search);
    if (!params.has("recipe")) return;
    params.delete("recipe");
    const query = params.toString();
    history.replaceState(
      null,
      "",
      location.pathname + (query ? `?${query}` : ""),
    );
  }, []);
  useEffect(() => {
    storageWrite("te-favorites", favorites);
  }, [favorites]);
  useEffect(() => {
    if (room?.phase === "waiting") setFilters(room.filters);
  }, [room?.code, room?.round]);

  const acceptRoom = useCallback((next: Room) => {
    const old = roomRef.current;
    if (old && next.code === old.code && next.revision < old.revision) return;
    const pending = pendingVote.current;
    if (
      pending &&
      next.code === pending.code &&
      next.round === pending.round &&
      next.me.submitted > pending.submitted &&
      next.phase !== "closed"
    ) {
      if (!queuedRoom.current || next.revision >= queuedRoom.current.revision)
        queuedRoom.current = next;
      setConnected(true);
      setNetworkError("");
      return;
    }
    roomRef.current = next;
    setRoom(next);
    setConnected(true);
    setNetworkError("");
    setRestoring(false);
  }, []);

  useEffect(() => {
    let active = true;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        if (saved) {
          if (saved.endpoint !== getEndpoint())
            throw new ApiError(
              "连接地址已变化，请重新加入饭局",
              "ENDPOINT_CHANGED",
              410,
            );
          const response = await request<{ room: Room }>(
            `/api/rooms/${saved.code}`,
            undefined,
            abort.signal,
          );
          const next = response.room;
          const current = roomRef.current;
          // A slow response for a room the user already left must not reopen it,
          // and an unchanged revision must not re-render the whole app every tick.
          if (
            active &&
            next.code === saved.code &&
            (!current ||
              next.code !== current.code ||
              next.revision !== current.revision)
          )
            acceptRoom(next);
        } else {
          const health = await request<{ service: string }>(
            "/api/health",
            undefined,
            abort.signal,
          );
          if (active) {
            setConnected(health.service === "tonight-eats");
            setNetworkError("");
          }
        }
      } catch (e) {
        if (!active) return;
        const err = e as ApiError;
        setConnected(false);
        if (saved) {
          setRestoring(false);
          setNetworkError(err.message);
          if (err.status === 401) {
            resetDeviceToken();
            setSaved(null);
            storageWrite("te-session", null);
            setRoom(null);
            roomRef.current = null;
            notify("设备凭证已失效，已为你重新签发，请重新加入饭局");
          } else if ([403, 404, 410].includes(err.status)) {
            setSaved(null);
            storageWrite("te-session", null);
            setRoom(null);
            roomRef.current = null;
            notify(err.message);
          }
        }
      } finally {
        if (active)
          timer = setTimeout(
            poll,
            saved ? (document.hidden ? 5000 : 1300) : 7000,
          );
      }
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
      abort.abort();
    };
  }, [saved, acceptRoom, notify, retryNonce]);

  useEffect(() => {
    if (!room) return;
    const url = inviteUrl(room.code);
    let active = true;
    if (url)
      QRCode.toDataURL(url, {
        width: 200,
        margin: 1,
        color: { dark: "#322a25", light: "#ffffff" },
      })
        .then((value) => {
          if (active) setQr(value);
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [room?.code]);

  useEffect(() => {
    if (!native) return;
    const listener = NativeApp.addListener("backButton", () => {
      if (detail) setDetail(null);
      else if (modal) {
        if (!busyRef.current) {
          setModal(null);
          setError("");
        }
      } else if (roomRef.current) setModal("leave");
      else if (ingredientOpen) setIngredientOpen(false);
      else if (tab !== "home") setTab("home");
      else void NativeApp.minimizeApp();
    });
    return () => {
      void listener.then((l) => l.remove());
    };
  }, [modal, detail, tab, ingredientOpen]);

  useEffect(() => {
    if (!native || room?.phase !== "complete" || !room.result?.chosen) return;
    const key = `${room.code}:${room.round}`;
    if (celebrated.current === key) return;
    celebrated.current = key;
    void Haptics.notification({ type: NotificationType.Success }).catch(
      () => {},
    );
  }, [room?.code, room?.round, room?.phase, room?.result?.chosen]);

  function favorite(id: string) {
    setFavorites((list) =>
      list.includes(id) ? list.filter((i) => i !== id) : [...list, id],
    );
  }
  function openModal(next: Modal) {
    setError("");
    setModal(next);
  }
  function openCreate(theme: RoomTheme | null = null) {
    setRoomTheme(theme);
    openModal("create");
  }
  function openIngredients() {
    setInitialRecipeId(null);
    setIngredientOpen(true);
    window.scrollTo({ top: 0 });
  }
  async function action(fn: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      const err = e as ApiError;
      setError(err.message);
      if (err.code === "SETUP_REQUIRED") {
        setEndpointInput(getEndpoint());
        setModal("settings");
      }
      if (err.code === "STALE_ROUND" || err.code === "OUT_OF_ORDER")
        setRetryNonce((n) => n + 1);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  function enter(next: Room) {
    acceptRoom(next);
    const session = { code: next.code, endpoint: getEndpoint() };
    setSaved(session);
    storageWrite("te-session", session);
    storageWrite("te-name", name.trim());
    setModal(null);
    history.replaceState(null, "", location.pathname);
  }
  function exit() {
    setSaved(null);
    storageWrite("te-session", null);
    setRoom(null);
    roomRef.current = null;
    setError("");
    setNetworkError("");
    setModal(null);
    setTab("home");
  }
  async function choose(vote: boolean) {
    const current = roomRef.current;
    if (!current || busyRef.current) return;
    const restaurant = current.restaurants[current.me.submitted];
    if (!restaurant) return;
    await action(async () => {
      pendingVote.current = {
        code: current.code,
        round: current.round,
        submitted: current.me.submitted,
      };
      queuedRoom.current = null;
      setVoteDirection(vote ? 1 : -1);
      if (native)
        void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
      let confirmed: Room | null = null;
      try {
        [confirmed] = await Promise.all([
          roomRequest(`/api/rooms/${current.code}/choose`, {
            round: current.round,
            restaurantId: restaurant.id,
            vote,
          }),
          new Promise<void>((resolve) =>
            setTimeout(resolve, reducedMotion ? 80 : SWIPE_FLIGHT_MS),
          ),
        ]);
      } finally {
        pendingVote.current = null;
        const latest = queuedRoom.current as Room | null;
        queuedRoom.current = null;
        if (confirmed || latest)
          acceptRoom(
            !confirmed
              ? latest!
              : latest && latest.revision > confirmed.revision
                ? latest
                : confirmed,
          );
        setVoteDirection(null);
      }
    });
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify("已复制，发给饭搭子吧");
    } catch {
      openModal("help");
      notify("长按房间码或邀请链接即可复制");
    }
  }
  async function share() {
    if (!room) return;
    const url = inviteUrl(room.code);
    const text = `今晚吃啥？来一起选！饭局码：${room.code}`;
    try {
      if (native)
        await Share.share({
          title: "今晚吃啥？",
          text,
          url: url || undefined,
          dialogTitle: "叫上你的饭搭子",
        });
      else if (navigator.share)
        await navigator.share({ title: "今晚吃啥？", text, url });
      else await copy(url || text);
    } catch (e) {
      if ((e as Error).name !== "AbortError")
        notify("可以复制房间码或长按邀请链接分享");
    }
  }

  const current = room?.restaurants[room.me.submitted];
  const chosen = room?.restaurants.find((r) => r.id === room.result?.chosen);
  const matches =
    room?.restaurants.filter((r) => room.result?.matches.includes(r.id)) ?? [];
  const myLikes = room
    ? Object.values(room.me.choices).filter(Boolean).length
    : 0;
  const screen = room ? "room" : ingredientOpen ? "ingredients" : "home";
  const activeCampus =
    campuses.find((item) => item.id === campusId) ??
    campuses[0] ??
    campus ??
    campusFromCatalog(catalog);
  const campusCatalog =
    Array.isArray(activeCampus.catalogIds) && activeCampus.catalogIds.length
      ? catalog.filter((restaurant) =>
          activeCampus.catalogIds!.includes(restaurant.id),
        )
      : [];
  const catalogForCampus = campusCatalog.length ? campusCatalog : catalog;
  const catalogIsFallback = catalog.length > 0 && campusCatalog.length === 0;
  const realVendorCount = catalogForCampus.filter(
    (restaurant) => !restaurant.demo,
  ).length;
  const showDemoNote = catalogForCampus.some((restaurant) => restaurant.demo);
  const categories = categoryFacets(catalogForCampus, activeCampus);
  const regions = regionFacets(catalogForCampus, activeCampus);
  const activeCampaign =
    campaigns.find((item) => !dismissedCampaigns.includes(item.id)) ?? null;

  useEffect(() => {
    if (!activeCampus?.id) return;
    storageWrite("te-campus", activeCampus.id);
    setFilters((current) =>
      current.campusId === activeCampus.id
        ? current
        : { ...current, campusId: activeCampus.id },
    );
  }, [activeCampus?.id]);

  useEffect(() => {
    if (!activeCampus?.id) return;
    const controller = new AbortController();
    request<{ campaigns: Campaign[] }>(
      `/api/campaigns?campus=${encodeURIComponent(activeCampus.id)}`,
      undefined,
      controller.signal,
    )
      .then((data) => {
        if (!controller.signal.aborted && Array.isArray(data.campaigns))
          setCampaigns(data.campaigns);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [activeCampus?.id]);

  const openCampaign = (campaign: Campaign) => {
    if (campaign.linkType === "external") {
      window.open(campaign.linkUrl, "_blank", "noopener,noreferrer");
      return;
    }
    if (campaign.linkUrl === "ingredients") setIngredientOpen(true);
    else if (campaign.linkUrl === "create-room") openModal("create");
    else if (campaign.linkUrl === "join-room") openModal("join");
    else if (campaign.linkUrl === "catalog") {
      setTab("catalog");
      setCategory("全部");
    } else if (campaign.linkUrl === "community") {
      window.location.assign("/community.html");
    } else if (campaign.linkUrl === "community") {
      window.location.href = "/community.html";
    }
  };

  const dismissCampaign = (id: string) => {
    setDismissedCampaigns((list) => {
      const next = [...new Set([...list, id])];
      storageWrite("te-campaign-dismissed", next);
      return next;
    });
  };
  const chosenTarget = chosen ? navigationTarget(chosen, activeCampus) : null;
  const detailTarget = detail ? navigationTarget(detail, activeCampus) : null;
  const detailDistance = detail ? distanceLabel(detail, activeCampus) : null;
  const screenMotion = reducedMotion
    ? { initial: false as const, animate: {}, exit: {} }
    : {
        initial: { opacity: 0, y: 12, scale: 0.995 },
        animate: { opacity: 1, y: 0, scale: 1 },
        exit: { opacity: 0, y: -8, scale: 0.995 },
        transition: { duration: DURATION.base, ease: EASE_OUT },
      };

  return (
    <div className="app-surround">
      <aside className="desktop-note left-note">
        <span>
          GOOD FOOD,
          <br />
          BETTER TOGETHER.
        </span>
        <p>
          把纠结留给选择，
          <br />
          把快乐留给晚饭。
        </p>
        <span className="scribble">✳</span>
      </aside>
      <div
        className={`app-shell ${room?.phase === "choosing" ? "swipe-shell" : ""}`}
      >
        <AnimatePresence mode="popLayout" initial={false}>
        {screen === "home" && (
          <motion.div key="home" className="app-screen" {...screenMotion}>
          <>
            <header className="home-header">
              <button
                className="campus-button"
                onClick={() => openModal("campus")}
              >
                <span className="pin-icon">
                  <MapPin size={17} fill="currentColor" />
                </span>
                <span>{activeCampus.name}</span>
                <ChevronDown size={14} />
              </button>
              {native && (
                <button
                  className={`connection-button ${connected ? "connected" : ""}`}
                  aria-label="连接设置"
                  onClick={() => {
                    setEndpointInput(getEndpoint());
                    openModal("settings");
                  }}
                >
                  <Radio size={19} />
                  <span className="connection-dot" />
                </button>
              )}
            </header>
            {saved && (
              <div className="resume-strip">
                <Spinner />
                <span>
                  {restoring
                    ? "正在找回你的饭局…"
                    : "饭局暂时连不上，选择已保存"}
                </span>
                <button onClick={() => setRetryNonce((n) => n + 1)}>
                  重试
                </button>
              </div>
            )}
            <main
              className={`home-main ${tab !== "home" ? "library-main" : ""}`}
            >
              <motion.div
                key={tab}
                className="tab-panel"
                initial={reducedMotion ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: DURATION.fast, ease: EASE_OUT }}
              >
              {tab === "home" ? (
                <>
                  {activeCampaign && (
                    <aside className="campaign-banner" role="status">
                      {activeCampaign.image && (
                        <img
                          className="campaign-image"
                          src={activeCampaign.image}
                          alt=""
                        />
                      )}
                      <div className="campaign-copy">
                        <strong>{activeCampaign.title}</strong>
                        {activeCampaign.subtitle && (
                          <p>{activeCampaign.subtitle}</p>
                        )}
                      </div>
                      <button
                        className="campaign-cta"
                        onClick={() => openCampaign(activeCampaign)}
                      >
                        {activeCampaign.ctaLabel ?? "去看看"}
                      </button>
                      <button
                        className="campaign-close"
                        aria-label="关闭活动"
                        onClick={() => dismissCampaign(activeCampaign.id)}
                      >
                        ×
                      </button>
                    </aside>
                  )}
                  <section className="hero">
                    <div className="eyebrow">
                      <span /> 校园饭搭子集合啦
                    </div>
                    <h1>
                      今晚<span className="title-accent">吃</span>什么
                      <svg
                        className="title-underline"
                        viewBox="0 0 310 15"
                        aria-hidden="true"
                      >
                        <path d="M6 10 Q145 -2 300 7" />
                      </svg>
                    </h1>
                    <p className="hero-subtitle">
                      一个人不知道吃什么，
                      <br />
                      两个人不知道去哪吃
                    </p>
                    <div className="hero-illustration">
                      <img
                        src="/images/hero-bear.jpg"
                        alt="戴厨师帽的小熊和番茄饭搭子一起吃米饭"
                      />
                    </div>
                  </section>
                  <section className="dual-entry" aria-label="选择吃饭方式">
                    <button
                      className="ingredient-entry"
                      onClick={openIngredients}
                    >
                      <div className="entry-food-art">
                        <img src="/images/pan-art.jpg" alt="" />
                      </div>
                      <strong>食材合成</strong>
                      <small>选食材，智能合成菜谱</small>
                      <ChevronRight size={17} />
                    </button>
                    <button
                      className="friend-entry"
                      onClick={() => openCreate()}
                    >
                      <div className="entry-food-art friend-art">
                        <img src="/images/duo-bear.jpg" alt="" />
                      </div>
                      <strong>双人碰饭</strong>
                      <small>和朋友一起决定去哪吃</small>
                      <ChevronRight size={17} />
                    </button>
                  </section>
                  <section className="entry-actions" aria-label="开始一起选餐">
                    <button
                      className="create-button"
                      onClick={() => openCreate()}
                    >
                      <span className="entry-icon">
                        <Users size={27} />
                      </span>
                      <span>
                        <strong>发起饭局</strong>
                        <small>叫上饭搭子，答案一起找</small>
                      </span>
                      <ArrowUpRight size={25} />
                    </button>
                    <button
                      className="join-button"
                      onClick={() => openModal("join")}
                    >
                      <Ticket size={25} />
                      <strong>加入饭局</strong>
                      <span>输入朋友的饭局码</span>
                      <ChevronRight size={19} />
                    </button>
                  </section>
                  <p className="micro-copy">
                    <ShieldCheck size={13} /> 不用注册 <i /> 两个人，刚刚好{" "}
                    <i /> 免费一起吃
                  </p>
                  <section className="home-discover">
                    <div className="section-heading">
                      <div>
                        <span className="section-kicker">
                          LITTLE FOOD GUIDE
                        </span>
                        <h2>
                          先逛逛，有点饿了 <span>↗</span>
                        </h2>
                      </div>
                      <button
                        onClick={() => {
                          setCategory("全部");
                          setTab("catalog");
                        }}
                      >
                        全部美食
                        <ChevronRight size={14} />
                      </button>
                    </div>
                    <div className="food-rail">
                      {catalogForCampus.slice(0, 4).map((r) => (
                        <button
                          className="mini-food"
                          key={r.id}
                          onClick={() => setDetail(r)}
                        >
                          <div className="mini-image">
                            <FoodImage restaurant={r} />
                            {r.demo && <span className="tiny-demo">示例</span>}
                          </div>
                          <strong>{r.name}</strong>
                          <div>
                            <span>{r.category}</span>
                            <b>
                              {r.price > 0 ? (
                                <>
                                  ¥{r.price}
                                  <small>/人</small>
                                </>
                              ) : (
                                <small>价格待核实</small>
                              )}
                            </b>
                          </div>
                        </button>
                      ))}
                    </div>
                  </section>
                  {showDemoNote && <DemoNote small />}
                </>
              ) : (
                <>
                  <div className="library-heading">
                    <span className="section-kicker">
                      {tab === "favorites"
                        ? "YOUR LITTLE COLLECTION"
                        : "CAMPUS FOOD GUIDE"}
                    </span>
                    <h1>
                      {tab === "favorites"
                        ? "想吃的，都收好。"
                        : "今天想吃点什么？"}
                    </h1>
                    <p>
                      {tab === "favorites"
                        ? "收藏仅保存在这台设备，饭局选择依然由你决定。"
                        : realVendorCount
                          ? `${realVendorCount} 家真实商家（含待核实），等你和饭搭子慢慢探索。`
                          : `${catalogForCampus.length} 个示例灵感，等你和饭搭子慢慢探索。`}
                    </p>
                  </div>
                  <CategoryRail
                    categories={categories}
                    value={category}
                    onChange={setCategory}
                  />
                  <div className="food-grid">
                    {catalogForCampus
                      .filter(
                        (r) =>
                          (category === "全部" || category === r.category) &&
                          (tab !== "favorites" || favorites.includes(r.id)),
                      )
                      .map((r) => (
                        <article className="food-tile" key={r.id}>
                          <button
                            className="tile-open"
                            onClick={() => setDetail(r)}
                          >
                            <div className="tile-image">
                              <FoodImage restaurant={r} />
                              {r.demo && (
                                <span className="tiny-demo">示例</span>
                              )}
                            </div>
                            <div className="tile-info">
                              <strong>{r.name}</strong>
                              <span>
                                <MapPin size={11} />
                                {r.region}
                              </span>
                              <div className="tile-badges">
                                <VendorBadge kind={r.kind} />
                                <OpenBadge restaurant={r} />
                              </div>
                              <div>
                                <b>
                                  <PriceText restaurant={r} />
                                </b>
                                <span>{r.category}</span>
                              </div>
                              <DistanceText
                                restaurant={r}
                                campus={activeCampus}
                              />
                            </div>
                          </button>
                          <button
                            className={`favorite-button ${favorites.includes(r.id) ? "selected" : ""}`}
                            aria-label={`${favorites.includes(r.id) ? "取消收藏" : "收藏"}${r.name}`}
                            onClick={() => favorite(r.id)}
                          >
                            <Heart
                              size={17}
                              fill={
                                favorites.includes(r.id)
                                  ? "currentColor"
                                  : "none"
                              }
                            />
                          </button>
                        </article>
                      ))}
                  </div>
                  {tab === "favorites" &&
                    !catalogForCampus.some(
                      (r) =>
                        favorites.includes(r.id) &&
                        (category === "全部" || category === r.category),
                    ) && (
                      <div className="empty-library">
                        <Heart size={40} />
                        <h3>这一格，留给你的心动美食</h3>
                        <p>点点美食卡片上的爱心，想吃的就不会溜走。</p>
                        <button
                          className="text-button"
                          onClick={() => {
                            setCategory("全部");
                            setTab("catalog");
                          }}
                        >
                          去逛逛 <ArrowRight size={15} />
                        </button>
                      </div>
                    )}
                  {showDemoNote && <DemoNote />}
                </>
              )}
              </motion.div>
            </main>
            <nav className="bottom-nav" aria-label="主导航">
              {(
                [
                  { id: "home", icon: Home, label: "一起吃" },
                  { id: "catalog", icon: BookOpen, label: "美食图鉴" },
                  { id: "community", icon: MessageCircle, label: "饭搭子" },
                  { id: "favorites", icon: Heart, label: "我的收藏" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  className={tab === item.id ? "active" : ""}
                  aria-current={tab === item.id ? "page" : undefined}
                  onClick={() => {
                    if (item.id === "community") {
                      if (native && !getEndpoint()) {
                        setEndpointInput(getEndpoint());
                        openModal("settings");
                        return;
                      }
                      window.location.href = native
                        ? `${getEndpoint()}/community`
                        : "/community";
                      return;
                    }
                    setTab(item.id);
                    setCategory("全部");
                    window.scrollTo({ top: 0 });
                  }}
                >
                  <item.icon
                    size={22}
                    fill={
                      tab === item.id && item.id === "home"
                        ? "currentColor"
                        : "none"
                    }
                  />
                  <span>{item.label}</span>
                  <i />
                </button>
              ))}
            </nav>
          </>
          </motion.div>
        )}

        {screen === "ingredients" && (
          <motion.div key="ingredients" className="app-screen" {...screenMotion}>
            <IngredientPage
              initialRecipeId={initialRecipeId}
              catalog={catalogForCampus}
              campus={activeCampus}
              onStartRoom={(theme) => {
                setIngredientOpen(false);
                setInitialRecipeId(null);
                window.scrollTo({ top: 0 });
                openCreate(theme);
              }}
              onBack={() => {
                setIngredientOpen(false);
                setInitialRecipeId(null);
                window.scrollTo({ top: 0 });
              }}
            />
          </motion.div>
        )}
        {screen === "room" && room && (
          <motion.div key="room" className="app-screen" {...screenMotion}>
          <>
            <header
              className={`room-header ${room.phase === "choosing" ? "swipe-room-header" : ""}`}
            >
              <button
                className="icon-button"
                aria-label="离开饭局"
                onClick={() => openModal("leave")}
              >
                <ArrowLeft size={23} />
              </button>
              <div>
                <strong>
                  {room.phase === "waiting"
                    ? "饭搭子集合中"
                    : room.phase === "complete"
                      ? "双人碰饭"
                      : room.phase === "closed"
                        ? "饭局已结束"
                        : "双人碰饭"}
                </strong>
                {room.phase === "choosing" ? (
                  <span className="swipe-progress compact-count">
                    <b>
                      {Math.min(room.me.submitted + 1, room.restaurants.length)}
                      <span> / {room.restaurants.length}</span>
                    </b>
                  </span>
                ) : (
                  <span>
                    饭局 {room.code} <i /> 第 {room.round} 轮
                  </span>
                )}
              </div>
              <div
                className={
                  room.phase === "choosing"
                    ? "participant-status"
                    : "paired-avatars"
                }
              >
                {room.phase === "choosing" ? (
                  <>
                    <div className="paired-avatars">
                      <Avatar />
                      <Avatar guest empty={!room.partner} />
                    </div>
                    <small>{room.memberCount}人已加入</small>
                  </>
                ) : (
                  <>
                    <Avatar />
                    <Avatar guest empty={!room.partner} />
                  </>
                )}
              </div>
            </header>
            {room.theme && (
              <div className="room-theme-banner" role="status">
                <span>今晚主题</span>
                <b>{room.theme.name}</b>
                <small>牌组仍是符合筛选的商家</small>
              </div>
            )}
            {networkError && (
              <div className="network-banner" role="status">
                <WifiOff size={17} />
                <span>连接中断，已提交的选择已保存</span>
                <button onClick={() => setRetryNonce((n) => n + 1)}>
                  重连
                </button>
              </div>
            )}
            {error && !modal && (
              <div className="inline-error" role="alert">
                {error}
                <button onClick={() => setError("")} aria-label="关闭错误">
                  <X size={15} />
                </button>
              </div>
            )}

            {room.phase === "waiting" && (
              <main className="lobby-main">
                <div className="lobby-intro">
                  <span className="eyebrow">LET'S EAT TOGETHER</span>
                  <h1>
                    {room.partner
                      ? "饭搭子到齐，开选！"
                      : "晚饭的快乐，就差你。"}
                  </h1>
                  <p>
                    {room.partner
                      ? "各自悄悄选，找到都想吃的那一家。"
                      : "把饭局码发给朋友，一起解决世纪难题。"}
                  </p>
                </div>
                <div className="buddy-stage">
                  <div>
                    <Avatar guest={room.me.seat === 1} />
                    <b>{room.me.name}</b>
                    <span>我 · 已就位</span>
                  </div>
                  <span className="buddy-join">＋</span>
                  <div>
                    <Avatar guest={room.me.seat === 0} empty={!room.partner} />
                    <b>{room.partner?.name ?? "你的饭搭子"}</b>
                    <span>{room.partner ? "已加入，等开饭" : "虚位以待…"}</span>
                  </div>
                </div>
                <section className="invite-card">
                  <span className="section-kicker">YOUR DINNER CODE</span>
                  <button
                    className="room-code"
                    onClick={() => void copy(room.code)}
                    aria-label="复制饭局码"
                  >
                    {room.code}
                    <Copy size={19} />
                  </button>
                  <p>另一台手机输入这个码，即可加入</p>
                  <div className="invite-bottom">
                    {qr && <img src={qr} alt="饭局邀请二维码" />}
                    <div>
                      <button
                        className="primary compact"
                        onClick={() => void share()}
                      >
                        <Share2 size={16} />
                        邀请饭搭子
                      </button>
                      <button
                        className="text-button"
                        onClick={() => void copy(inviteUrl(room.code))}
                      >
                        <Link2 size={14} />
                        复制邀请链接
                      </button>
                    </div>
                  </div>
                  <span className="invite-link">{inviteUrl(room.code)}</span>
                </section>
                <button
                  className="filter-summary"
                  onClick={() => setShowFilters((v) => !v)}
                >
                  <SlidersHorizontal size={19} />
                  <span>
                    <b>这一局怎么吃</b>
                    <small>
                      人均 ¥{filters.maxPrice} 内 ·{" "}
                      {filters.region === "all" ? "全部区域" : filters.region} ·
                      最多 {filters.deckSize} 张
                    </small>
                  </span>
                  <ChevronDown size={18} />
                </button>
                {showFilters &&
                  (room.me.seat === 0 ? (
                    <FilterControls
                      value={filters}
                      onChange={setFilters}
                      categories={categories}
                      regions={regions}
                    />
                  ) : (
                    <p className="subtle centered">
                      条件由发起人设置，开始后双方会看到同一组卡片。
                    </p>
                  ))}
                <button
                  className="primary full"
                  disabled={
                    !room.partner || room.me.seat !== 0 || busy || !connected
                  }
                  onClick={() =>
                    void action(async () => {
                      const next = await roomRequest(
                        `/api/rooms/${room.code}/start`,
                        { round: room.round, filters },
                      );
                      acceptRoom(next);
                    })
                  }
                >
                  {busy ? <Spinner /> : <UtensilsCrossed size={20} />}
                  {room.me.seat !== 0
                    ? "等待发起人开始"
                    : !room.partner
                      ? "等饭搭子加入就开选"
                      : "人齐了，开始选餐"}
                  {room.partner && room.me.seat === 0 && (
                    <ArrowRight size={19} />
                  )}
                </button>
                <p className="privacy-line">
                  <ShieldCheck size={14} /> 两人独立选择，全部选完才揭晓交集
                </p>
                <DemoNote small />
              </main>
            )}

            {room.phase === "choosing" && (
              <main className="swipe-main">
                {current ? (
                  <>
                    <SwipeDeck
                      restaurants={room.restaurants.slice(
                        room.me.submitted,
                        room.me.submitted + 3,
                      )}
                      campus={activeCampus}
                      onChoose={choose}
                      busy={busy || !connected}
                      direction={voteDirection}
                      onDetail={() => setDetail(current)}
                    />
                    <div className="vote-actions">
                      <motion.button
                        disabled={busy || !connected}
                        whileTap={{ scale: 0.88, rotate: -6 }}
                        transition={{
                          type: "spring",
                          stiffness: 520,
                          damping: 22,
                        }}
                        className={`vote-no ${voteDirection === -1 ? "is-deciding" : ""}`}
                        onClick={() => void choose(false)}
                        aria-label="不吃这家"
                      >
                        <X size={37} strokeWidth={2.8} />
                        <span>不吃</span>
                      </motion.button>
                      <div className="vote-center">
                        <svg
                          className="swipe-arrows"
                          viewBox="0 0 130 42"
                          aria-hidden="true"
                        >
                          <path d="M25 35Q8 26 6 6M6 6L4 17M6 6L17 9M105 35Q122 26 124 6M124 6L113 9M124 6L126 17" />
                        </svg>
                        <b>
                          左滑不吃
                          <br />
                          右滑想吃
                        </b>
                        <small>{busy ? "正在保存…" : "选择只对自己可见"}</small>
                      </div>
                      <motion.button
                        disabled={busy || !connected}
                        whileTap={{ scale: 0.88, rotate: 6 }}
                        transition={{
                          type: "spring",
                          stiffness: 520,
                          damping: 22,
                        }}
                        className={`vote-yes ${voteDirection === 1 ? "is-deciding" : ""}`}
                        onClick={() => void choose(true)}
                        aria-label="想吃这家"
                      >
                        <Heart size={35} fill="currentColor" />
                        <span>想吃</span>
                      </motion.button>
                    </div>
                    <div className="partner-progress">
                      <span className="live-dot" />
                      {room.partner?.name ?? "饭搭子"}已选{" "}
                      {room.partner?.submitted ?? 0}/{room.restaurants.length}
                      <span className="private-label">
                        <ShieldCheck size={12} />
                        彼此保密
                      </span>
                      <span className="swipe-room-code">{room.code}</span>
                    </div>
                  </>
                ) : (
                  <section className="waiting-results">
                    <div className="waiting-orbit">
                      <Avatar />
                      <Heart size={32} fill="currentColor" />
                      <Avatar guest />
                    </div>
                    <span className="eyebrow">YOUR PICKS ARE SAVED</span>
                    <h1>你的心动，已送达。</h1>
                    <p>
                      你想吃的有 <b>{myLikes}</b> 家。
                      <br />
                      等饭搭子选完，一起揭晓晚饭答案。
                    </p>
                    <div className="waiting-peer">
                      <span>{room.partner?.name}正在选餐</span>
                      <b>
                        {room.partner?.submitted ?? 0} /{" "}
                        {room.restaurants.length}
                      </b>
                    </div>
                    <div className="progress-track">
                      <i
                        style={{
                          width: `${(100 * (room.partner?.submitted ?? 0)) / room.restaurants.length}%`,
                        }}
                      />
                    </div>
                    <p className="subtle">
                      可以暂时离开页面，回来后会自动继续。
                    </p>
                    <button
                      className="text-button"
                      onClick={() => setRetryNonce((n) => n + 1)}
                    >
                      <RotateCcw size={15} />
                      刷新进度
                    </button>
                  </section>
                )}
                <DemoNote small />
              </main>
            )}

            {room.phase === "complete" && (
              <main className="result-main">
                <MatchConfetti active={!!chosen} />
                <div className="result-head">
                  <span className="eyebrow">
                    {chosen
                      ? "IT’S A DELICIOUS MATCH!"
                      : "GREAT FOOD IS WORTH THE WAIT"}
                  </span>
                  <h1>
                    {chosen ? (
                      <>
                        今晚就吃这家<span>！</span>
                      </>
                    ) : (
                      <>
                        默契还差一小口<span>。</span>
                      </>
                    )}
                  </h1>
                  <p>
                    {chosen
                      ? `在 ${matches.length} 家共同心动里，帮你们抽到了这一家`
                      : "这一轮没有共同想吃的，换个条件再试试？"}
                  </p>
                </div>
                {chosen ? (
                  <>
                    <div className="match-seal">
                      <img
                        className="match-seal-art"
                        src="/images/duo-bear.jpg"
                        alt="小熊和番茄开心击掌"
                      />
                      <span className="match-ribbon">我们都想吃这个！</span>
                    </div>
                    <motion.section
                      initial={{ y: 36, rotate: -6, scale: 0.92, opacity: 0 }}
                      animate={{ y: 0, rotate: -2, scale: 1, opacity: 1 }}
                      transition={{
                        type: "spring",
                        stiffness: 270,
                        damping: 20,
                        delay: 0.1,
                      }}
                      className="winner-polaroid"
                    >
                      <div className="winner-image">
                        <FoodImage restaurant={chosen} loading="eager" />
                        <span>
                          <Check size={12} />
                          双人共同选择
                        </span>
                        <button
                          className={`favorite-button ${favorites.includes(chosen.id) ? "selected" : ""}`}
                          aria-label="收藏匹配餐馆"
                          onClick={() => favorite(chosen.id)}
                        >
                          <Heart
                            size={18}
                            fill={
                              favorites.includes(chosen.id)
                                ? "currentColor"
                                : "none"
                            }
                          />
                        </button>
                      </div>
                      <div className="winner-info">
                        <div>
                          <h2>{chosen.name}</h2>
                          <span className="price-pill">
                            <PriceText restaurant={chosen} />
                          </span>
                        </div>
                        <p>
                          <MapPin size={14} />
                          {chosen.region}
                          <span>{chosen.category}</span>
                        </p>
                        <div className="winner-badges">
                          <VendorBadge kind={chosen.kind} />
                          <OpenBadge restaurant={chosen} />
                          <VerifiedLine restaurant={chosen} />
                        </div>
                        <p className="winner-description">
                          {chosen.description}
                        </p>
                        <span className="polaroid-note">
                          {chosen.demo
                            ? "示例菜品 · 示意照片"
                            : "一起吃饭，就是好日子"}
                        </span>
                      </div>
                    </motion.section>
                    <button
                      className="location-card"
                      onClick={() => setDetail(chosen)}
                    >
                      <div className="location-icon">
                        <MapPin size={24} />
                      </div>
                      <span>
                        <b>{chosen.demo ? "示例位置" : chosen.region}</b>
                        <small>
                          {chosen.locationLabel ||
                            chosen.address ||
                            "位置待补充"}
                        </small>
                      </span>
                      <ChevronRight size={17} />
                    </button>
                    {chosenTarget?.url ? (
                      <a
                        className="primary full nav-link"
                        href={chosenTarget.url}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <Navigation size={20} fill="currentColor" />
                        {chosenTarget.label}
                      </a>
                    ) : (
                      <button
                        className="primary full"
                        onClick={() => setDetail(chosen)}
                      >
                        <MapPin size={20} />
                        查看店铺与位置说明
                        <ArrowRight size={18} />
                      </button>
                    )}
                    <p className="navigation-note">
                      {chosenTarget?.note ??
                        (chosen.demo
                          ? "这是示例餐馆，核实真实位置后即可开启导航。"
                          : "")}
                    </p>
                    {matches.length > 1 && (
                      <details className="other-matches">
                        <summary>
                          另外 {matches.length - 1} 家，你们也都想吃{" "}
                          <ChevronDown size={15} />
                        </summary>
                        <div>
                          {matches
                            .filter((r) => r.id !== chosen.id)
                            .map((r) => (
                              <button key={r.id} onClick={() => setDetail(r)}>
                                <FoodImage restaurant={r} />
                                <span>{r.name}</span>
                                <b>{r.price > 0 ? `¥${r.price}` : "价格待核实"}</b>
                                <ChevronRight size={14} />
                              </button>
                            ))}
                        </div>
                      </details>
                    )}
                  </>
                ) : (
                  <div className="no-match">
                    <div>
                      <Emote symbol="🍙" />
                      <span>…</span>
                      <Emote symbol="🍅" />
                    </div>
                    <h2>没关系，下一口就对味。</h2>
                    <p>
                      试试放宽预算、换个口味，
                      <br />
                      或者多选几张「想吃」。
                    </p>
                    <div className="no-match-stats">
                      <span>
                        你已认真选完 <b>{room.restaurants.length}</b> 张卡片
                      </span>
                      <ShieldCheck size={16} />
                    </div>
                  </div>
                )}
                <button
                  className="replay-button"
                  disabled={busy || room.me.replayReady || !connected}
                  onClick={() =>
                    void action(async () => {
                      acceptRoom(
                        await roomRequest(`/api/rooms/${room.code}/replay`, {
                          round: room.round,
                        }),
                      );
                    })
                  }
                >
                  {busy ? <Spinner /> : <RotateCcw size={19} />}
                  {room.me.replayReady
                    ? "已准备好，等饭搭子再来一轮"
                    : "再选一次"}
                </button>
                {room.partner?.replayReady && !room.me.replayReady && (
                  <p className="replay-invite">
                    饭搭子想再来一轮，点上方按钮就能一起开始。
                  </p>
                )}
                <button
                  className="text-button finish-button"
                  onClick={() => openModal("leave")}
                >
                  结束饭局，回到首页 <ArrowRight size={14} />
                </button>
                <DemoNote small />
              </main>
            )}
            {room.phase === "closed" && (
              <main className="closed-room">
                <span>
                  <Emote symbol="🍽" />
                </span>
                <h1>这一桌，先收好啦。</h1>
                <p>饭局已经结束，随时可以再约下一餐。</p>
                <button className="primary full" onClick={exit}>
                  回到首页
                </button>
              </main>
            )}
          </>
          </motion.div>
        )}
        </AnimatePresence>

        <AnimatePresence>
          {modal && (
            <Sheet
              title={
                modal === "create"
                  ? "约个饭，一起选。"
                  : modal === "join"
                    ? "饭搭子，我来啦！"
                    : modal === "campus"
                      ? "换所学校看看"
                      : modal === "settings"
                        ? "连接一下，就能一起吃。"
                      : modal === "leave"
                        ? "要先离开这一桌吗？"
                        : "关于这次校园饭局"
              }
              onClose={() => {
                if (!busyRef.current) {
                  setModal(null);
                  setError("");
                }
              }}
            >
              {(modal === "create" || modal === "join") && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void action(async () => {
                      if (modal === "create") {
                        const next = await roomRequest("/api/rooms", {
                          name: name.trim(),
                          filters,
                          requestId: creationId.current,
                          theme: roomTheme,
                        });
                        creationId.current = randomId();
                        enter(next);
                      } else {
                        if (joinCode.length !== 6)
                          throw new Error("输入朋友发来的 6 位饭局码");
                        enter(
                          await roomRequest(`/api/rooms/${joinCode}/join`, {
                            name: name.trim(),
                          }),
                        );
                      }
                    });
                  }}
                >
                  <p className="sheet-intro">
                    {modal === "create"
                      ? "创建双人饭局，把今天的晚饭交给两个人的默契。"
                      : "输入朋友发来的 6 位饭局码，一起找到心动美食。"}
                  </p>
                  <label className="field-label" htmlFor="name">
                    怎么称呼你
                  </label>
                  <input
                    id="name"
                    autoComplete="nickname"
                    maxLength={12}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="给自己取个昵称"
                    required
                    disabled={busy}
                  />
                  {modal === "create" && roomTheme && (
                    <div className="create-theme">
                      <span>今晚主题</span>
                      <b>{roomTheme.name}</b>
                      <button
                        type="button"
                        aria-label="移除饭局主题"
                        onClick={() => setRoomTheme(null)}
                      >
                        <X size={14} />
                      </button>
                    </div>
                  )}
                  {modal === "join" && (
                    <>
                      <label className="field-label" htmlFor="room-code">
                        朋友的饭局码
                      </label>
                      <input
                        id="room-code"
                        className="code-input"
                        value={joinCode}
                        onChange={(e) =>
                          setJoinCode(
                            e.target.value
                              .toUpperCase()
                              .replace(/[^A-Z2-9]/g, "")
                              .slice(0, 6),
                          )
                        }
                        placeholder="6 位饭局码"
                        autoCapitalize="characters"
                        autoComplete="off"
                        spellCheck={false}
                        maxLength={6}
                        required
                        disabled={busy}
                      />
                    </>
                  )}
                  {modal === "create" && (
                    <div className="create-tip">
                      <Users size={20} />
                      <span>
                        两个人，各自选。
                        <small>等双方全部选完，才揭晓共同答案。</small>
                      </span>
                    </div>
                  )}
                  {error && (
                    <p className="form-error" role="alert">
                      {error}
                    </p>
                  )}
                  <button
                    className="primary full"
                    disabled={
                      busy ||
                      !name.trim() ||
                      (modal === "join" && joinCode.length !== 6)
                    }
                  >
                    {busy ? (
                      <Spinner />
                    ) : modal === "create" ? (
                      <UtensilsCrossed size={20} />
                    ) : (
                      <Ticket size={20} />
                    )}
                    {modal === "create" ? "创建我的饭局" : "加入这桌饭局"}
                    <ArrowRight size={18} />
                  </button>
                  {native && !connected && (
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => {
                        setEndpointInput(getEndpoint());
                        openModal("settings");
                      }}
                    >
                      <Radio size={15} />
                      设置选餐服务地址
                    </button>
                  )}
                </form>
              )}
              {modal === "campus" && (
                <>
                  <p className="sheet-intro">
                    切换学校后，图鉴与双人牌组都会使用该学校的餐饮目录。
                  </p>
                  <div className="campus-list">
                    {campuses.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className={`campus-option ${item.id === activeCampus.id ? "active" : ""}`}
                        onClick={() => {
                          setCampusId(item.id);
                          setCategory("全部");
                          setTab("home");
                          setFilters((current) => ({
                            ...current,
                            campusId: item.id,
                          }));
                          setModal(null);
                        }}
                      >
                        <span>
                          <strong>{item.name}</strong>
                          <small>
                            {item.city} · {item.catalogIds?.length ?? 0} 家餐饮
                          </small>
                        </span>
                        {item.id === activeCampus.id && <Check size={18} />}
                      </button>
                    ))}
                  </div>
                  {campuses.length === 0 && (
                    <p className="subtle">还没有加载到学校列表，请刷新重试。</p>
                  )}
                  {catalogIsFallback && (
                    <p className="subtle">
                      这所学校还没有自己的餐饮目录，当前展示示例数据。
                    </p>
                  )}
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => setModal("help")}
                  >
                    查看校园说明
                  </button>
                </>
              )}
              {modal === "settings" && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void action(async () => {
                      if (saved)
                        throw new Error("先结束当前饭局，再更换服务地址");
                      const endpoint = validateEndpoint(endpointInput);
                      const health = await request<{ service: string }>(
                        "/api/health",
                        undefined,
                        undefined,
                        endpoint,
                      );
                      if (health.service !== "tonight-eats")
                        throw new Error("该地址没有运行「今晚吃啥」服务");
                      storageWrite("te-endpoint", endpoint);
                      setConnected(true);
                      setRetryNonce((n) => n + 1);
                      setModal(null);
                      notify("连接成功，叫上饭搭子吧");
                    });
                  }}
                >
                  <p className="sheet-intro">
                    两台手机连接同一个选餐服务，选择才能实时相遇。
                  </p>
                  <label className="field-label" htmlFor="endpoint">
                    服务地址
                  </label>
                  <input
                    id="endpoint"
                    type="url"
                    inputMode="url"
                    placeholder={
                      native ? "http://192.168.1.10:8787" : "留空使用当前网站"
                    }
                    value={endpointInput}
                    onChange={(e) => setEndpointInput(e.target.value)}
                    disabled={!!saved || busy}
                  />
                  <div className="connection-explainer">
                    <Radio size={20} />
                    <div>
                      <b>{connected ? "已连接选餐服务" : "还没连接到服务"}</b>
                      <p>
                        先在电脑启动配套服务，再让手机和电脑处于同一
                        Wi-Fi。将电脑显示的服务地址填在这里。
                      </p>
                      {!native && <p>从配套服务网站打开时，地址可以留空。</p>}
                    </div>
                  </div>
                  {saved && (
                    <>
                      <p className="subtle">
                        当前饭局进行中，结束后可更换服务地址。
                      </p>
                      {!room && (
                        <button
                          type="button"
                          className="text-button"
                          onClick={() => {
                            exit();
                            setModal("settings");
                          }}
                        >
                          清除本机恢复记录，重新连接
                        </button>
                      )}
                    </>
                  )}
                  {error && (
                    <p className="form-error" role="alert">
                      {error}
                    </p>
                  )}
                  <button className="primary full" disabled={busy || !!saved}>
                    {busy ? <Spinner /> : <Radio size={18} />}测试并保存连接
                  </button>
                  <p className="settings-footer">
                    今晚吃啥 · v0.1.1 · 双人校园 Demo
                  </p>
                </form>
              )}
              {modal === "leave" && (
                <>
                  <p className="sheet-intro">
                    结束后，这个饭局会同时关闭。饭搭子也会收到结束状态。
                  </p>
                  {error && (
                    <p className="form-error" role="alert">
                      {error}
                    </p>
                  )}
                  <button
                    className="primary full"
                    disabled={busy}
                    onClick={() =>
                      void action(async () => {
                        if (room && room.phase !== "closed")
                          await roomRequest(`/api/rooms/${room.code}/leave`, {
                            round: room.round,
                          });
                        exit();
                      })
                    }
                  >
                    {busy ? <Spinner /> : <Check size={18} />}结束这次饭局
                  </button>
                  <button
                    className="secondary full"
                    disabled={busy}
                    onClick={() => setModal(null)}
                  >
                    再待一会儿
                  </button>
                  {!connected && (
                    <>
                      <button className="text-button" onClick={exit}>
                        仅清除本机记录，返回首页
                      </button>
                      <p className="subtle centered">
                        服务暂不可达，这个操作不会结束另一台手机的饭局。
                      </p>
                    </>
                  )}
                </>
              )}
              {modal === "help" && (
                <>
                  <div className="about-mark">
                    <Emote symbol="🍙" />
                    <Heart size={23} fill="currentColor" />
                    <Emote symbol="🍅" />
                  </div>
                  <p className="sheet-intro">
                    {activeCampus.name}的双人选餐小实验。
                    <br />
                    发起饭局 → 邀请朋友 → 各自滑卡 → 找到共同想吃的。
                  </p>
                  <div className="about-points">
                    <p>
                      <ShieldCheck size={18} />
                      <span>
                        初期免费，不用注册。选择分别保存，匹配由服务端计算。
                      </span>
                    </p>
                    <p>
                      <MapPin size={18} />
                      <span>
                        {hasRealVendors(catalogForCampus)
                          ? `当前有 ${realVendorCount} 家真实商家（含待核实）；未核实记录不会开启导航，位置以现场为准。`
                          : `当前 ${catalogForCampus.length} 条餐饮都是示例，价格与区域仅演示；地址、距离与经纬度待实地核实。`}
                      </span>
                    </p>
                    <p>
                      <Coffee size={18} />
                      <span>
                        {hasRealVendors(catalogForCampus)
                          ? "真实商家照片均标注来源与授权；未核实的记录不会开启导航。"
                          : "照片是菜品示意，均非商家实拍。真实店铺资料可以在数据文件中替换。"}
                      </span>
                    </p>
                  </div>
                  {room && (
                    <>
                      <label className="field-label">
                        饭局码（可长按复制）
                      </label>
                      <div className="selectable-code">{room.code}</div>
                      <input
                        readOnly
                        value={inviteUrl(room.code)}
                        aria-label="饭局邀请链接"
                        onFocus={(e) => e.target.select()}
                      />
                    </>
                  )}
                  <button
                    className="primary full"
                    onClick={() => setModal(null)}
                  >
                    知道啦，去好好吃饭
                  </button>
                </>
              )}
            </Sheet>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {detail && (
            <Sheet title="把这一口，了解清楚。" onClose={() => setDetail(null)}>
              <div className="detail-hero">
                <FoodImage restaurant={detail} loading="eager" />
                <span>
                  {detail.demo ? "示例餐饮 · 示意图片" : detail.category}
                </span>
              </div>
              <div className="detail-title">
                <h2>{detail.name}</h2>
                <b>
                  <PriceText restaurant={detail} />
                </b>
              </div>
              <div className="detail-badges">
                <VendorBadge kind={detail.kind} />
                <OpenBadge restaurant={detail} />
                <VerifiedLine restaurant={detail} />
              </div>
              <p className="detail-description">{detail.description}</p>
              <div className="detail-tags">
                {detail.tags.map((t) => (
                  <span key={t}>{t}</span>
                ))}
              </div>
              <div className="detail-hours">
                <span className="detail-label">营业时间</span>
                <HoursList restaurant={detail} />
              </div>
              <div className="detail-location">
                <MapPin size={19} />
                <div>
                  <b>
                    {detail.region} · {detail.demo ? "示例位置" : "商家位置"}
                  </b>
                  <p>
                    {detail.locationLabel || detail.address || "位置待核实"}
                  </p>
                  <span>
                    {detailDistance ?? "距离待核实"}
                    {detail.floor ? ` · ${detail.floor}` : ""}
                    {detail.window ? ` · ${detail.window}` : ""}
                  </span>
                  {detail.locationNote && (
                    <small className="location-note">
                      {detail.locationNote}
                    </small>
                  )}
                </div>
              </div>
              {detail.demo && (
                <div className="data-notice">
                  <CircleHelp size={19} />
                  <p>
                    这是一条虚构的示例餐饮记录，价格与窗口仅用于展示。没有已核实的真实地址和坐标，因此暂不开启商家导航。
                  </p>
                </div>
              )}
              <button
                className="secondary full"
                onClick={() => favorite(detail.id)}
              >
                <Heart
                  size={18}
                  fill={favorites.includes(detail.id) ? "currentColor" : "none"}
                />
                {favorites.includes(detail.id)
                  ? "已加入我的收藏"
                  : "收藏这份心动"}
              </button>
              {detailTarget?.url && (
                <a
                  className="primary full nav-link"
                  href={detailTarget.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <Navigation size={18} />
                  {detailTarget.label}
                </a>
              )}
              {detailTarget?.note && (
                <p className="navigation-note">{detailTarget.note}</p>
              )}
              <PhotoCreditLine restaurant={detail} />
              {activeCampus.feedbackUrl && (
                <a
                  className="feedback-link"
                  href={activeCampus.feedbackUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  信息有误？告诉我们
                </a>
              )}
            </Sheet>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {toast && (
            <motion.div
              key={toast}
              className="toast"
              role="status"
              initial={{ y: 20, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ opacity: 0 }}
            >
              <Check size={17} />
              {toast}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      <aside className="desktop-note right-note">
        <div className="doodle-heart">♡</div>
        <span>
          两个人的选择，
          <br />
          同一份心动。
        </span>
        <small>TONIGHT EATS · CAMPUS EDITION</small>
        <ArrowDown size={27} />
      </aside>
    </div>
  );
}

function Sheet({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const titleId = useRef(`sheet-title-${Math.random().toString(36).slice(2)}`);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const scrollY = window.scrollY;
    const old = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const focus = setTimeout(() => {
      const root = container.current;
      if (!root) return;
      // Put the caret on the field people came here to fill in, not on Close.
      const field = root.querySelector<HTMLElement>(
        "input:not([type=hidden]),select,textarea",
      );
      (field ?? root.querySelector<HTMLElement>("button"))?.focus();
    }, 50);
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab" && container.current) {
        const elements = Array.from(
          container.current.querySelectorAll<HTMLElement>(
            'input:not(:disabled),button:not(:disabled),a[href],[tabindex="0"]',
          ),
        );
        const first = elements[0],
          last = elements[elements.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    }
    document.addEventListener("keydown", key);
    return () => {
      clearTimeout(focus);
      document.body.style.overflow = old;
      document.removeEventListener("keydown", key);
      previous?.focus({ preventScroll: true });
      window.scrollTo(0, scrollY);
    };
  }, []);
  return (
    <motion.div
      className="sheet-overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <motion.div
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId.current}
        ref={container}
        initial={{ y: 80 }}
        animate={{ y: 0 }}
        exit={{ y: 80 }}
        transition={{ type: "spring", damping: 30, stiffness: 340 }}
      >
        <div className="sheet-handle" />
        <div className="sheet-heading">
          <h2 id={titleId.current}>{title}</h2>
          <button
            className="icon-button"
            aria-label="关闭弹窗"
            onClick={onClose}
          >
            <X size={22} />
          </button>
        </div>
        {children}
      </motion.div>
    </motion.div>
  );
}

function FilterControls({
  value,
  onChange,
  categories,
  regions,
}: {
  value: Filters;
  onChange: (value: Filters) => void;
  categories: Array<{ name: string; emoji: string }>;
  regions: string[];
}) {
  return (
    <div className="filters">
      <label className="field-label">
        人均预算 <b>¥{value.maxPrice} 内</b>
      </label>
      <input
        type="range"
        min="10"
        max="60"
        step="5"
        aria-label="人均预算"
        value={value.maxPrice}
        onChange={(e) =>
          onChange({ ...value, maxPrice: Number(e.target.value) })
        }
      />
      <label className="field-label">想去哪儿吃</label>
      <div className="filter-chips">
        {["all", ...regions].map((r) => (
          <button
            key={r}
            className={`chip ${value.region === r ? "active" : ""}`}
            onClick={() => onChange({ ...value, region: r })}
          >
            {r === "all" ? "全部区域" : r}
          </button>
        ))}
      </div>
      <label className="field-label">
        想吃的类型 <small>不选就是都可以</small>
      </label>
      <div className="filter-chips">
        {categories.map((c) => (
          <button
            key={c.name}
            className={`chip ${value.categories.includes(c.name) ? "active" : ""}`}
            onClick={() =>
              onChange({
                ...value,
                categories: value.categories.includes(c.name)
                  ? value.categories.filter((i) => i !== c.name)
                  : [...value.categories, c.name],
              })
            }
          >
            <Emote symbol={c.emoji} /> {c.name}
          </button>
        ))}
      </div>
      <label className="field-label">这一轮滑几张</label>
      <div className="filter-chips">
        {[6, 12, 24].map((n) => (
          <button
            key={n}
            className={`chip ${value.deckSize === n ? "active" : ""}`}
            onClick={() => onChange({ ...value, deckSize: n })}
          >
            {n} 张{n === 12 ? " · 推荐" : ""}
          </button>
        ))}
      </div>
      <p className="subtle">符合筛选的餐饮不足时，会使用全部符合条件的卡片。</p>
    </div>
  );
}
