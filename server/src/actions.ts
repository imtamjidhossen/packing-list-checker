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
const inspectionEnum = z.enum(schema.INSPECTION_RESULTS);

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
  previousQty: z.number().nullable(),
  airQty: z.number().nullable(),
  containerGroup: z.string(),
  inspectionDate: z.string(),
  inspectionResult: inspectionEnum,
  styleBreakdown: z.string(),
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
    previousQty: row.previousQty,
    airQty: row.airQty,
    containerGroup: row.containerGroup,
    inspectionDate: row.inspectionDate,
    inspectionResult: row.inspectionResult,
    styleBreakdown: row.styleBreakdown,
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
  previousQty: numOrNull,
  airQty: numOrNull,
  containerGroup: z.string().trim().max(80),
  inspectionDate: z.string().trim().max(10),
  inspectionResult: inspectionEnum,
  styleBreakdown: z.string().max(20000),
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
    previousQty: args.previousQty,
    airQty: args.airQty,
    containerGroup: args.containerGroup,
    inspectionDate: args.inspectionDate,
    inspectionResult: args.inspectionResult,
    styleBreakdown: args.styleBreakdown,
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
          invoiceNo: z.string(),
          verdict: verdictEnum,
          status: statusEnum,
          version: z.number(),
          cutOffDate: z.string(),
          containerGroup: z.string(),
          inspectionDate: z.string(),
          inspectionResult: inspectionEnum,
          orderQty: z.number().nullable(),
          finalShipQty: z.number().nullable(),
          finalCartons: z.number().nullable(),
          finalCbm: z.number().nullable(),
          finalNetWeight: z.number().nullable(),
          finalGrossWeight: z.number().nullable(),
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
          invoiceNo: schema.checks.invoiceNo,
          verdict: schema.checks.verdict,
          status: schema.checks.status,
          version: schema.checks.version,
          cutOffDate: schema.checks.cutOffDate,
          containerGroup: schema.checks.containerGroup,
          inspectionDate: schema.checks.inspectionDate,
          inspectionResult: schema.checks.inspectionResult,
          orderQty: schema.checks.orderQty,
          finalShipQty: schema.checks.finalShipQty,
          finalCartons: schema.checks.finalCartons,
          finalCbm: schema.checks.finalCbm,
          finalNetWeight: schema.checks.finalNetWeight,
          finalGrossWeight: schema.checks.finalGrossWeight,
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
          invoiceNo: row.invoiceNo,
          verdict: row.verdict,
          status: row.status,
          version: row.version,
          cutOffDate: row.cutOffDate,
          containerGroup: row.containerGroup,
          inspectionDate: row.inspectionDate,
          inspectionResult: row.inspectionResult,
          orderQty: row.orderQty,
          finalShipQty: row.finalShipQty,
          finalCartons: row.finalCartons,
          finalCbm: row.finalCbm,
          finalNetWeight: row.finalNetWeight,
          finalGrossWeight: row.finalGrossWeight,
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

  findByInvoice: defineAction({
    description:
      "Finds saved checks with an exact invoice number, newest first, so the client can warn when an invoice number is reused under a different PO.",
    request: z.object({ invoiceNo: z.string().trim().min(1).max(60) }),
    response: z.object({
      matches: z.array(
        z.object({
          id: z.number(),
          poNumber: z.string(),
          factory: z.string(),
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
          createdAt: schema.checks.createdAt,
        })
        .from(schema.checks)
        .where(eq(schema.checks.invoiceNo, args.invoiceNo))
        .orderBy(desc(schema.checks.id))
        .limit(20);
      return {
        matches: rows.map((row) => ({
          id: row.id,
          poNumber: row.poNumber,
          factory: row.factory,
          createdAt: row.createdAt.toISOString(),
        })),
      };
    },
  }),

  listCheckVersions: defineAction({
    description:
      "Lists every saved version of one PO in full, newest first, so a reopened check can show what changed since the previous version.",
    request: z.object({ poNumber: z.string().trim().min(1).max(60) }),
    response: z.object({ checks: z.array(checkShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.checks)
        .where(eq(schema.checks.poNumber, args.poNumber))
        .orderBy(desc(schema.checks.id))
        .limit(20);
      return { checks: rows.map(toCheck) };
    },
  }),

  exportBackup: defineAction({
    description:
      "Exports the full backup: every saved check in full, all settings, and all factory layouts, as JSON strings the client downloads as one file.",
    request: z.object({}),
    response: z.object({
      exportedAt: z.string(),
      checksJson: z.string(),
      settingsJson: z.string(),
      layoutsJson: z.string(),
      checkCount: z.number(),
      layoutCount: z.number(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const checkRows = await db
        .select()
        .from(schema.checks)
        .orderBy(schema.checks.id);
      const settingRows = await db.select().from(schema.settings);
      const layoutRows = await db.select().from(schema.factoryLayouts);
      return {
        exportedAt: new Date().toISOString(),
        checksJson: JSON.stringify(checkRows.map(toCheck)),
        settingsJson: JSON.stringify(
          settingRows.map((r) => ({ key: r.key, value: r.value })),
        ),
        layoutsJson: JSON.stringify(
          layoutRows.map((r) => ({
            factory: r.factory,
            layoutJson: r.layoutJson,
            updatedAt: r.updatedAt.toISOString(),
          })),
        ),
        checkCount: checkRows.length,
        layoutCount: layoutRows.length,
      };
    },
  }),

  importBackup: defineAction({
    description:
      "Restores a backup: inserts checks that are not already in the history (matched by PO + creation time), upserts settings and factory layouts. Returns how many rows were restored.",
    request: z.object({
      checksJson: z.string().max(4_000_000),
      settingsJson: z.string().max(500_000),
      layoutsJson: z.string().max(500_000),
    }),
    response: z.object({
      restoredChecks: z.number(),
      restoredSettings: z.number(),
      restoredLayouts: z.number(),
    }),
    handler: async (
      ctx,
      args,
    ): Promise<{
      restoredChecks: number;
      restoredSettings: number;
      restoredLayouts: number;
    }> => {
      const db = ctx.db<typeof schema>();
      const parseArr = (s: string): unknown[] => {
        try {
          const p: unknown = JSON.parse(s);
          return Array.isArray(p) ? p : [];
        } catch {
          return [];
        }
      };
      const existing = await db
        .select({
          poNumber: schema.checks.poNumber,
          createdAt: schema.checks.createdAt,
        })
        .from(schema.checks);
      const existingKeys = new Set(
        existing.map((r) => `${r.poNumber}|${r.createdAt.toISOString()}`),
      );
      let restoredChecks = 0;
      for (const raw of parseArr(args.checksJson)) {
        const parsed = checkShape.safeParse(raw);
        if (!parsed.success) continue;
        const c = parsed.data;
        const key = `${c.poNumber}|${c.createdAt}`;
        if (existingKeys.has(key)) continue;
        existingKeys.add(key);
        await db.insert(schema.checks).values({
          ...valuesFrom(c),
          status: c.status,
          version: c.version,
          createdAt: new Date(c.createdAt),
        });
        restoredChecks++;
      }
      let restoredSettings = 0;
      for (const raw of parseArr(args.settingsJson)) {
        if (!raw || typeof raw !== "object") continue;
        const rec = raw as Record<string, unknown>;
        if (typeof rec.key !== "string" || typeof rec.value !== "string") {
          continue;
        }
        await db
          .insert(schema.settings)
          .values({ key: rec.key, value: rec.value })
          .onConflictDoUpdate({
            target: schema.settings.key,
            set: { value: rec.value },
          });
        restoredSettings++;
      }
      let restoredLayouts = 0;
      for (const raw of parseArr(args.layoutsJson)) {
        if (!raw || typeof raw !== "object") continue;
        const rec = raw as Record<string, unknown>;
        if (
          typeof rec.factory !== "string" ||
          typeof rec.layoutJson !== "string"
        ) {
          continue;
        }
        await db
          .insert(schema.factoryLayouts)
          .values({
            factory: rec.factory,
            layoutJson: rec.layoutJson,
            updatedAt: new Date(),
          })
          .onConflictDoUpdate({
            target: schema.factoryLayouts.factory,
            set: { layoutJson: rec.layoutJson, updatedAt: new Date() },
          });
        restoredLayouts++;
      }
      ctx.invalidateQueries();
      return { restoredChecks, restoredSettings, restoredLayouts };
    },
  }),

  getV4Settings: defineAction({
    description:
      "Loads the Version 4 settings: the air volumetric-weight factor (kg per CBM) and the last-backup date.",
    request: z.object({}),
    response: z.object({
      volumetricFactor: z.string(),
      lastBackup: z.string(),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.settings);
      const byKey = new Map(rows.map((r) => [r.key, r.value]));
      return {
        volumetricFactor: byKey.get("volumetric_factor") ?? "",
        lastBackup: byKey.get("last_backup") ?? "",
      };
    },
  }),

  saveVolumetricFactor: defineAction({
    description:
      "Saves the air volumetric-weight factor (kg per CBM, default 167) used by the air-mode warning.",
    request: z.object({ factor: z.number().finite().min(1).max(1000) }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.settings)
        .values({ key: "volumetric_factor", value: String(args.factor) })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: String(args.factor) },
        });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getAllSettings: defineAction({
    description:
      "Loads every saved setting (key/value pairs) so the client can read the Version 5 preferences: letterhead, defaults, chase timing, sanity threshold, display options, PDF options and Cc hints.",
    request: z.object({}),
    response: z.object({
      entries: z.array(z.object({ key: z.string(), value: z.string() })),
    }),
    async handler(ctx) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.settings);
      return {
        entries: rows.map((r) => ({ key: r.key, value: r.value })),
      };
    },
  }),

  saveSetting: defineAction({
    description:
      "Saves one setting value under its key (used for the Version 5 preferences JSON and similar small values).",
    request: z.object({
      key: z.string().trim().min(1).max(60),
      value: z.string().max(20000),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.settings)
        .values({ key: args.key, value: args.value })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: args.value },
        });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  saveLastBackup: defineAction({
    description: "Records the date of the most recent backup export.",
    request: z.object({ date: z.string().max(40) }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db<typeof schema>();
      await db
        .insert(schema.settings)
        .values({ key: "last_backup", value: args.date })
        .onConflictDoUpdate({
          target: schema.settings.key,
          set: { value: args.date },
        });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
