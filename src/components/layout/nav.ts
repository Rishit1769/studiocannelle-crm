export type NavItem = {
  href: string;
  label: string;
};

/**
 * Honest Phase 1 navigation only. Pipeline, Calendar, Tasks, Reports,
 * Proposals and Projects are Phase 2 and stay hidden until implemented.
 */
export const WORKSPACE_NAV: NavItem[] = [
  { href: "/", label: "Home" },
  { href: "/clients", label: "Clients" },
  { href: "/calls", label: "Call notes" },
  { href: "/trash", label: "Trash" },
];

export const UTILITY_NAV: NavItem[] = [{ href: "/settings", label: "Settings" }];

export function isNavActive(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}
