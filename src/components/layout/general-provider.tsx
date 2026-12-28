"use client";

import type { ReactNode } from "react";
import { setGeneral, type General } from "@/lib/workspace-general";

export function GeneralProvider({ value, children }: { value: General; children: ReactNode }) {
  setGeneral(value);
  return children;
}
