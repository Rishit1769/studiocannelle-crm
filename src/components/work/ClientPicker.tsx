"use client";

import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { API } from "./ui";

type Option = { id: string; brandName: string; clientCode: string };

export function ClientPicker({
  name = "clientId",
  value,
  initialLabel = "",
  onChange,
  placeholder = "Type to search clients…",
  ariaLabel = "Client search",
}: {
  name?: string;
  value?: string;
  initialLabel?: string;
  onChange?: (id: string) => void;
  placeholder?: string;
  ariaLabel?: string;
}) {
  const [selectedId, setSelectedId] = useState(value ?? "");
  const [text, setText] = useState(initialLabel);
  const [items, setItems] = useState<Option[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const skipFetch = useRef(false);

  useEffect(() => {
    if (skipFetch.current) {
      skipFetch.current = false;
      return;
    }
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const response = await fetch(`${API}/client-options?q=${encodeURIComponent(text.trim())}`, { credentials: "same-origin" });
        if (!response.ok) throw new Error("Could not search clients.");
        const payload = (await response.json()) as { items: Option[] };
        setItems(payload.items);
        setOpen(true);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Could not search clients.");
      } finally {
        setLoading(false);
      }
    }, 200);
    return () => window.clearTimeout(timer);
  }, [text]);

  function select(option: Option) {
    skipFetch.current = true;
    setSelectedId(option.id);
    setText(option.brandName);
    setOpen(false);
    setItems([]);
    onChange?.(option.id);
  }

  function clear() {
    skipFetch.current = true;
    setSelectedId("");
    setText("");
    setOpen(false);
    setItems([]);
    onChange?.("");
  }

  return (
    <div className="relative">
      <input type="hidden" name={name} value={selectedId} />
      <Input
        aria-label={ariaLabel}
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        autoComplete="off"
        placeholder={placeholder}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setSelectedId("");
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => window.setTimeout(() => setOpen(false), 150)}
      />
      {selectedId || text ? (
        <button
          type="button"
          aria-label="Clear selected client"
          className="absolute top-1/2 right-2 -translate-y-1/2 text-xs text-muted-foreground underline"
          onMouseDown={(event) => event.preventDefault()}
          onClick={clear}
        >
          Clear
        </button>
      ) : null}
      {open ? (
        <div className="absolute z-50 mt-1 max-h-56 w-full overflow-y-auto rounded-md border border-border bg-card shadow-lg">
          {loading ? (
            <p className="px-2.5 py-2 text-xs text-muted-foreground">Searching…</p>
          ) : error ? (
            <p className="px-2.5 py-2 text-xs text-destructive">{error}</p>
          ) : items.length === 0 ? (
            <p className="px-2.5 py-2 text-xs text-muted-foreground">No matching clients.</p>
          ) : (
            <ul role="listbox" aria-label="Client options">
              {items.map((option) => (
                <li key={option.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={option.id === selectedId}
                    className="block w-full px-2.5 py-1.5 text-left text-sm hover:bg-muted"
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => select(option)}
                  >
                    <span className="font-medium">{option.brandName}</span>{" "}
                    <span className="text-xs text-muted-foreground">{option.clientCode}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      {!selectedId && text ? (
        <p className="mt-1 text-xs text-muted-foreground">
          Choose a client from the list.{" "}
          <button type="button" className="underline" onMouseDown={(event) => event.preventDefault()} onClick={clear}>
            Use none
          </button>
        </p>
      ) : null}
    </div>
  );
}
