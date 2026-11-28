"use client";

export interface ParachuteSessionUser {
  id: string;
  username: string;
  displayName: string;
  email: string;
  role: "owner" | "approver" | "viewer";
  passkeys: Array<{
    id: string;
    name: string;
    deviceType?: string;
    backedUp?: boolean;
    createdAt: string;
  }>;
  createdAt: string;
}

export interface ParachuteSessionState {
  authenticated: boolean;
  needsBootstrap: boolean;
  demoMode: boolean;
  user: ParachuteSessionUser | null;
}

export function getCsrfToken(): string {
  if (typeof document === "undefined") return "";
  for (const part of document.cookie.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === "parachute_csrf") {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return "";
}

export async function parachuteFetch(
  input: string,
  init: RequestInit = {}
): Promise<Response> {
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  if (method !== "GET" && method !== "HEAD") {
    if (!headers.has("Content-Type") && !(init.body instanceof FormData)) {
      headers.set("Content-Type", "application/json");
    }
    const csrf = getCsrfToken();
    if (csrf && !headers.has("x-parachute-csrf")) {
      headers.set("x-parachute-csrf", csrf);
    }
  }
  return fetch(input, {
    ...init,
    credentials: "include",
    headers,
  });
}

export async function fetchParachuteSession(): Promise<ParachuteSessionState> {
  const res = await parachuteFetch("/api/parachute/auth/session", { cache: "no-store" });
  if (!res.ok) {
    return { authenticated: false, needsBootstrap: false, demoMode: false, user: null };
  }
  return (await res.json()) as ParachuteSessionState;
}

export function notifySessionChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("parachute-session-changed"));
  }
}
