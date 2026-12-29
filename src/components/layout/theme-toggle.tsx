"use client";

import { Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";

function toggleTheme() {
  const current = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
  const next = current === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  window.localStorage.setItem("studio-crm-theme", next);
}

export function ThemeToggle() {
  return (
    <Button
      variant="outline"
      size="none"
      type="button"
      onClick={toggleTheme}
      aria-label="Toggle light or dark theme"
      title="Toggle light or dark theme"
      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-border bg-card text-foreground hover:bg-muted"
    >
      <Sun aria-hidden="true" size={16} strokeWidth={1.75} className="theme-icon-sun" />
      <Moon aria-hidden="true" size={16} strokeWidth={1.75} className="theme-icon-moon" />
    </Button>
  );
}
