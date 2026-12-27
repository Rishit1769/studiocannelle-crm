import {
  WORKSPACE_PLAYBOOK_KEY,
  WorkspaceServiceError,
  defaultWorkspacePlaybook,
  normalizePlaybook,
  parseWorkspacePlaybook,
  toIso,
  type UpdateTimezoneInput,
  type UpdateWorkspaceSettingsInput,
  type WorkspaceActor,
  type WorkspaceDb,
  type WorkspacePlaybook,
} from "./shared";

export type WorkspaceMemberSummary = {
  id: string;
  name: string;
  email: string;
  role: string;
  state: string;
  timezone: string;
};

export type WorkspaceSettingsView = {
  user: {
    id: string;
    name: string;
    email: string;
    timezone: string;
    version: number;
  };
  workspace: {
    introCallScript: string;
    discoveryChecklist: string[];
    version: number;
    updatedAt: string | null;
    updatedBy: { id: string; name: string } | null;
  };
  members: WorkspaceMemberSummary[];
};

export type UpdatedWorkspaceSettings = {
  workspace: WorkspaceSettingsView["workspace"];
};

export type UpdatedTimezone = {
  timezone: string;
  version: number;
  changed: boolean;
};

const STALE_MESSAGE = "These settings changed elsewhere. Reload and try again.";

function staleError(currentVersion: number): WorkspaceServiceError {
  return new WorkspaceServiceError(409, "STALE_VERSION", STALE_MESSAGE, { currentVersion });
}

function safePlaybookValue(value: unknown): WorkspacePlaybook {
  try {
    return parseWorkspacePlaybook(value);
  } catch {
    return defaultWorkspacePlaybook();
  }
}

/**
 * Reads the settings screen data with safe projections only: no password
 * hashes, tokens, sessions or secret material are selected.
 */
export async function getSettingsView(
  db: WorkspaceDb,
  actor: WorkspaceActor,
): Promise<WorkspaceSettingsView> {
  const [user, setting, members] = await Promise.all([
    db.user.findUnique({
      where: { id: actor.userId },
      select: { id: true, name: true, email: true, timezone: true, version: true },
    }),
    db.workspaceSetting.findUnique({
      where: { key: WORKSPACE_PLAYBOOK_KEY },
      select: {
        value: true,
        version: true,
        updatedAt: true,
        updatedBy: { select: { id: true, name: true } },
      },
    }),
    db.user.findMany({
      orderBy: [{ name: "asc" }, { id: "asc" }],
      select: { id: true, name: true, email: true, role: true, state: true, timezone: true },
    }),
  ]);

  if (!user) {
    throw new WorkspaceServiceError(401, "UNAUTHENTICATED", "Authentication required.");
  }

  const playbook = setting ? safePlaybookValue(setting.value) : defaultWorkspacePlaybook();

  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      timezone: user.timezone,
      version: Number(user.version ?? 0),
    },
    workspace: {
      introCallScript: playbook.introCallScript,
      discoveryChecklist: playbook.discoveryChecklist,
      version: setting ? Number(setting.version ?? 0) : 0,
      updatedAt: setting ? toIso(setting.updatedAt) : null,
      updatedBy: setting?.updatedBy
        ? { id: setting.updatedBy.id as string, name: setting.updatedBy.name as string }
        : null,
    },
    members: (members as WorkspaceMemberSummary[]).map((member) => ({
      id: member.id,
      name: member.name,
      email: member.email,
      role: member.role,
      state: member.state,
      timezone: member.timezone,
    })),
  };
}

/**
 * Updates the signed-in member's display time zone with optimistic version
 * checking on User.version and writes an audit entry on change.
 */
export async function updateUserTimezone(
  db: WorkspaceDb,
  actor: WorkspaceActor,
  input: UpdateTimezoneInput,
): Promise<UpdatedTimezone> {
  return db.$transaction(async (tx: WorkspaceDb) => {
    const current = await tx.user.findUnique({
      where: { id: actor.userId },
      select: { id: true, timezone: true, version: true },
    });
    if (!current) {
      throw new WorkspaceServiceError(401, "UNAUTHENTICATED", "Authentication required.");
    }
    const currentVersion = Number(current.version ?? 0);
    if (input.expectedVersion !== currentVersion) {
      throw staleError(currentVersion);
    }
    if (current.timezone === input.timezone) {
      return { timezone: current.timezone as string, version: currentVersion, changed: false };
    }
    const result = await tx.user.updateMany({
      where: { id: actor.userId, version: input.expectedVersion },
      data: { timezone: input.timezone, version: { increment: 1 } },
    });
    if (result.count !== 1) {
      throw staleError(currentVersion);
    }
    await tx.activityLog.create({
      data: {
        actorId: actor.userId,
        entityType: "User",
        entityId: actor.userId,
        action: "user.timezone_changed",
        metadata: { from: current.timezone, to: input.timezone },
      },
    });
    return { timezone: input.timezone, version: currentVersion + 1, changed: true };
  });
}

