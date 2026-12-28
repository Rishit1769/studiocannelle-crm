import { adminRoutes } from "./admin-routes";
import { extrasRoutes } from "./extras-routes";
import { deliveryRoutes } from "./delivery-routes";
import { growthRoutes } from "./growth-routes";
import type { Routes } from "./router";
import { workRoutes } from "./work-routes";

export const allRoutes: Routes = { ...workRoutes, ...growthRoutes, ...deliveryRoutes, ...adminRoutes, ...extrasRoutes };
