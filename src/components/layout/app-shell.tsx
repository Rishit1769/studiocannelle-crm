"use client";

import { Button } from "@/components/ui/button";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Menu, X } from "lucide-react";
import { GlobalSearch } from "./global-search";
import { QuickAdd } from "./quick-add";
import { studioName } from "@/lib/workspace-general";
import { NotificationBell } from "@/components/work/NotificationsClient";
import { ThemeToggle } from "./theme-toggle";
import { SidebarNav } from "./sidebar-nav";
import { SignOutButton } from "@/app/(workspace)/sign-out-button";

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

function BrandMark() {
  return (
    <div className="flex items-center gap-2.5">
      <span
        aria-hidden="true"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary text-[11px] font-semibold tracking-wide text-primary-foreground"
      >
        {studioName().split(/\s+/).slice(0, 2).map((word) => word[0]?.toUpperCase()).join("")}
      </span>
      <span className="text-sm font-semibold tracking-tight text-foreground">{studioName()}</span>
    </div>
  );
}

export function AppShell({
  session,
  children,
}: {
  session: { name: string; email: string };
  children: ReactNode;
}) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const [openPath, setOpenPath] = useState<string | null>(null);
  const pathname = usePathname();
  const menuButtonRef = useRef<HTMLButtonElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const drawerVisible = mobileOpen && openPath === pathname;

  useEffect(() => {
    if (!drawerVisible) return;
    closeButtonRef.current?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setMobileOpen(false);
        menuButtonRef.current?.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [drawerVisible]);

  function openMobile() {
    setOpenPath(pathname);
    setMobileOpen(true);
  }

  function closeMobile() {
    setMobileOpen(false);
    menuButtonRef.current?.focus();
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground"
      >
        Skip to main content
      </a>

      <div className="flex min-h-screen">
        <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-border bg-card lg:flex">
          <div className="border-b border-border px-5 py-4">
            <BrandMark />
          </div>
          <SidebarNav />
          <div className="border-t border-border px-4 py-4">
            <div className="flex items-center gap-2.5">
              <span
                aria-hidden="true"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-xs font-medium text-foreground"
              >
                {initials(session.name)}
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-foreground">{session.name}</p>
                <p className="text-xs text-muted-foreground">Administrator</p>
              </div>
            </div>
            <div className="mt-3">
              <SignOutButton />
            </div>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 border-b border-border bg-background">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 px-4 py-3 sm:px-6 lg:flex-nowrap">
              <Button variant="outline" size="none"
                ref={menuButtonRef}
                type="button"
                onClick={openMobile}
                aria-label="Open navigation"
                aria-expanded={drawerVisible}
                aria-controls="mobile-navigation"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-card text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
              >
                <Menu aria-hidden="true" size={16} strokeWidth={1.75} />
              </Button>
              <span className="text-sm font-semibold tracking-tight lg:hidden">{studioName()}</span>

              <div className="order-last w-full sm:order-none sm:flex-1 lg:max-w-lg">
                <GlobalSearch />
              </div>

              <div className="ml-auto flex items-center gap-2 sm:gap-3">
                <ThemeToggle />
                <NotificationBell />
                <QuickAdd />
                <div className="hidden min-w-0 text-right md:block">
                  <p className="max-w-44 truncate text-xs font-medium text-foreground">
                    {session.name}
                  </p>
                  <p className="max-w-52 truncate text-xs text-muted-foreground">
                    {session.email}
                  </p>
                </div>
              </div>
            </div>
          </header>

          <main
            id="main-content"
            tabIndex={-1}
            className="min-w-0 flex-1 px-4 py-6 outline-none sm:px-6 lg:px-10 lg:py-8"
          >
            <div className="mx-auto w-full max-w-6xl">{children}</div>
          </main>
        </div>
      </div>

      {drawerVisible ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-black/40"
            onClick={closeMobile}
          />
          <div
            id="mobile-navigation"
            role="dialog"
            aria-modal="true"
            aria-label="Navigation"
            className="absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col border-r border-border bg-card shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <BrandMark />
              <Button variant="outline" size="none"
                ref={closeButtonRef}
                type="button"
                onClick={closeMobile}
                aria-label="Close navigation"
                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <X aria-hidden="true" size={16} strokeWidth={1.75} />
              </Button>
            </div>
            <SidebarNav ariaLabel="Mobile navigation" onNavigate={() => setMobileOpen(false)} />
            <div className="border-t border-border px-4 py-4">
              <div className="flex items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-xs font-medium text-foreground"
                >
                  {initials(session.name)}
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">{session.name}</p>
                  <p className="truncate text-xs text-muted-foreground">{session.email}</p>
                </div>
              </div>
              <div className="mt-3">
                <SignOutButton />
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
