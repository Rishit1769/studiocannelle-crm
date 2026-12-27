import type {
  CreateSavedViewInput,
  UpdateSavedViewInput,
} from "@/lib/validation/clients";
import { ClientServiceError } from "./errors";
import type { ClientActor, ClientsDb } from "./index";

export type SavedViewResponse = {
  id: string;
  name: string;
  filters: unknown;
  columns: unknown;
  sort: unknown;
  createdAt: string;
  updatedAt: string;
};

type SavedViewRow = {
  id: string;
  userId: string;
  name: string;
  filters: unknown;
  columns: unknown;
  order: unknown;
  createdAt: Date;
  updatedAt: Date;
};

function toIso(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  return date.toISOString();
}

function mapSavedView(row: SavedViewRow): SavedViewResponse {
  return {
    id: row.id,
    name: row.name,
    filters: row.filters ?? {},
    columns: row.columns ?? [],
    sort: row.order ?? { by: "createdAt", order: "desc" },
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  };
}

function isUniqueConflict(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: string }).code === "P2002"
  );
}

function nameTaken(): ClientServiceError {
  return new ClientServiceError(
    409,
    "SAVED_VIEW_NAME_TAKEN",
    "A saved view with this name already exists.",
    { field: "name" },
  );
}

export async function listSavedViews(
  db: ClientsDb,
  actor: ClientActor,
): Promise<{ views: SavedViewResponse[] }> {
  const rows = (await db.savedView.findMany({
    where: { userId: actor.userId },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: 200,
  })) as SavedViewRow[];
  return { views: rows.map(mapSavedView) };
}

export async function createSavedView(
  db: ClientsDb,
  actor: ClientActor,
  input: CreateSavedViewInput,
): Promise<{ view: SavedViewResponse }> {
  const existing = (await db.savedView.findFirst({
    where: { userId: actor.userId, name: input.name },
    select: { id: true },
  })) as { id: string } | null;
  if (existing) throw nameTaken();
  try {
    const created = (await db.savedView.create({
      data: {
        userId: actor.userId,
        name: input.name,
        filters: input.filters,
        columns: input.columns,
        order: input.sort,
      },
    })) as SavedViewRow;
    return { view: mapSavedView(created) };
  } catch (error) {
    if (isUniqueConflict(error)) throw nameTaken();
    throw error;
  }
}

export async function updateSavedView(
  db: ClientsDb,
  actor: ClientActor,
  viewId: string,
  input: UpdateSavedViewInput,
): Promise<{ view: SavedViewResponse }> {
  const current = (await db.savedView.findFirst({
    where: { id: viewId, userId: actor.userId },
  })) as SavedViewRow | null;
  if (!current) {
    throw new ClientServiceError(404, "NOT_FOUND", "Saved view not found.");
  }
  if (input.name !== undefined && input.name !== current.name) {
    const conflict = (await db.savedView.findFirst({
      where: { userId: actor.userId, name: input.name, id: { not: viewId } },
      select: { id: true },
    })) as { id: string } | null;
    if (conflict) throw nameTaken();
  }
  const data: Record<string, unknown> = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.filters !== undefined) data.filters = input.filters;
  if (input.columns !== undefined) data.columns = input.columns;
  if (input.sort !== undefined) data.order = input.sort;
  try {
    const updated = (await db.savedView.update({
      where: { id: viewId },
      data,
    })) as SavedViewRow;
    return { view: mapSavedView(updated) };
  } catch (error) {
    if (isUniqueConflict(error)) throw nameTaken();
    throw error;
  }
}

export async function deleteSavedView(
  db: ClientsDb,
  actor: ClientActor,
  viewId: string,
): Promise<{ ok: true }> {
  const result = await db.savedView.deleteMany({
    where: { id: viewId, userId: actor.userId },
  });
  if (Number(result.count) !== 1) {
    throw new ClientServiceError(404, "NOT_FOUND", "Saved view not found.");
  }
  return { ok: true };
}
