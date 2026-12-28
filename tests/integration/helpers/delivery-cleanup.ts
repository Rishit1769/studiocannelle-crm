/** Rows the stage automations create, which block client deletion. */
export async function deleteDeliveryRows(prisma: unknown, clientIds: string[]) {
  const db = prisma as Record<string, { deleteMany(args: unknown): Promise<unknown> }>;
  const where = { clientId: { in: clientIds } };
  for (const model of ["task", "event", "proposal", "project"]) await db[model]!.deleteMany({ where });
}
