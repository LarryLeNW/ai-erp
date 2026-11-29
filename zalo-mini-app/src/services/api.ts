import type { AlertItem, AssistantResponse, AuthResponse } from "../types";

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) || "";

export function getApiUrl(path: string): string {
  if (path.startsWith("data:") || path.startsWith("http://") || path.startsWith("https://")) {
    return path;
  }
  return `${API_BASE}${path}`;
}

export function getWsUrl(pathWithQuery: string): string {
  if (API_BASE) {
    const wsBase = API_BASE.replace(/^http/, "ws");
    return `${wsBase}${pathWithQuery}`;
  }
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}${pathWithQuery}`;
}

async function postAuthJson(path: string, payload: Record<string, unknown>): Promise<AuthResponse> {
  const res = await fetch(getApiUrl(path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Đăng nhập ERP thất bại");
  }
  return res.json();
}

export function linkErpAccount(payload: {
  zalo_user_id?: string;
  zalo_access_token?: string;
  erp_employee_code: string;
  password: string;
}): Promise<AuthResponse> {
  return postAuthJson("/api/auth/link-erp", payload);
}

export function loginWebErp(payload: {
  erp_employee_code: string;
  password: string;
}): Promise<AuthResponse> {
  return postAuthJson("/api/auth/login", payload);
}

export async function sendChatText(
  token: string,
  message: string,
  sessionId: string,
  qrCode?: string | null,
): Promise<AssistantResponse> {
  const res = await fetch(getApiUrl("/api/chat"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ message, session_id: sessionId, qr_code: qrCode || null }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Lỗi xử lý yêu cầu");
  }
  return res.json();
}

export async function sendChatVoice(
  token: string,
  audioBlob: Blob,
  filename: string,
  sessionId: string,
  qrCode?: string | null,
): Promise<{ transcript: string; stt_ms: number; response: AssistantResponse }> {
  const form = new FormData();
  form.append("file", audioBlob, filename);
  form.append("session_id", sessionId);
  if (qrCode) {
    form.append("qr_code", qrCode);
  }
  const res = await fetch(getApiUrl("/api/chat/voice"), {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: form,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || `Lỗi máy chủ (HTTP ${res.status})`);
  }
  return res.json();
}

export async function synthesizeTtsText(
  token: string,
  text: string,
): Promise<{ audio_url: string | null; audio_base64: string | null; tts_available: boolean }> {
  const res = await fetch(getApiUrl("/api/speech/tts"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) {
    return { audio_url: null, audio_base64: null, tts_available: false };
  }
  return res.json();
}

export async function confirmHitlAction(
  token: string,
  hitlActionId: string,
): Promise<{ status: string }> {
  const res = await fetch(getApiUrl(`/api/actions/${hitlActionId}/confirm`), {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Xác nhận in thất bại");
  }
  return res.json();
}

export async function cancelHitlAction(
  token: string,
  hitlActionId: string,
): Promise<{ status: string }> {
  const res = await fetch(getApiUrl(`/api/actions/${hitlActionId}/cancel`), {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.detail || "Hủy lệnh in thất bại");
  }
  return res.json();
}

export async function sendFeedback(
  token: string,
  traceId: string,
  feedback: "thumbs_up" | "thumbs_down",
): Promise<void> {
  await fetch(getApiUrl("/api/feedback"), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ trace_id: traceId, feedback }),
  });
}

export async function fetchActiveAlerts(token: string): Promise<AlertItem[]> {
  const res = await fetch(getApiUrl("/api/alerts"), {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return [];
  const data = await res.json();
  return data.alerts || [];
}

export type WsChatEvent =
  | { type: "transcript"; request_id?: string; transcript: string; stt_ms: number }
  | { type: "assistant_text"; request_id?: string; transcript: string; response: AssistantResponse }
  | {
      type: "tts_audio";
      request_id?: string;
      trace_id?: string | null;
      audio_url: string | null;
      audio_base64?: string | null;
      tts_available: boolean;
      voice_summary: string;
    }
  | { type: "error"; request_id?: string; error: string };

export async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      const commaIdx = result.indexOf(",");
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error("Không đọc được dữ liệu âm thanh"));
    reader.readAsDataURL(blob);
  });
}

export function connectChatWebSocket(
  token: string,
  onEvent: (evt: WsChatEvent) => void,
  onConnectionChange?: (connected: boolean) => void,
): WebSocket {
  const ws = new WebSocket(getWsUrl(`/ws/chat?token=${encodeURIComponent(token)}`));
  ws.onopen = () => onConnectionChange?.(true);
  ws.onclose = () => onConnectionChange?.(false);
  ws.onerror = () => onConnectionChange?.(false);
  ws.onmessage = (evt) => {
    try {
      const parsed = JSON.parse(evt.data);
      if (parsed && typeof parsed.type === "string") {
        onEvent(parsed as WsChatEvent);
      } else if (parsed && parsed.error) {
        onEvent({ type: "error", error: String(parsed.error) });
      }
    } catch {
      // ignore malformed frames
    }
  };
  return ws;
}

export function connectAlertsWebSocket(
  token: string,
  onAlerts: (alerts: AlertItem[]) => void,
): WebSocket {
  const ws = new WebSocket(getWsUrl(`/ws/alerts?token=${encodeURIComponent(token)}`));
  ws.onmessage = (evt) => {
    try {
      const parsed = JSON.parse(evt.data);
      if (parsed.type === "ALERTS_BATCH" && Array.isArray(parsed.alerts)) {
        onAlerts(parsed.alerts);
      }
    } catch {
      // ignore malformed frames
    }
  };
  return ws;
}
