import { request } from "../../api";
import {
  validateAiParseRequest,
  validateAiParseResponse,
} from "./ai-contract";
import type { AiParseResponse } from "./ai-contract";

function randomHex(byteLength: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(byteLength)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/** A fresh id is created for new text; the component retains it for retries. */
export function createAiRequestId(): string {
  const uuid = typeof crypto.randomUUID === "function"
    ? crypto.randomUUID().replaceAll("-", "")
    : "";
  return /^[A-Za-z0-9_-]{16,128}$/.test(uuid) ? uuid : randomHex(16);
}

export async function parseAiPreferences(
  text: string,
  requestId: string,
  signal?: AbortSignal,
): Promise<AiParseResponse> {
  const payload = validateAiParseRequest({ requestId, text });
  const response = await request<unknown>("/api/ai/preferences/parse", payload, signal, undefined, 25_000);
  return validateAiParseResponse(response, payload.requestId);
}
