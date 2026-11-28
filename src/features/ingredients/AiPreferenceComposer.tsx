import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Sparkles } from "lucide-react";
import {
  AI_FLAVOR_LABELS,
  AI_INGREDIENT_LABELS,
  AI_STAPLE_LABELS,
  AI_UNSUPPORTED_LABELS,
} from "./ai-contract";
import type {
  AiParseResponse,
  AiPreferences,
  AiUnsupportedCode,
} from "./ai-contract";
import { createAiRequestId, parseAiPreferences } from "./ai-client";

type Props = {
  onApply: (preferences: AiPreferences) => void;
};

type Status = "idle" | "loading" | "ready" | "error";

const LOCAL_ONLY_ERROR = "AI 暂时不可用，请继续手动选择";

function safeErrorMessage(code: unknown): string {
  switch (code) {
    case "AI_DISABLED":
    case "AI_NOT_CONFIGURED":
      return LOCAL_ONLY_ERROR;
    case "AI_NO_PREFERENCES":
      return "没识别到可应用的偏好，请换一种说法，或继续手动选择";
    case "AI_DAILY_LIMIT":
      return "今天的 AI 解析次数用完啦，请继续手动选择";
    case "AI_RATE_LIMITED":
      return "操作有点频繁，请稍后再试，或继续手动选择";
    case "AI_TIMEOUT":
    case "NETWORK":
      return "AI 暂时连不上，请稍后再试，或继续手动选择";
    default:
      return LOCAL_ONLY_ERROR;
  }
}

function PreferenceGroup({ label, children }: { label: string; children: string }) {
  return (
    <div className="ai-preference-group" role="group" aria-label={label}>
      <span>{label}</span>
      <b>{children}</b>
    </div>
  );
}

export default function AiPreferenceComposer({ onApply }: Props) {
  const [text, setText] = useState("");
  const [requestId, setRequestId] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>("idle");
  const [preview, setPreview] = useState<AiParseResponse | null>(null);
  const [error, setError] = useState("");
  const [remaining, setRemaining] = useState<number | null>(null);
  const controller = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  const inputId = useId();
  const helpId = `${inputId}-help`;
  const countId = `${inputId}-count`;
  const errorId = `${inputId}-error`;
  const codePoints = [...text].length;
  const trimmedLength = [...text.trim()].length;
  const canSubmit = trimmedLength > 0 && trimmedLength <= 200 && status !== "loading";

  useEffect(() => () => {
    sequence.current += 1;
    controller.current?.abort();
  }, []);

  function invalidatePreview() {
    sequence.current += 1;
    controller.current?.abort();
    controller.current = null;
    setRequestId(null);
    setPreview(null);
    setError("");
    setStatus("idle");
  }

  function handleTextChange(value: string) {
    invalidatePreview();
    setText(value);
  }

  async function handleParse() {
    if (!canSubmit) return;
    const nextRequestId = requestId ?? createAiRequestId();
    const nextSequence = ++sequence.current;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setRequestId(nextRequestId);
    setStatus("loading");
    setPreview(null);
    setError("");

    try {
      const response = await parseAiPreferences(text, nextRequestId, abort.signal);
      if (nextSequence !== sequence.current) return;
      setPreview(response);
      setRemaining(response.usage.remaining);
      setStatus("ready");
    } catch (caught) {
      if (nextSequence !== sequence.current || abort.signal.aborted) return;
      setError(safeErrorMessage((caught as { code?: unknown })?.code));
      setStatus("error");
    } finally {
      if (nextSequence === sequence.current) controller.current = null;
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void handleParse();
  }

  function handleCancel() {
    invalidatePreview();
  }

  function handleApply() {
    if (status !== "ready" || !preview) return;
    onApply(preview.preferences);
    setPreview(null);
    setStatus("idle");
    setError("");
  }

  const describedBy = `${helpId} ${countId}${error ? ` ${errorId}` : ""}`;

  return (
    <section className="ai-composer" aria-labelledby={`${inputId}-title`}>
      <div className="ai-composer-heading">
        <span className="ai-composer-mark" aria-hidden="true"><Sparkles size={17} /></span>
        <div>
          <h2 id={`${inputId}-title`}>用一句话说想吃什么</h2>
          <p id={helpId}>只解析食材、忌口、主食和口味；确认后才会改动餐盘。</p>
        </div>
      </div>
      <form onSubmit={handleSubmit} noValidate>
        <label className="sr-only" htmlFor={inputId}>自然语言需求</label>
        <textarea
          id={inputId}
          value={text}
          onChange={(event) => handleTextChange(event.target.value)}
          placeholder="想吃番茄鸡蛋，清淡一点，不要牛肉"
          rows={3}
          autoComplete="off"
          aria-describedby={describedBy}
          aria-invalid={status === "error"}
        />
        <div className="ai-input-meta">
          <span>原始输入不会保存在本机</span>
          <span id={countId} className={trimmedLength > 200 ? "over-limit" : ""}>
            {codePoints}/200
          </span>
        </div>
        <div className="ai-composer-actions">
          <button
            type="submit"
            className="ai-parse-button"
            disabled={!canSubmit}
          >
            {status === "loading" ? "正在解析…" : "解析需求"}
          </button>
          {status === "loading" && (
            <button
              type="button"
              className="ai-cancel-button"
              onClick={handleCancel}
            >
              取消解析
            </button>
          )}
        </div>
      </form>

      {status === "loading" && (
        <p className="ai-loading" role="status">正在理解你的需求，请稍等。</p>
      )}
      {error && <p className="ai-error" id={errorId} role="alert">{error}</p>}

      {preview && (
        <section className="ai-preview" aria-label="偏好预览" aria-live="polite">
          <div className="ai-preview-title">
            <h3>先确认这盘</h3>
            <span>还没有应用</span>
          </div>
          <p className="ai-summary">{preview.summary}</p>
          <div className="ai-preference-grid">
            <PreferenceGroup label="想吃">
              {preview.preferences.ingredientIds.length
                ? preview.preferences.ingredientIds.map((id) => AI_INGREDIENT_LABELS[id]).join("、")
                : "无"}
            </PreferenceGroup>
            <PreferenceGroup label="忌口">
              {preview.preferences.avoidIngredientIds.length
                ? preview.preferences.avoidIngredientIds.map((id) => AI_INGREDIENT_LABELS[id]).join("、")
                : "无"}
            </PreferenceGroup>
            <PreferenceGroup label="主食">{AI_STAPLE_LABELS[preview.preferences.staple]}</PreferenceGroup>
            <PreferenceGroup label="口味">{AI_FLAVOR_LABELS[preview.preferences.flavor]}</PreferenceGroup>
          </div>
          {preview.unsupported.length > 0 && (
            <p className="ai-unsupported">
              <span>暂不支持</span>
              {preview.unsupported.map((code: AiUnsupportedCode) => (
                <b key={code}>{AI_UNSUPPORTED_LABELS[code]}</b>
              ))}
            </p>
          )}
          <p className="ai-quota">
            今日还可解析 {remaining ?? preview.usage.remaining} 次（每日上限 {preview.usage.dailyLimit} 次）
          </p>
          <div className="ai-preview-actions">
            <button type="button" className="ai-apply-button" onClick={handleApply}>
              应用到此餐盘
            </button>
            <button type="button" className="ai-cancel-button" onClick={handleCancel}>
              取消
            </button>
          </div>
        </section>
      )}
    </section>
  );
}
