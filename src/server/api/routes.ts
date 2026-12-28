import { growthRoutes } from "./growth-routes";
import type { Routes } from "./router";
import { workRoutes } from "./work-routes";

export const allRoutes: Routes = { ...workRoutes, ...growthRoutes };
