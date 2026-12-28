"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { parseCallInvalidationEvent } from "@/server/realtime/protocol";

type PollingState<T> = {
  url: string | null;
  data: T | null;
  error: string | null;
  stopped: boolean;
  authStopped: boolean;
};

export type PollingResult<T> = {
  data: T | null;
  error: string | null;
  loading: boolean;
  stopped: boolean;
  authStopped: boolean;
  refresh: () => void;
};

function messageFromStatus(status: number): string {
  return status === 401 || status === 403
    ? "Your session is no longer active. Sign in again to continue."
    : "Unable to refresh this view.";
}

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const payload = (await response.json()) as { error?: unknown } | null;
    if (payload && typeof payload.error === "string" && payload.error) return payload.error;
  } catch {
    // Ignore non-JSON error bodies.
  }
  return fallback;
}

/**
 * Visible-page polling fallback plus optional authenticated realtime
 * invalidation. Polls every few seconds while the tab is visible, pauses on
 * hidden tabs, refreshes on focus/visibility/online/reconnect, receives only
 * generic call invalidations over /api/realtime and refetches from the
 * authoritative HTTP API, reconnects with bounded backoff, keeps previous
 * data while refreshing, cancels on unmount, stops permanently and clears
 * cached protected data on 401/403, and clears deleted records on 404.
 */
export function usePolling<T>(
  url: string | null,
  options: { intervalMs?: number; enabled?: boolean; realtime?: boolean } = {},
): PollingResult<T> {
  const intervalMs = options.intervalMs ?? 4000;
  const enabled = options.enabled ?? true;
  const realtime = options.realtime ?? false;
  const [state, setState] = useState<PollingState<T>>({
    url: null,
    data: null,
    error: null,
    stopped: false,
    authStopped: false,
  });
  const runRef = useRef<((silent: boolean) => void) | null>(null);

  useEffect(() => {
    if (!url || !enabled) {
      runRef.current = null;
      return;
    }
    let cancelled = false;
    let stopped = false;
    let inFlight = false;
    let rerun = false;
    let controller: AbortController | null = null;
    let timer: number | null = null;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let reconnectAttempt = 0;

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const clearReconnect = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const closeSocket = () => {
      clearReconnect();
      const current = socket;
      socket = null;
      if (!current) return;
      current.onopen = null;
      current.onmessage = null;
      current.onerror = null;
      current.onclose = null;
      try {
        current.close();
      } catch {
        // Socket already closed.
      }
    };

    const schedule = () => {
      if (cancelled || stopped) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      clearTimer();
      timer = window.setTimeout(() => {
        if (cancelled || stopped) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        void run(true);
      }, intervalMs);
    };

    const scheduleReconnect = () => {
      if (!realtime || cancelled || stopped) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (reconnectTimer !== null) return;
      const delay =
        Math.min(30000, 1000 * 2 ** Math.min(reconnectAttempt, 5)) +
        Math.floor(Math.random() * 250);
      reconnectAttempt += 1;
      reconnectTimer = window.setTimeout(() => {
        reconnectTimer = null;
        connectSocket();
      }, delay);
    };

    const connectSocket = () => {
      if (!realtime || cancelled || stopped) return;
      if (typeof window === "undefined" || typeof WebSocket === "undefined") return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (
        socket &&
        (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
      ) {
        return;
      }
      const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
      const nextSocket = new WebSocket(`${scheme}//${window.location.host}/api/realtime`);
      socket = nextSocket;
      nextSocket.onopen = () => {
        if (cancelled || stopped || socket !== nextSocket) return;
        reconnectAttempt = 0;
        // Refetch on every open so invalidations missed while disconnected or
        // hidden are recovered from MySQL.
        void run(true);
      };
      nextSocket.onmessage = (event) => {
        if (cancelled || stopped || socket !== nextSocket) return;
        if (typeof event.data !== "string") return;
        if (!parseCallInvalidationEvent(event.data)) return;
        void run(true);
      };
      nextSocket.onerror = () => {
        // The close handler performs cleanup and reconnection/backoff.
      };
      nextSocket.onclose = (event) => {
        if (socket === nextSocket) socket = null;
        if (cancelled || stopped) return;
        if (event.code === 4401 || event.code === 4403) {
          // Authorization was revoked/expired: let the authoritative API
          // report 401/403 (which clears cached protected data) instead of
          // hammering reconnects.
          void run(true);
          return;
        }
        scheduleReconnect();
      };
    };

    const run = async (silent: boolean) => {
      if (cancelled || stopped || inFlight) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      inFlight = true;
      clearTimer();
      controller = new AbortController();
      try {
        const response = await fetch(url, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        if (cancelled) return;
        if (response.status === 401 || response.status === 403) {
          stopped = true;
          closeSocket();
          // Clear cached protected data immediately so it cannot remain on screen.
          setState({
            url,
            data: null,
            error: messageFromStatus(response.status),
            stopped: true,
            authStopped: true,
          });
          return;
        }
        if (response.status === 404) {
          stopped = true;
          closeSocket();
          const message = await readErrorMessage(response, "This record is no longer available.");
          if (cancelled) return;
          setState({
            url,
            data: null,
            error: message,
            stopped: true,
            authStopped: false,
          });
          return;
        }
        if (!response.ok) {
          throw new Error("refresh failed");
        }
        const payload = (await response.json()) as T;
        if (cancelled) return;
        setState({ url, data: payload, error: null, stopped: false, authStopped: false });
      } catch (error) {
        if (cancelled) return;
        if (error instanceof DOMException && error.name === "AbortError") return;
        // Keep previously loaded data visible; surface a non-blocking warning.
        setState((previous) => ({
          url,
          data: previous.url === url && !previous.stopped ? previous.data : null,
          error: silent ? "Could not refresh. Showing the last loaded data." : "Unable to load this view. Try again.",
          stopped: false,
          authStopped: false,
        }));
      } finally {
        inFlight = false;
        if (!cancelled && !stopped) {
          if (rerun) {
            rerun = false;
            void run(true);
          } else {
            schedule();
          }
        }
      }
    };

    runRef.current = (silent: boolean) => {
      if (inFlight) {
        // The response in flight may predate the change: fetch once more after it.
        rerun = true;
        clearTimer();
        return;
      }
      void run(silent);
    };

    const onFocus = () => {
      if (document.visibilityState === "visible") void run(true);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void run(true);
        connectSocket();
      } else {
        clearTimer();
        closeSocket();
      }
    };
    const onOnline = () => {
      if (document.visibilityState === "visible") {
        void run(true);
        connectSocket();
      }
    };

    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);

    if (typeof document === "undefined" || document.visibilityState !== "hidden") {
      void run(false);
      connectSocket();
    }

    return () => {
      cancelled = true;
      clearTimer();
      closeSocket();
      controller?.abort();
      runRef.current = null;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [url, intervalMs, enabled, realtime]);

  const refresh = useCallback(() => {
    runRef.current?.(true);
  }, []);

  const current =
    state.url === url
      ? state
      : { url, data: null, error: null, stopped: false, authStopped: false };
  const loading = Boolean(url) && enabled && current.data === null && current.error === null && !current.stopped;

  return {
    data: current.data,
    error: current.error,
    loading,
    stopped: current.stopped,
    authStopped: current.authStopped,
    refresh,
  };
}
