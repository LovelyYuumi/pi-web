import type {
  DaemonStatusPayload,
  ExtensionDialogResponsePayload,
  HistoricalSessionMeta,
  ImageContent,
  RegisteredProject,
  SessionSnapshot,
  ThinkingLevel,
  WsServerMessage
} from "@shared/types";

let csrfToken = "";

export function setCsrfToken(token: string): void {
  csrfToken = token;
}

async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || "GET").toUpperCase();
  const headers: Record<string, string> = {
    ...(init.headers as Record<string, string> | undefined)
  };
  if (method !== "GET" && method !== "HEAD") {
    headers["Content-Type"] = "application/json";
    if (csrfToken) {
      headers["x-pi-web-csrf"] = csrfToken;
    }
  }
  const res = await fetch(url, { ...init, headers, credentials: "same-origin" });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `请求失败 (${res.status})`);
  }
  return data as T;
}

export async function checkAuthSession(): Promise<{ authenticated: boolean; csrfToken?: string }> {
  const res = await apiFetch<{ authenticated: boolean; csrfToken?: string }>("/api/auth/session");
  if (res.csrfToken) setCsrfToken(res.csrfToken);
  return res;
}

export async function exchangeAuthCode(code: string): Promise<{ authenticated: boolean; csrfToken: string; projectId?: string }> {
  const res = await apiFetch<{ authenticated: boolean; csrfToken: string; projectId?: string }>(
    "/api/auth/exchange",
    {
      method: "POST",
      body: JSON.stringify({ code })
    }
  );
  setCsrfToken(res.csrfToken);
  return res;
}

export function fetchProjects(): Promise<{ projects: RegisteredProject[] }> {
  return apiFetch("/api/projects");
}

export function fetchProjectSessions(projectId: string): Promise<{ project: RegisteredProject; sessions: HistoricalSessionMeta[] }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/sessions`);
}

export function openProjectDefault(projectId: string): Promise<{ snapshot: SessionSnapshot }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/open`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function createNewSession(projectId: string): Promise<{ snapshot: SessionSnapshot }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/sessions/new`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function resumeProjectSession(projectId: string, sessionId: string): Promise<{ snapshot: SessionSnapshot }> {
  return apiFetch(`/api/projects/${encodeURIComponent(projectId)}/sessions/resume`, {
    method: "POST",
    body: JSON.stringify({ sessionId })
  });
}

export function sendPrompt(
  sessionKey: string,
  payload: {
    message: string;
    images?: ImageContent[];
    streamingBehavior?: "steer" | "followUp";
    clientRequestId: string;
  }
): Promise<{ disposition: string; deduplicated?: boolean }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/prompt`, {
    method: "POST",
    body: JSON.stringify(payload)
  });
}

export function abortSession(sessionKey: string): Promise<{ ok: boolean; cleared: { steering: string[]; followUp: string[] } }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/abort`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function respondExtensionDialog(
  sessionKey: string,
  dialogId: string,
  response: ExtensionDialogResponsePayload
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/extension-ui`, {
    method: "POST",
    body: JSON.stringify({ dialogId, ...response })
  });
}

export function changeModel(sessionKey: string, provider: string, modelId: string): Promise<{ model: SessionSnapshot["model"] }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/model`, {
    method: "POST",
    body: JSON.stringify({ provider, modelId })
  });
}

export function changeThinkingLevel(sessionKey: string, level: ThinkingLevel): Promise<{ thinkingLevel: ThinkingLevel }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/thinking`, {
    method: "POST",
    body: JSON.stringify({ level })
  });
}

export function renameSession(sessionKey: string, name: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/name`, {
    method: "POST",
    body: JSON.stringify({ name })
  });
}

export function compactSession(sessionKey: string): Promise<{ snapshot: SessionSnapshot }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/compact`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function recoverSession(sessionKey: string): Promise<{ snapshot: SessionSnapshot }> {
  return apiFetch(`/api/sessions/${encodeURIComponent(sessionKey)}/recover`, {
    method: "POST",
    body: JSON.stringify({})
  });
}

export function fetchToolOutputSlice(
  sessionKey: string,
  toolCallId: string,
  offset: number,
  limit = 16384
): Promise<{ chunk: string; offset: number; nextOffset: number; bufferedBytes: number; totalBytes: number; truncated: boolean; hasMore: boolean }> {
  return apiFetch(
    `/api/sessions/${encodeURIComponent(sessionKey)}/tool-output/${encodeURIComponent(toolCallId)}?offset=${offset}&limit=${limit}`
  );
}

export function fetchServiceStatus(): Promise<DaemonStatusPayload> {
  return apiFetch("/api/service/status");
}

export function stopService(force: boolean): Promise<{ stopping: boolean }> {
  return apiFetch("/api/service/stop", {
    method: "POST",
    body: JSON.stringify({ confirm: true, force })
  });
}

export function connectSessionWs(
  sessionKey: string,
  handlers: {
    onMessage: (msg: WsServerMessage) => void;
    onConnectionChange: (state: "connecting" | "connected" | "disconnected") => void;
  }
): () => void {
  let closedByCaller = false;
  let ws: WebSocket | null = null;
  let reconnectTimer: number | undefined;
  let pingTimer: number | undefined;
  let backoffMs = 500;

  const open = () => {
    if (closedByCaller) return;
    handlers.onConnectionChange("connecting");
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    ws = new WebSocket(`${proto}//${location.host}/ws?sessionKey=${encodeURIComponent(sessionKey)}`);

    ws.onopen = () => {
      backoffMs = 500;
      handlers.onConnectionChange("connected");
      pingTimer = window.setInterval(() => {
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 20_000);
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as WsServerMessage;
        handlers.onMessage(msg);
      } catch {
        // ignore malformed message
      }
    };

    ws.onclose = () => {
      if (pingTimer) window.clearInterval(pingTimer);
      if (closedByCaller) return;
      handlers.onConnectionChange("disconnected");
      reconnectTimer = window.setTimeout(() => {
        backoffMs = Math.min(5000, Math.round(backoffMs * 1.5));
        open();
      }, backoffMs);
    };

    ws.onerror = () => {
      ws?.close();
    };
  };

  open();

  return () => {
    closedByCaller = true;
    if (reconnectTimer) window.clearTimeout(reconnectTimer);
    if (pingTimer) window.clearInterval(pingTimer);
    ws?.close();
  };
}
