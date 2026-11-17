import { Capacitor } from "@capacitor/core";
import type { Room } from "./types";

export const native = Capacitor.isNativePlatform();
// The Python reference backend serves /api. The Qoder Sites build is served by an
// Edge Function under /functions/v1/app, so only the prefix differs; routes and
// payloads stay identical.
const SITES = import.meta.env.VITE_BACKEND === "sites";
const apiPath = (path: string) =>
  SITES && path.startsWith("/api") ? `/functions/v1/app/api${path.slice(4)}` : path;
export function randomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
    n.toString(16).padStart(2, "0"),
  ).join("");
}
export function storageRead<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
}
export function storageWrite(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Private mode, disabled WebView storage or a full quota must not take the
    // whole app down: the in-memory token still lets this tab keep working.
  }
}
let token = storageRead("te-device", "");
if (!token) {
  token = randomId();
  storageWrite("te-device", token);
}
// A rejected credential would otherwise be retried forever with the same value.
export function resetDeviceToken() {
  token = randomId();
  storageWrite("te-device", token);
  return token;
}
export function getEndpoint() {
  return storageRead("te-endpoint", "");
}
export function validateEndpoint(value: string) {
  if (!value.trim() && !native) return "";
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("请输入完整地址，例如 http://192.168.1.10:8787");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !["", "/"].includes(url.pathname)
  )
    throw new Error("服务地址只需填写 http(s)://主机:端口");
  return url.origin;
}
export class ApiError extends Error {
  constructor(
    message: string,
    public code: string,
    public status: number,
  ) {
    super(message);
  }
}
export async function request<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  endpoint = getEndpoint(),
): Promise<T> {
  if (native && !endpoint)
    throw new ApiError(
      "先连接选餐服务，就能和饭搭子一起玩啦",
      "SETUP_REQUIRED",
      0,
    );
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 9000);
  try {
    const response = await fetch(`${endpoint}${apiPath(path)}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(SITES ? { "x-device-token": token } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    let data: { error?: string; code?: string };
    try {
      data = await response.json();
    } catch {
      throw new ApiError(
        "这个地址没有运行选餐服务，请检查地址和端口",
        "WRONG_SERVER",
        response.status,
      );
    }
    if (!response.ok)
      throw new ApiError(
        data.error ?? "操作失败，请稍后再试",
        data.code ?? "ERROR",
        response.status,
      );
    return data as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (signal?.aborted) throw e;
    throw new ApiError(
      "暂时连不上选餐服务。请确认服务已启动，且两台手机使用同一服务地址。",
      "NETWORK",
      0,
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}
export async function roomRequest(path: string, body?: unknown) {
  return (await request<{ room: Room }>(path, body)).room;
}

export function inviteUrl(code: string) {
  const base = getEndpoint() || (native ? "" : location.origin);
  return base ? `${base}/?room=${encodeURIComponent(code)}` : "";
}

export function navigationUrl(r: import("./types").Restaurant) {
  if (
    r.demo ||
    r.verification.status !== "verified" ||
    !r.verification.source ||
    !r.verification.verifiedAt
  )
    return null;
  const c = r.coordinates;
  if (
    c &&
    c.system === "GCJ02" &&
    Number.isFinite(c.latitude) &&
    Number.isFinite(c.longitude) &&
    Math.abs(c.latitude) <= 90 &&
    Math.abs(c.longitude) <= 180
  ) {
    return `https://uri.amap.com/marker?position=${c.longitude},${c.latitude}&name=${encodeURIComponent(r.name)}&src=tonighteats&coordinate=gaode&callnative=1`;
  }
  if (r.address)
    return `https://uri.amap.com/search?keyword=${encodeURIComponent(r.name + " " + r.address)}&city=${encodeURIComponent("郑州")}&src=tonighteats&callnative=1`;
  return null;
}
