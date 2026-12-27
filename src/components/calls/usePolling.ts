"use client";

import { useCallback, useEffect, useRef, useState } from "react";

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
 * Visible-page polling fallback for approved realtime slice. Polls every few
 * seconds while the tab is visible, pauses on hidden tabs, refreshes on
 * focus/visibility/online/reconnect, keeps previous data while refreshing (no
 * UI jump), cancels on unmount, stops permanently and clears cached protected
 * data on 401/403, and clears deleted records on 404.
 */
export function usePolling<T>(
  url: string | null,
  options: { intervalMs?: number; enabled?: boolean } = {},
): PollingResult<T> {
  const intervalMs = options.intervalMs ?? 4000;
  const enabled = options.enabled ?? true;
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
    let controller: AbortController | null = null;
    let timer: number | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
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
        if (!cancelled && !stopped) schedule();
      }
    };

    runRef.current = (silent: boolean) => {
      if (inFlight) {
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
      } else {
        clearTimer();
      }
    };
    const onOnline = () => {
      if (document.visibilityState === "visible") void run(true);
    };

    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);

    if (typeof document === "undefined" || document.visibilityState !== "hidden") {
      void run(false);
    }

    return () => {
      cancelled = true;
      clearTimer();
      controller?.abort();
      runRef.current = null;
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [url, intervalMs, enabled]);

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
