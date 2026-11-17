export type VendorKind = "shop" | "stall" | "canteen";
export type LocationPrecision = "storefront" | "building" | "gate" | "landmark";
export type BusinessWindow = {
  days: number[];
  open: string;
  close: string;
};
export type CampusConfig = {
  id: string;
  name: string;
  city: string;
  center: {
    latitude: number;
    longitude: number;
    system: "GCJ02";
  } | null;
  bounds: {
    south: number;
    west: number;
    north: number;
    east: number;
  } | null;
  regions: string[];
  categories: Array<{ name: string; emoji: string }>;
  feedbackUrl: string | null;
  updatedAt: string | null;
  /** Restaurant ids that belong to this campus. Empty means "no slice yet". */
  catalogIds?: string[];
};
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
    source?: "amap_poi" | "field_gps" | "manual_pin";
    accuracyMeters?: number | null;
  } | null;
  verification: {
    status: "demo" | "verified" | "pending";
    source: string | null;
    verifiedAt: string | null;
    method?: "site_visit" | "amap_poi" | "vendor_contact";
  };
  imageSource: {
    provider: string;
    url: string;
    kind: string;
    note: string;
    license?: string | null;
    takenAt?: string | null;
  };
  kind?: VendorKind;
  priceMax?: number | null;
  hours?: BusinessWindow[];
  hoursNote?: string | null;
  locationPrecision?: LocationPrecision;
  locationNote?: string | null;
  servesRecipeIds?: string[];
};

export type Filters = {
  maxPrice: number;
  region: string;
  categories: string[];
  deckSize: number;
  /** Campus whose catalog slice this room is drawn from. */
  campusId?: string | null;
};
export type Campaign = {
  id: string;
  title: string;
  subtitle?: string | null;
  image?: string | null;
  ctaLabel?: string | null;
  linkType: "internal" | "external";
  linkUrl: string;
  campusId?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  priority?: number;
  enabled?: boolean;
};
export type RoomTheme = { recipeId: string; name: string };
export type Room = {
  code: string;
  phase: "waiting" | "choosing" | "complete" | "closed";
  round: number;
  revision: number;
  expiresAt: number;
  filters: Filters;
  theme: RoomTheme | null;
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
  campusId: null,
};
