export type NavItem = {
  href: string;
  label: string;
};

/** Only destinations with a working screen are listed. */
export const WORKSPACE_NAV: NavItem[] = [
  { href: "/", label: "Home" },
  { href: "/clients", label: "Clients" },
  { href: "/pipeline", label: "Pipeline" },
  { href: "/calendar", label: "Calendar" },
  { href: "/follow-ups", label: "Follow-ups" },
  { href: "/tasks", label: "Tasks" },
  { href: "/calls", label: "Call notes" },
  { href: "/notes", label: "General notes" },
  { href: "/proposals", label: "Proposals" },
  { href: "/projects", label: "Projects" },
  { href: "/reports", label: "Reports" },
  { href: "/invoices", label: "Invoices" },
  { href: "/trash", label: "Trash" },
];

export const UTILITY_NAV: NavItem[] = [{ href: "/settings", label: "Settings" }];

export function isNavActive(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(`${href}/`);
}
