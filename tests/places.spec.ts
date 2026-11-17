import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import type { CampusConfig, Restaurant } from "../src/types";
import {
  formatDistance,
  distanceLabel,
  haversineMeters,
} from "../src/features/places/distance";
import { formatHoursWindow, openState } from "../src/features/places/hours";
import { navigationTarget } from "../src/features/places/navigation";
import {
  categoryFacets,
  regionFacets,
} from "../src/features/places/facets";

const read = <T>(path: string): T =>
  JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const campus = read<CampusConfig>("./fixtures/campus.pilot.json");
const catalog = read<Restaurant[]>("./fixtures/catalog.pilot.json");
const byId = (id: string) => catalog.find((vendor) => vendor.id === id)!;

// 2026-11-17 is a Tuesday; these instants are Shanghai local time.
const tuesdayNoon = new Date("2026-11-17T04:00:00Z");
const tuesdayLate = new Date("2026-11-17T15:00:00Z");
const wednesdayOneAm = new Date("2026-11-17T17:00:00Z");

test.describe("business hours", () => {
  const daily = [
    { days: [0, 1, 2, 3, 4, 5, 6], open: "10:00", close: "22:00" },
  ];
  const split = [
    { days: [1, 2, 3, 4, 5], open: "10:30", close: "13:30" },
    { days: [1, 2, 3, 4, 5], open: "17:00", close: "20:30" },
  ];

  test("open, closed and next opening are computed in Asia/Shanghai", () => {
    const open = openState(tuesdayNoon, daily);
    expect(open.state).toBe("open");
    expect(open.label).toBe("营业中");
    expect(open.detail).toContain("22:00");

    const closed = openState(tuesdayLate, daily);
    expect(closed.state).toBe("closed");
    expect(closed.detail).toContain("明天 10:00");

    const morning = openState(new Date("2026-11-17T01:00:00Z"), daily);
    expect(morning.detail).toContain("今天 10:00");
  });

  test("overnight windows count the previous day", () => {
    const late = [{ days: [2], open: "22:00", close: "02:00" }];
    expect(openState(tuesdayLate, late).state).toBe("open");
    expect(openState(wednesdayOneAm, late).state).toBe("open");
    expect(openState(new Date("2026-11-17T19:00:00Z"), late).state).toBe(
      "closed",
    );
  });

  test("unknown hours never pretend to be closed", () => {
    const state = openState(tuesdayNoon, []);
    expect(state.state).toBe("unknown");
    expect(state.label).toBe("营业时间待核实");
  });

  test("split windows and weekday ranges render readably", () => {
    expect(formatHoursWindow(split[0])).toBe("周一至周五 10:30–13:30");
    expect(formatHoursWindow(split[1])).toBe("周一至周五 17:00–20:30");
    expect(formatHoursWindow(daily[0])).toBe("每天 10:00–22:00");
  });
});

test.describe("distance from campus centre", () => {
  test("haversine and formatting stay honest", () => {
    const meters = haversineMeters(34.75, 113.62, 34.7505, 113.621);
    expect(meters).toBeGreaterThan(20);
    expect(meters).toBeLessThan(200);
    expect(formatDistance(57)).toBe("不到 100 米");
    expect(formatDistance(180)).toBe("180 米");
    expect(formatDistance(1500)).toBe("1.5 公里");
  });

  test("distance label names the campus centre, never the user", () => {
    expect(distanceLabel(byId("pilot-shop"), campus)).toContain(
      "距校区中心",
    );
    expect(distanceLabel(byId("pilot-canteen"), campus)).toBeNull();
  });
});

test.describe("honest navigation", () => {
  test("verified storefront gets a walking route", () => {
    const target = navigationTarget(byId("pilot-shop"), campus);
    expect(target.mode).toBe("storefront");
    expect(target.label).toBe("步行导航到店");
    expect(target.url).toContain("uri.amap.com/navigation");
    expect(target.url).toContain("mode=walk");
  });

  test("stalls go to the gate and repeat the on-site warning", () => {
    const target = navigationTarget(byId("pilot-stall"), campus);
    expect(target.mode).toBe("landmark");
    expect(target.label).toContain("东门夜市入口");
    expect(target.note).toContain("位置以现场为准");
    expect(target.url).toContain("uri.amap.com/navigation");
  });

  test("canteen windows do not pretend to be a storefront", () => {
    const target = navigationTarget(byId("pilot-canteen"), campus);
    expect(target.mode).toBe("none");
    expect(target.url).toBeNull();
    expect(target.label).toBe("食堂档口");
  });

  test("pending and demo records stay unnavigable", () => {
    expect(navigationTarget(byId("pilot-pending"), campus).mode).toBe("none");
    expect(navigationTarget(byId("pilot-pending"), campus).label).toBe(
      "位置待核实",
    );
    const demo = { ...byId("pilot-shop"), demo: true };
    expect(navigationTarget(demo, campus).mode).toBe("none");
  });

  test("address-only shops fall back to AMap search", () => {
    const shop = {
      ...byId("pilot-shop"),
      coordinates: null,
    };
    const target = navigationTarget(shop, campus);
    expect(target.mode).toBe("search");
    expect(target.url).toContain("uri.amap.com/search");
    expect(target.label).toContain("搜索");
  });

  test("a stall without coordinates searches its landmark", () => {
    const stall = {
      ...byId("pilot-stall"),
      coordinates: null,
    };
    const target = navigationTarget(stall, campus);
    expect(target.mode).toBe("search");
    expect(target.note).toContain("位置以现场为准");
  });
});

test.describe("dynamic filters", () => {
  test("regions follow campus order and keep unknown data discoverable", () => {
    expect(regionFacets(catalog, campus)).toEqual([
      "校园食堂",
      "东门夜市",
      "校园周边",
    ]);
    const extra = {
      ...byId("pilot-shop"),
      id: "extra",
      region: "新区域",
    };
    expect(regionFacets([...catalog, extra], campus)).toContain("新区域");
  });

  test("categories carry counts and configured emoji", () => {
    const facets = categoryFacets(catalog, campus);
    expect(facets.map((facet) => facet.name)).toEqual([
      "面食",
      "米饭",
      "小吃",
      "火锅",
    ]);
    expect(facets.find((facet) => facet.name === "小吃")?.count).toBe(1);
    expect(facets.find((facet) => facet.name === "小吃")?.emoji).toBe("🍗");
  });
});