/**
 * Updates configurable workspace intro-call script and discovery checklist in
 * WorkspaceSetting with optimistic version checking and an audit entry. Any
 * active admin may edit workspace settings.
 */
export async function updateWorkspaceSettings(
  db: WorkspaceDb,
  actor: WorkspaceActor,
  input: UpdateWorkspaceSettingsInput,
): Promise<UpdatedWorkspaceSettings> {
  const nextPlaybook = normalizePlaybook(input);

  return db.$transaction(async (tx: WorkspaceDb) => {
    const existing = await tx.workspaceSetting.findUnique({
      where: { key: WORKSPACE_PLAYBOOK_KEY },
      select: { key: true, value: true, version: true },
    });
    const currentVersion = existing ? Number(existing.version ?? 0) : 0;
    if (input.expectedVersion !== currentVersion) {
      throw staleError(currentVersion);
    }
    const previous = existing ? safePlaybookValue(existing.value) : defaultWorkspacePlaybook();
    const changedFields: string[] = [];
    if (previous.introCallScript !== nextPlaybook.introCallScript) {
      changedFields.push("introCallScript");
    }
    if (
      previous.discoveryChecklist.length !== nextPlaybook.discoveryChecklist.length ||
      previous.discoveryChecklist.some((item, index) => item !== nextPlaybook.discoveryChecklist[index])
    ) {
      changedFields.push("discoveryChecklist");
    }

    let saved: {
      value: unknown;
      version: number;
      updatedAt: Date;
      updatedBy: { id: string; name: string } | null;
    };

    if (existing) {
      const result = await tx.workspaceSetting.updateMany({
        where: { key: WORKSPACE_PLAYBOOK_KEY, version: input.expectedVersion },
        data: {
          value: nextPlaybook,
          version: { increment: 1 },
          updatedById: actor.userId,
        },
      });
      if (result.count !== 1) {
        const latest = await tx.workspaceSetting.findUnique({
          where: { key: WORKSPACE_PLAYBOOK_KEY },
          select: { version: true },
        });
        throw staleError(Number(latest?.version ?? 0));
      }
      const updated = await tx.workspaceSetting.findUnique({
        where: { key: WORKSPACE_PLAYBOOK_KEY },
        select: {
          value: true,
          version: true,
          updatedAt: true,
          updatedBy: { select: { id: true, name: true } },
        },
      });
      if (!updated) {
        throw new WorkspaceServiceError(500, "UPDATE_FAILED", "Unable to save workspace settings.");
      }
      saved = updated;
    } else {
      try {
        saved = await tx.workspaceSetting.create({
          data: {
            key: WORKSPACE_PLAYBOOK_KEY,
            value: nextPlaybook,
            version: 1,
            updatedById: actor.userId,
          },
          select: {
            value: true,
            version: true,
            updatedAt: true,
            updatedBy: { select: { id: true, name: true } },
          },
        });
      } catch (error) {
        const code = (error as { code?: string } | null)?.code;
        if (code === "P2002") throw staleError(0);
        throw error;
      }
    }

    const nextVersion = Number(saved.version ?? currentVersion + 1);
    const stored = safePlaybookValue(saved.value);
    await tx.activityLog.create({
      data: {
        actorId: actor.userId,
        entityType: "WorkspaceSetting",
        entityId: WORKSPACE_PLAYBOOK_KEY,
        action: "workspace.settings_updated",
        metadata: {
          version: nextVersion,
          previousVersion: currentVersion,
          changedFields:
            changedFields.length > 0
              ? changedFields
              : ["introCallScript", "discoveryChecklist"],
        },
      },
    });

    return {
      workspace: {
        introCallScript: stored.introCallScript,
        discoveryChecklist: stored.discoveryChecklist,
        version: nextVersion,
        updatedAt: toIso(saved.updatedAt),
        updatedBy: saved.updatedBy
          ? { id: saved.updatedBy.id, name: saved.updatedBy.name }
          : null,
      },
    };
  });
}
