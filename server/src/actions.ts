// Actions for the Packing List Checker.
// The comparison itself runs live in the client; these actions only
// persist finished checks so the history survives a refresh, plus the
// per-check workflow status and the saved email signature.

import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { desc, eq } from "drizzle-orm";
import * as schema from "./schema";

const numOrNull = z.number().finite().min(0).max(1_000_000_000).nullable();

const verdictEnum = z.enum(schema.VERDICTS);
const statusEnum = z.enum(schema.CHECK_STATUSES);

const checkShape = z.object({
  id: z.number(),
  poNumber: z.string(),
  factory: z.string(),
  buyer: z.string(),
  style: z.string(),
  invoiceNo: z.string(),
  container: z.string(),
  shipmentMode: z.string(),
  cutOffDate: z.string(),
  tolerancePct: z.number(),
  orderQty: z.number().nullable(),
  dummyShipQty: z.number().nullable(),
  dummyCartons: z.number().nullable(),
  dummyCbm: z.number().nullable(),
  dummyNetWeight: z.number().nullable(),
  dummyGrossWeight: z.number().nullable(),
  finalShipQty: z.number().nullable(),
  finalCartons: z.number().nullable(),
  finalCbm: z.number().nullable(),
  finalNetWeight: z.number().nullable(),
  finalGrossWeight: z.number().nullable(),
  verdict: verdictEnum,
  reasons: z.array(z.string()),
  detailSummary: z.string(),
  containerType: z.string(),
  containerCount: z.number().nullable(),
  status: statusEnum,
  version: z.number(),
  createdAt: z.string(),
});

type CheckRow = typeof schema.checks.$inferSelect;

function toCheck(row: CheckRow): z.infer<typeof checkShape> {
  let reasons: string[] = [];
  try {
    const parsed: unknown = JSON.parse(row.reasons);
    if (Array.isArray(parsed)) {
      reasons = parsed.filter((r): r is string => typeof r === "string");
    }
  } catch {
    reasons = [];
  }
  return {
    id: row.id,
    poNumber: row.poNumber,
    factory: row.factory,
    buyer: row.buyer,
    style: row.style,
    invoiceNo: row.invoiceNo,
    container: row.container,
    shipmentMode: row.shipmentMode,
    cutOffDate: row.cutOffDate,
    tolerancePct: row.tolerancePct,
    orderQty: row.orderQty,
    dummyShipQty: row.dummyShipQty,
    dummyCartons: row.dummyCartons,
    dummyCbm: row.dummyCbm,
    dummyNetWeight: row.dummyNetWeight,
    dummyGrossWeight: row.dummyGrossWeight,
    finalShipQty: row.finalShipQty,
    finalCartons: row.finalCartons,
    finalCbm: row.finalCbm,
    finalNetWeight: row.finalNetWeight,
    finalGrossWeight: row.finalGrossWeight,
    verdict: row.verdict,
    reasons,
    detailSummary: row.detailSummary,
    containerType: row.containerType,
    containerCount: row.containerCount,
    status: row.status,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
  };
}

const saveCheckResponse = z.object({ id: z.number() });
const okResponse = z.object({ ok: z.literal(true) });

const checkFields = {
  poNumber: z.string().trim().min(1).max(60),
  factory: z.string().trim().max(120),
  buyer: z.string().trim().max(80),
  style: z.string().trim().max(80),
  invoiceNo: z.string().trim().max(60),
  container: z.string().trim().max(60),
  shipmentMode: z.string().trim().max(20),
  cutOffDate: z.string().trim().max(10),
  tolerancePct: z.number().finite().min(0).max(100),
  orderQty: numOrNull,
  dummyShipQty: numOrNull,
  dummyCartons: numOrNull,
  dummyCbm: numOrNull,
  dummyNetWeight: numOrNull,
  dummyGrossWeight: numOrNull,
  finalShipQty: numOrNull,
  finalCartons: numOrNull,
  finalCbm: numOrNull,
  finalNetWeight: numOrNull,
  finalGrossWeight: numOrNull,
  verdict: verdictEnum,
  reasons: z.array(z.string().max(300)).max(30),
  detailSummary: z.string().max(6000),
  containerType: z.string().trim().max(10),
  containerCount: numOrNull,
};

type CheckFields = z.infer<z.ZodObject<typeof checkFields>>;

