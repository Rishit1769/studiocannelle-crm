import { z } from "zod";
import { DEFAULT_OWNER_EMAIL, createClientSchema } from "@/lib/validation/clients";
import { consumeRateLimit } from "@/server/auth/rate-limit";
import { createClient } from "@/server/services/clients";
import { audit, type WorkDb } from "@/server/services/work/common";
import { notify } from "@/server/services/work/notifications";

export const enquirySchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  brand: z.string().trim().max(200).optional(),
  email: z.email().max(200).optional(),
  phone: z.string().trim().max(40).optional(),
  website: z.string().trim().max(300).optional(),
  message: z.string().trim().max(2000).optional(),
}).refine((value) => value.email || value.phone, { message: "An email or phone number is required.", path: ["email"] });

export type Enquiry = z.infer<typeof enquirySchema>;

export const ENQUIRY_LIMIT = { limit: 20, windowMs: 60 * 60_000 };

export async function sameSecret(a: string, b: string): Promise<boolean> {
  const digest = async (value: string) =>
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  return x.reduce((diff, byte, i) => diff | (byte ^ y[i]!), 0) === 0;
}

export async function allowEnquiry(db: WorkDb, source: string, now = new Date()) {
  const { allowed } = await consumeRateLimit(db, { scope: "website-enquiry", identifier: source, ...ENQUIRY_LIMIT, now });
  return allowed;
}

/** Turns a website form submission into a new lead owned by the default owner. */
export async function createEnquiryLead(db: WorkDb, input: Enquiry, now = new Date()) {
  const owner =
    (await db.user.findFirst({ where: { email: DEFAULT_OWNER_EMAIL, state: "ACTIVE", role: "ADMIN" } })) ??
    (await db.user.findFirst({ where: { state: "ACTIVE", role: "ADMIN" }, orderBy: { createdAt: "asc" } }));
  if (!owner) throw new Error("No active member can own the lead.");

  const { client } = await createClient(
    db,
    { userId: owner.id },
    createClientSchema.parse({
      brandName: input.brand || input.name,
      source: "Website",
      ownerId: owner.id,
      nextAction: "Respond to website enquiry",
      nextActionAt: new Date(now.getTime() + 86_400_000).toISOString(),
      contacts: [{ name: input.name, ...(input.email ? { email: input.email } : {}), ...(input.phone ? { phone: input.phone } : {}) }],
      // Possible duplicates are recorded and left for a person to merge.
      confirmDuplicate: true,
    }),
    { now },
  );
  // Visitor text is kept as audit data, never parsed as markup or instructions.
  await audit(db, null, "Client", client.id, "enquiry.received", {
    message: input.message ?? "",
    website: input.website ?? "",
  });
  await notify(
    db,
    {
      recipientIds: [owner.id],
      type: "enquiry",
      title: `Website enquiry: ${client.brandName}`.slice(0, 300),
      href: `/clients/${client.id}`,
      key: `enquiry:${client.id}`,
    },
    now,
  );
  return client;
}
