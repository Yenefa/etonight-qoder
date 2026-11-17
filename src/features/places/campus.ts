import type { CampusConfig } from "../../types";

/** Safe fallback until /campus.json arrives (or when a deployment is missing it). */
export const DEFAULT_CAMPUS: CampusConfig = {
  id: "zzist",
  name: "我的校园",
  city: "郑州",
  center: null,
  bounds: null,
  regions: [],
  categories: [],
  feedbackUrl: null,
  updatedAt: null,
  catalogIds: [],
};
