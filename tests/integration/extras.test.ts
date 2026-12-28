import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { invoiceCreateSchema, timeEntrySchema } from "@/lib/validation/extras";
import { createPortalLink, getPortalView, listPortalLinks, revokePortalLink } from "@/server/services/portal";
import { createInvoice, listInvoices, updateInvoice } from "@/server/services/work/invoices";
import { addMilestone, createProject } from "@/server/services/work/projects";
import { listTime, logTime, removeTime } from "@/server/services/work/time";
import { workFixtures } from "./helpers/work-fixtures";

let fx: ReturnType<typeof workFixtures>;
let userId: string;
let clientId: string;
let projectId: string;
const actor = () => ({ userId });

beforeAll(async () => {
  process.env.APP_BASE_URL ??= "http://localhost:3000";
  fx = workFixtures();
  userId = (await fx.user()).id;
  clientId = (await fx.client(userId, { estimatedValue: "999999" })).id;
  projectId = (await createProject(fx.prisma, actor(), { clientId, name: "Synthetic portal project", ownerId: userId, serviceIds: [] })).id;
});
afterAll(async () => {
  await fx.prisma.invoice.deleteMany({ where: { clientId } });
  await fx.cleanup();
});

describe("time tracking", () => {
  it("totals live entries only", async () => {
    const entry = await logTime(fx.prisma, actor(), projectId, timeEntrySchema.parse({ workDate: "2026-12-01", minutes: 90 }));
    await logTime(fx.prisma, actor(), projectId, timeEntrySchema.parse({ workDate: "2026-12-02", minutes: 30 }));
    expect((await listTime(fx.prisma, projectId)).totalMinutes).toBe(120);
    await removeTime(fx.prisma, actor(), entry.id);
    expect((await listTime(fx.prisma, projectId)).totalMinutes).toBe(30);
    await expect(removeTime(fx.prisma, actor(), entry.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(timeEntrySchema.safeParse({ workDate: "2026-12-01", minutes: 1441 }).success).toBe(false);
  });
});

describe("invoices", () => {
  it("tracks payment status with exact amounts and unique numbers", async () => {
    const number = `INV-${Date.now()}`;
    const input = invoiceCreateSchema.parse({ clientId, number, amount: "0.1", dueOn: "2020-01-01" });
    const invoice = await createInvoice(fx.prisma, actor(), input);
    await expect(createInvoice(fx.prisma, actor(), input)).rejects.toMatchObject({ code: "DUPLICATE_NUMBER" });
    await createInvoice(fx.prisma, actor(), { ...input, number: `${number}-2`, amount: "0.2" });
    const second = (await listInvoices(fx.prisma, { clientId })).items.find((i: { number: string }) => i.number === `${number}-2`);
    await updateInvoice(fx.prisma, actor(), invoice.id, { expectedVersion: 0, status: "SENT" });
    await updateInvoice(fx.prisma, actor(), second.id, { expectedVersion: 0, status: "SENT" });
    const sent = await listInvoices(fx.prisma, { clientId });
    expect(sent.outstanding).toEqual([{ currency: "INR", amount: "0.3000" }]);
    expect(sent.items.every((i: { overdue: boolean }) => i.overdue)).toBe(true);
    await expect(updateInvoice(fx.prisma, actor(), invoice.id, { expectedVersion: 0, status: "PAID" })).rejects.toMatchObject({ code: "STALE_VERSION" });
    const paid = await updateInvoice(fx.prisma, actor(), invoice.id, { expectedVersion: 1, status: "PAID" });
    expect(paid.paidOn).not.toBeNull();
    expect(invoiceCreateSchema.safeParse({ clientId, number: "x", amount: "1", externalUrl: "javascript:alert(1)" }).success).toBe(false);
  });
});

describe("client portal", () => {
  it("shows only progress, and stops on revoke or expiry", async () => {
    await addMilestone(fx.prisma, actor(), projectId, { title: "Wireframes" });
    const created = await createPortalLink(fx.prisma, actor(), projectId, { label: "Client contact", days: 1 });
    const token = decodeURIComponent(created.link.split("/portal/")[1]!);
    const view = await getPortalView(fx.prisma, token);
    expect(Object.keys(view!).sort()).toEqual(["client", "deadline", "deliveryStatus", "milestones", "name", "status"]);
    expect(Object.keys(view!.client)).toEqual(["brandName"]);
    expect(await getPortalView(fx.prisma, `${token}x`)).toBeNull();
    expect(await getPortalView(fx.prisma, token, new Date(Date.now() + 2 * 86_400_000))).toBeNull();
    const [link] = (await listPortalLinks(fx.prisma, projectId)).items;
    expect(link).not.toHaveProperty("tokenHash");
    await revokePortalLink(fx.prisma, actor(), link.id);
    expect(await getPortalView(fx.prisma, token)).toBeNull();
  });
});
