import type { CampusConfig, Restaurant } from "../../types";

export type NavigationMode = "storefront" | "landmark" | "search" | "none";

export type NavigationTarget = {
  mode: NavigationMode;
  url: string | null;
  label: string;
  note: string;
};

const SRC = "tonighteats";

function cityOf(campus: CampusConfig) {
  return campus.city?.trim() || "郑州";
}

export function amapSearchUrl(keyword: string, city: string) {
  return `https://uri.amap.com/search?keyword=${encodeURIComponent(keyword)}&city=${encodeURIComponent(city || "郑州")}&src=${SRC}&callnative=1`;
}

function amapWalkUrl(
  longitude: number,
  latitude: number,
  name: string,
) {
  return `https://uri.amap.com/navigation?to=${longitude},${latitude},${encodeURIComponent(name)}&mode=walk&coordinate=gaode&src=${SRC}&callnative=1`;
}

/**
 * Navigation is only honest when the record has been verified. Stalls navigate
 * to a gate/landmark, never to an invented storefront pin.
 */
export function navigationTarget(
  restaurant: Restaurant,
  campus: CampusConfig,
): NavigationTarget {
  const verified =
    !restaurant.demo &&
    restaurant.verification.status === "verified" &&
    Boolean(restaurant.verification.source) &&
    Boolean(restaurant.verification.verifiedAt);
  if (!verified) {
    return {
      mode: "none",
      url: null,
      label: "位置待核实",
      note: "这家店的信息还没有完成核实，暂不开启导航。",
    };
  }
  const kind = restaurant.kind ?? "shop";
  if (kind === "canteen") {
    return {
      mode: "none",
      url: null,
      label: "食堂档口",
      note: restaurant.locationNote ?? "按楼层和窗口找过去就好。",
    };
  }
  const coordinates = restaurant.coordinates;
  const hasCoordinates =
    coordinates !== null &&
    coordinates.system === "GCJ02" &&
    Number.isFinite(coordinates.latitude) &&
    Number.isFinite(coordinates.longitude) &&
    Math.abs(coordinates.latitude) <= 90 &&
    Math.abs(coordinates.longitude) <= 180;
  const isStall = kind === "stall";
  const precision =
    restaurant.locationPrecision ?? (isStall ? "gate" : "storefront");
  const isLandmark = isStall || precision === "gate" || precision === "landmark";

  if (hasCoordinates) {
    if (isLandmark) {
      const place = restaurant.locationLabel || restaurant.address || "校门附近";
      return {
        mode: "landmark",
        url: amapWalkUrl(
          coordinates.longitude,
          coordinates.latitude,
          restaurant.name,
        ),
        label: `导航到${place}`,
        note: [restaurant.locationNote, "摊位位置以现场为准"]
          .filter(Boolean)
          .join("；"),
      };
    }
    return {
      mode: "storefront",
      url: amapWalkUrl(
        coordinates.longitude,
        coordinates.latitude,
        restaurant.name,
      ),
      label:
        precision === "building" ? "步行导航到楼下" : "步行导航到店",
      note: restaurant.locationNote ?? "到店前可先确认当天营业状态。",
    };
  }

  if (isLandmark) {
    if (restaurant.locationLabel) {
      const keyword = [campus.name, restaurant.locationLabel, restaurant.name]
        .filter(Boolean)
        .join(" ");
      return {
        mode: "search",
        url: amapSearchUrl(keyword, cityOf(campus)),
        label: "搜索校门位置",
        note: [restaurant.locationNote, "摊位位置以现场为准"]
          .filter(Boolean)
          .join("；"),
      };
    }
    return {
      mode: "none",
      url: null,
      label: "摊位位置待补充",
      note: restaurant.locationNote ?? "摊主位置会变动，暂不生成导航。",
    };
  }

  if (restaurant.address) {
    return {
      mode: "search",
      url: amapSearchUrl(
        `${restaurant.name} ${restaurant.address}`,
        cityOf(campus),
      ),
      label: "在高德地图搜索位置",
      note: "没有精确坐标，按店名和地址搜索。",
    };
  }

  return {
    mode: "none",
    url: null,
    label: "位置待核实",
    note: "暂时没有可用的地址或坐标。",
  };
}
