import { GENERAL_DEFAULTS } from "@/lib/workspace-general";
import { getPrismaClient } from "@/server/db";
import { getGeneral } from "@/server/services/workspace/general";

/** Sign-in pages must still render when the database is unreachable. */
export async function studioNameForPublicPage(): Promise<string> {
  try {
    return (await getGeneral(await getPrismaClient())).studioName;
  } catch {
    return GENERAL_DEFAULTS.studioName;
  }
}
