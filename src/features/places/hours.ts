import type { BusinessWindow } from "../../types";

export type OpenState = {
  state: "open" | "closed" | "unknown";
  label: string;
  detail: string;
};

const WEEKDAY: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};
const DAY_NAME = ["日", "一", "二", "三", "四", "五", "六"];

function toMinutes(value: string) {
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}

function shanghaiNow(now: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const weekday = parts.find((part) => part.type === "weekday")?.value ?? "Mon";
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? "0");
  const minute = Number(
    parts.find((part) => part.type === "minute")?.value ?? "0",
  );
  return {
    day: WEEKDAY[weekday] ?? 0,
    minutes: (hour % 24) * 60 + minute,
  };
}

function windowContains(
  window: BusinessWindow,
  day: number,
  minutes: number,
) {
  const open = toMinutes(window.open);
  const close = toMinutes(window.close);
  if (open < close) {
    return window.days.includes(day) && minutes >= open && minutes < close;
  }
  // Crossing midnight: today's window runs into the next day.
  if (window.days.includes(day) && minutes >= open) return true;
  const previousDay = (day + 6) % 7;
  return window.days.includes(previousDay) && minutes < close;
}

function matchingWindow(
  windows: BusinessWindow[],
  day: number,
  minutes: number,
) {
  return windows.find((window) => windowContains(window, day, minutes));
}

function nextOpening(
  windows: BusinessWindow[],
  day: number,
  minutes: number,
) {
  for (let offset = 0; offset <= 7; offset += 1) {
    const today = (day + offset) % 7;
    for (const window of windows) {
      if (!window.days.includes(today)) continue;
      const open = toMinutes(window.open);
      if (offset === 0 && open <= minutes) continue;
      const when =
        offset === 0 ? "今天" : offset === 1 ? "明天" : `周${DAY_NAME[today]}`;
      return `${when} ${window.open} 开门`;
    }
  }
  return "";
}

export function openState(
  now: Date = new Date(),
  windows: BusinessWindow[] = [],
): OpenState {
  if (!windows.length)
    return {
      state: "unknown",
      label: "营业时间待核实",
      detail: "商家还没有提供可靠的营业时间。",
    };
  const { day, minutes } = shanghaiNow(now);
  const window = matchingWindow(windows, day, minutes);
  if (window) {
    const open = toMinutes(window.open);
    const close = toMinutes(window.close);
    const closesNextDay = close <= open;
    return {
      state: "open",
      label: "营业中",
      detail: `${closesNextDay ? "次日 " : ""}${window.close} 打烊`,
    };
  }
  const next = nextOpening(windows, day, minutes);
  return {
    state: "closed",
    label: "已打烊",
    detail: next ? `下次 ${next}` : "近期没有营业时段",
  };
}

function dayLabel(days: number[]) {
  const sorted = [...new Set(days)].sort((a, b) => a - b);
  if (sorted.length === 7) return "每天";
  if (
    sorted.length === 5 &&
    sorted[0] === 1 &&
    sorted[4] === 5
  )
    return "周一至周五";
  if (sorted.length === 2 && sorted[0] === 0 && sorted[1] === 6)
    return "周末";
  if (sorted.length === 6 && !sorted.includes(0)) return "周一至周六";
  return sorted.map((day) => `周${DAY_NAME[day]}`).join("、");
}

export function formatHoursWindow(window: BusinessWindow) {
  return `${dayLabel(window.days)} ${window.open}–${window.close}`;
}

export function hoursSummary(windows: BusinessWindow[] = []) {
  return windows.map(formatHoursWindow).join("；");
}