function valuesFrom(args: CheckFields) {
  return {
    poNumber: args.poNumber,
    factory: args.factory,
    buyer: args.buyer,
    style: args.style,
    invoiceNo: args.invoiceNo,
    container: args.container,
    shipmentMode: args.shipmentMode,
    cutOffDate: args.cutOffDate,
    tolerancePct: args.tolerancePct,
    orderQty: args.orderQty,
    dummyShipQty: args.dummyShipQty,
    dummyCartons: args.dummyCartons,
    dummyCbm: args.dummyCbm,
    dummyNetWeight: args.dummyNetWeight,
    dummyGrossWeight: args.dummyGrossWeight,
    finalShipQty: args.finalShipQty,
    finalCartons: args.finalCartons,
    finalCbm: args.finalCbm,
    finalNetWeight: args.finalNetWeight,
    finalGrossWeight: args.finalGrossWeight,
    verdict: args.verdict,
    reasons: JSON.stringify(args.reasons),
    detailSummary: args.detailSummary,
    containerType: args.containerType,
    containerCount: args.containerCount,
  };
}

export const Actions = {
  saveCheck: defineAction({
    description:
      "Saves one packing-list check (order details, dummy and final figures, verdict and reasons) to the history as a new row.",
    request: z.object(checkFields),
    response: saveCheckResponse,
    handler: async (ctx, args): Promise<z.infer<typeof saveCheckResponse>> => {
      const db = ctx.db<typeof schema>();
      const result = await db
        .insert(schema.checks)
        .values(valuesFrom(args))
        .returning({ id: schema.checks.id });
      const inserted = result[0];
      if (!inserted) throw new Error("saveCheck: insert returned no rows");
      ctx.invalidateQueries();
      return { id: inserted.id };
    },
  }),

  updateCheck: defineAction({
    description:
      "Overwrites one existing saved check with new figures and bumps its version number, keeping the same history row.",
    request: z.object({ id: z.number().int().positive(), ...checkFields }),
    response: saveCheckResponse,
    handler: async (ctx, args): Promise<z.infer<typeof saveCheckResponse>> => {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({ version: schema.checks.version })
        .from(schema.checks)
        .where(eq(schema.checks.id, args.id))
        .limit(1);
      const existing = rows[0];
      if (!existing) throw new Error("That saved check no longer exists.");
      await db
        .update(schema.checks)
        .set({ ...valuesFrom(args), version: existing.version + 1 })
        .where(eq(schema.checks.id, args.id));
      ctx.invalidateQueries();
      return { id: args.id };
    },
  }),

  findByPo: defineAction({
    description:
      "Finds saved checks with an exact PO number, newest first, so the client can ask whether to update an existing check or save a new version.",
    request: z.object({ poNumber: z.string().trim().min(1).max(60) }),
    response: z.object({
      matches: z.array(
        z.object({
          id: z.number(),
          factory: z.string(),
          version: z.number(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({
          id: schema.checks.id,
          factory: schema.checks.factory,
          version: schema.checks.version,
          createdAt: schema.checks.createdAt,
        })
        .from(schema.checks)
        .where(eq(schema.checks.poNumber, args.poNumber))
        .orderBy(desc(schema.checks.id))
        .limit(20);
      return {
        matches: rows.map((row) => ({
          id: row.id,
          factory: row.factory,
          version: row.version,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },
  }),

  listChecks: defineAction({
    description:
      "Lists saved checks for the history, newest first, with PO, factory, date, verdict, status and version.",
    request: z.object({
      limit: z.number().int().positive().max(200).default(100),
    }),
    response: z.object({
      checks: z.array(
        z.object({
          id: z.number(),
          poNumber: z.string(),
          factory: z.string(),
          verdict: verdictEnum,
          status: statusEnum,
          version: z.number(),
          cutOffDate: z.string(),
          statusChangedAt: z.string().nullable(),
          createdAt: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select({
          id: schema.checks.id,
          poNumber: schema.checks.poNumber,
          factory: schema.checks.factory,
          verdict: schema.checks.verdict,
          status: schema.checks.status,
          version: schema.checks.version,
          cutOffDate: schema.checks.cutOffDate,
          statusChangedAt: schema.checks.statusChangedAt,
          createdAt: schema.checks.createdAt,
        })
        .from(schema.checks)
        .orderBy(desc(schema.checks.id))
        .limit(args.limit);
      return {
        checks: rows.map((row) => ({
          id: row.id,
          poNumber: row.poNumber,
          factory: row.factory,
          verdict: row.verdict,
          status: row.status,
          version: row.version,
          cutOffDate: row.cutOffDate,
          statusChangedAt: row.statusChangedAt
            ? row.statusChangedAt.toISOString()
            : null,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },
  }),

  getCheck: defineAction({
    description: "Loads one saved check in full so it can be reopened.",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ check: checkShape.nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.checks)
        .where(eq(schema.checks.id, args.id))
        .limit(1);
      const row = rows[0];
      return { check: row ? toCheck(row) : null };
    },
  }),

  setCheckStatus: defineAction({
    description:
      "Sets the workflow status of one saved check (Checked, Sent to factory, Buyer approved, Booking amended, Handed over).",
    request: z.object({ id: z.number().int().positive(), status: statusEnum }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .update(schema.checks)
        .set({ status: args.status, statusChangedAt: new Date() })
        .where(eq(schema.checks.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteCheck: defineAction({
    description: "Deletes one saved check from the history.",
    request: z.object({ id: z.number().int().positive() }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db.delete(schema.checks).where(eq(schema.checks.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getSignature: defineAction({
    description: "Loads the saved email signature used in the email drafts.",
    request: z.object({}),
    response: z.object({ signature: z.string() }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.settings)
        .where(eq(schema.settings.key, "signature"))
        .limit(1);
      return { signature: rows[0]?.value ?? "" };
    },
  }),

  saveSignature: defineAction({
    description: "Saves the email signature used in the email drafts.",
    request: z.object({ signature: z.string().max(600) }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.settings)
        .values({ key: "signature", value: args.signature })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: args.signature },
        });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getAppSettings: defineAction({
    description:
      "Loads the Version 3 app settings: typical container capacities (JSON) and saved tolerance % per buyer (JSON).",
    request: z.object({}),
    response: z.object({
      containerCapacity: z.string(),
      buyerTolerances: z.string(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.settings);
      const byKey = new Map(rows.map((r) => [r.key, r.value]));
      return {
        containerCapacity: byKey.get("container_capacity") ?? "",
        buyerTolerances: byKey.get("buyer_tolerances") ?? "",
      };
    },
  }),

  saveContainerCapacity: defineAction({
    description:
      "Saves the typical container capacities (JSON) used by the container fit check.",
    request: z.object({ json: z.string().max(2000) }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.settings)
        .values({ key: "container_capacity", value: args.json })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: args.json },
        });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveBuyerTolerance: defineAction({
    description:
      "Saves one buyer's order-excess tolerance % so it is restored when that buyer is chosen again.",
    request: z.object({
      buyer: z.string().trim().min(1).max(80),
      tolerancePct: z.number().finite().min(0).max(100),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.settings)
        .where(eq(schema.settings.key, "buyer_tolerances"))
        .limit(1);
      let map: Record<string, number> = {};
      try {
        const parsed: unknown = JSON.parse(rows[0]?.value ?? "{}");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          map = parsed as Record<string, number>;
        }
      } catch {
        map = {};
      }
      map[args.buyer] = args.tolerancePct;
      const json = JSON.stringify(map);
      await db
        .insert(schema.settings)
        .values({ key: "buyer_tolerances", value: json })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: json },
        });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  listFactoryLayouts: defineAction({
    description:
      "Lists the saved factory packing-list layouts (which sheet/cells hold each factory's figures).",
    request: z.object({}),
    response: z.object({
      layouts: z.array(
        z.object({
          factory: z.string(),
          layoutJson: z.string(),
          updatedAt: z.string(),
        }),
      ),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.factoryLayouts)
        .orderBy(schema.factoryLayouts.factory);
      return {
        layouts: rows.map((row) => ({
          factory: row.factory,
          layoutJson: row.layoutJson,
          updatedAt: row.updatedAt.toISOString(),
        })),
      };
    },
  }),

  saveFactoryLayout: defineAction({
    description:
      "Remembers one factory's packing-list layout (sheet and cell positions) after the user confirms an uploaded file for that factory.",
    request: z.object({
      factory: z.string().trim().min(1).max(120),
      layoutJson: z.string().max(8000),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.factoryLayouts)
        .values({
          factory: args.factory,
          layoutJson: args.layoutJson,
          updatedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: schema.factoryLayouts.factory,
          set: { layoutJson: args.layoutJson, updatedAt: new Date() },
        });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  deleteFactoryLayout: defineAction({
    description: "Deletes one saved factory packing-list layout.",
    request: z.object({ factory: z.string().trim().min(1).max(120) }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .delete(schema.factoryLayouts)
        .where(eq(schema.factoryLayouts.factory, args.factory));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
