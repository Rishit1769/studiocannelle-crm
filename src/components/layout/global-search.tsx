"use client";

import { Input } from "@/components/ui/input";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";

type SearchResult = {
  type: "client" | "call";
  id: string;
  title: string;
  subtitle: string | null;
  snippet: string | null;
  href: string;
};

const MIN_QUERY = 2;

export function GlobalSearch() {
  const router = useRouter();
  const listboxId = useId();
  const inputId = useId();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dismissedRef = useRef(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const trimmed = query.trim();
  const canSearch = trimmed.length >= MIN_QUERY;

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, []);

  useEffect(() => {
    if (!canSearch) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError("");
      try {
        const response = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, {
          credentials: "same-origin",
          headers: { Accept: "application/json" },
          signal: controller.signal,
        });
        const data = (await response.json().catch(() => ({}))) as {
          results?: SearchResult[];
          error?: unknown;
        };
        if (!response.ok) {
          setResults([]);
          setError(
            typeof data.error === "string" ? data.error : "Search is unavailable right now.",
          );
          if (!dismissedRef.current) setOpen(true);
          setLoading(false);
          return;
        }
        const nextResults = Array.isArray(data.results) ? data.results : [];
        setResults(nextResults);
        setActiveIndex(0);
        if (!dismissedRef.current) setOpen(true);
        setLoading(false);
      } catch (fetchError) {
        if ((fetchError as { name?: string }).name === "AbortError") return;
        setResults([]);
        setError("Search is unavailable right now.");
        if (!dismissedRef.current) setOpen(true);
        setLoading(false);
      }
    }, 180);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed, canSearch]);

  const showPanel = open && canSearch;
  const activeId =
    showPanel && results && results.length > 0
      ? `${listboxId}-option-${Math.min(activeIndex, results.length - 1)}`
      : undefined;

  function handleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key === "Escape") {
      dismissedRef.current = true;
      if (showPanel) {
        event.preventDefault();
        setOpen(false);
      } else if (query) {
        setQuery("");
        setResults(null);
        setLoading(false);
        setError("");
      }
      return;
    }
    if (!results || results.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => (index + 1) % results.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => (index <= 0 ? results.length - 1 : index - 1));
    } else if (event.key === "Enter") {
      if (!showPanel) return;
      const target = results[Math.min(Math.max(activeIndex, 0), results.length - 1)];
      if (target) {
        event.preventDefault();
        setOpen(false);
        router.push(target.href);
      }
    }
  }

  return (
    <div ref={containerRef} className="relative w-full">
      <label htmlFor={inputId} className="sr-only">
        Search workspace
      </label>
      <Search
        aria-hidden="true"
        size={15}
        strokeWidth={1.75}
        className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        ref={inputRef}
        id={inputId}
        type="search"
        role="combobox"
        aria-expanded={showPanel}
        aria-controls={showPanel ? listboxId : undefined}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(event) => {
          const next = event.target.value;
          dismissedRef.current = false;
          setQuery(next);
          if (next.trim().length < MIN_QUERY) {
            setResults(null);
            setLoading(false);
            setError("");
            setOpen(false);
          } else {
            setOpen(true);
          }
        }}
        onFocus={() => {
          if (canSearch && results && !dismissedRef.current) setOpen(true);
        }}
        onKeyDown={handleKeyDown}
        placeholder="Search clients, contacts, call notes…"
        className="w-full rounded-md border border-border bg-card py-1.5 pr-3 pl-9 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <p role="status" aria-live="polite" className="sr-only">
        {loading
          ? "Searching"
          : results
            ? `${results.length} ${results.length === 1 ? "result" : "results"}`
            : ""}
      </p>
      {showPanel ? (
        <div className="absolute top-full right-0 left-0 z-40 mt-1.5 overflow-hidden rounded-lg border border-border bg-card shadow-lg sm:min-w-[24rem]">
          {loading ? (
            <p className="px-3 py-2.5 text-sm text-muted-foreground">Searching…</p>
          ) : error ? (
            <p role="alert" className="px-3 py-2.5 text-sm text-destructive">
              {error}
            </p>
          ) : results && results.length === 0 ? (
            <p className="px-3 py-2.5 text-sm text-muted-foreground">
              No results for “{trimmed}”.
            </p>
          ) : results ? (
            <>
              <ul
                id={listboxId}
                role="listbox"
                aria-label="Search results"
                className="max-h-80 overflow-y-auto py-1"
              >
                {results.map((result, index) => {
                  const selected = index === Math.min(activeIndex, results.length - 1);
                  return (
                    <li key={`${result.type}-${result.id}`} role="presentation">
                      <a
                        id={`${listboxId}-option-${index}`}
                        role="option"
                        aria-selected={selected}
                        href={result.href}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => setOpen(false)}
                        className={`block px-3 py-2 outline-none ${
                          selected ? "bg-muted" : "hover:bg-muted"
                        }`}
                      >
                        <span className="flex items-center justify-between gap-3">
                          <span className="truncate text-sm font-medium text-foreground">
                            {result.title}
                          </span>
                          <span className="shrink-0 rounded border border-border px-1.5 py-0.5 text-[10px] tracking-wide text-muted-foreground uppercase">
                            {result.type === "client" ? "Client" : "Call note"}
                          </span>
                        </span>
                        {result.subtitle ? (
                          <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                            {result.subtitle}
                          </span>
                        ) : null}
                        {result.snippet ? (
                          <span className="mt-0.5 block text-xs text-muted-foreground/90">
                            {result.snippet}
                          </span>
                        ) : null}
                      </a>
                    </li>
                  );
                })}
              </ul>
              <p className="border-t border-border px-3 py-1.5 text-[11px] text-muted-foreground">
                ↑↓ to move · Enter to open · Esc to close
              </p>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
