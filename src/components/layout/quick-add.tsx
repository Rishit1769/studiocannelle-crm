"use client";

import { Button } from "@/components/ui/button";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Plus } from "lucide-react";

const QUICK_LINKS = [
  { href: "/clients/new", label: "New lead", hint: "Add a lead to Clients" },
  { href: "/calls/new", label: "Call note", hint: "Log a call" },
  { href: "/tasks?new=1", label: "Task", hint: "Add to the shared board" },
  { href: "/calendar?new=1", label: "Meeting", hint: "Schedule on the calendar" },
];

export function QuickAdd() {
  const [openPath, setOpenPath] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const pathname = usePathname();
  const open = openPath === pathname;

  useEffect(() => {
    if (!open) return;
    const first = menuRef.current?.querySelector<HTMLElement>('[role="menuitem"]');
    first?.focus();
    function onPointerDown(event: MouseEvent) {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpenPath(null);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpenPath(null);
        triggerRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [],
    );
    if (items.length === 0) return;
    const currentIndex = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      items[(currentIndex + 1 + items.length) % items.length]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    }
  }

  return (
    <div ref={containerRef} className="relative">
      <Button variant="outline" size="none"
        ref={triggerRef}
        type="button"
        onClick={() => setOpenPath(open ? null : pathname)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls="quick-add-menu"
        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Plus aria-hidden="true" size={15} strokeWidth={2} />
        Quick add
      </Button>
      {open ? (
        <div
          ref={menuRef}
          id="quick-add-menu"
          role="menu"
          aria-label="Quick add"
          onKeyDown={onMenuKeyDown}
          className="absolute top-full right-0 z-40 mt-1.5 w-56 rounded-lg border border-border bg-card p-1 shadow-lg"
        >
          {QUICK_LINKS.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              role="menuitem"
              onClick={() => setOpenPath(null)}
              className="block rounded-md px-2.5 py-2 text-sm text-foreground outline-none hover:bg-muted focus-visible:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="block font-medium">{link.label}</span>
              <span className="block text-xs text-muted-foreground">{link.hint}</span>
            </Link>
          ))}
        </div>
      ) : null}
    </div>
  );
}
