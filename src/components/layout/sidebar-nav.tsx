"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, CalendarDays, FileText, FolderKanban, Home, KanbanSquare, ListChecks, Phone, Receipt, Settings, Trash2, Users } from "lucide-react";
import { UTILITY_NAV, WORKSPACE_NAV, isNavActive, type NavItem } from "./nav";

const ICONS: Record<string, typeof Home> = {
  "/": Home,
  "/clients": Users,
  "/calls": Phone,
  "/notes": FileText,
  "/pipeline": KanbanSquare,
  "/calendar": CalendarDays,
  "/follow-ups": ListChecks,
  "/tasks": ListChecks,
  "/proposals": FileText,
  "/projects": FolderKanban,
  "/reports": BarChart3,
  "/invoices": Receipt,
  "/trash": Trash2,
  "/settings": Settings,
};

function NavLink({
  item,
  pathname,
  onNavigate,
}: {
  item: NavItem;
  pathname: string | null;
  onNavigate?: () => void;
}) {
  const active = isNavActive(pathname, item.href);
  const Icon = ICONS[item.href] ?? Home;
  return (
    <li>
      <Link
        href={item.href}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={`flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          active
            ? "bg-accent-soft font-medium text-foreground"
            : "text-muted-foreground hover:bg-muted hover:text-foreground"
        }`}
      >
        <Icon aria-hidden="true" size={16} strokeWidth={1.75} className="shrink-0" />
        <span>{item.label}</span>
      </Link>
    </li>
  );
}

export function SidebarNav({
  onNavigate,
  ariaLabel = "Main navigation",
}: {
  onNavigate?: () => void;
  ariaLabel?: string;
}) {
  const pathname = usePathname();
  return (
    <nav aria-label={ariaLabel} className="flex-1 overflow-y-auto px-3 py-4">
      <p className="px-2 pb-2 text-[11px] font-semibold tracking-[0.14em] text-muted-foreground uppercase">
        Workspace
      </p>
      <ul className="space-y-0.5">
        {WORKSPACE_NAV.map((item) => (
          <NavLink key={item.href} item={item} pathname={pathname} onNavigate={onNavigate} />
        ))}
      </ul>
      <div className="my-4 border-t border-border" />
      <ul className="space-y-0.5">
        {UTILITY_NAV.map((item) => (
          <NavLink key={item.href} item={item} pathname={pathname} onNavigate={onNavigate} />
        ))}
      </ul>
    </nav>
  );
}
