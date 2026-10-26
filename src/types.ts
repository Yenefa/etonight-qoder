export type Restaurant = {
  id: string;
  name: string;
  category: string;
  region: string;
  price: number;
  currency: string;
  image: string;
  description: string;
  tags: string[];
  demo: boolean;
  locationLabel: string;
  address: string | null;
  floor: string | null;
  window: string | null;
  distanceMeters: number | null;
  coordinates: {
    latitude: number;
    longitude: number;
    system: "GCJ02" | "WGS84";
  } | null;
  verification: {
    status: "demo" | "verified" | "pending";
    source: string | null;
    verifiedAt: string | null;
  };
  imageSource: { provider: string; url: string; kind: string; note: string };
};

export type Filters = {
  maxPrice: number;
  region: string;
  categories: string[];
  deckSize: number;
};
export type Room = {
  code: string;
  phase: "waiting" | "choosing" | "complete" | "closed";
  round: number;
  revision: number;
  expiresAt: number;
  filters: Filters;
  memberCount: number;
  restaurants: Restaurant[];
  me: {
    seat: number;
    name: string;
    choices: Record<string, boolean>;
    submitted: number;
    replayReady: boolean;
  };
  partner: { name: string; submitted: number; replayReady: boolean } | null;
  result: { matches: string[]; chosen: string | null } | null;
};
export const DEFAULT_FILTERS: Filters = {
  maxPrice: 40,
  region: "all",
  categories: [],
  deckSize: 12,
};
export const CATEGORIES = [
  "面食",
  "米饭",
  "西式",
  "小吃",
  "火锅",
  "轻食",
  "饮品",
  "甜品",
];
export const REGIONS = ["校园食堂", "校园周边", "休闲小站"];
