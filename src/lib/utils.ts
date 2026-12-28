import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** A `tel:` link for a stored number, or null when it has too few digits. */
export function telHref(phone: string | null | undefined): string | null {
  const value = (phone ?? "").trim();
  const digits = value.replace(/\D/g, "");
  if (digits.length < 5) return null;
  return `tel:${value.startsWith("+") ? "+" : ""}${digits}`;
}
