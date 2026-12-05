// Drizzle schema for the Packing List Checker.
// One row per saved check: the order details, both figure sets
// (dummy/booking and final packing list), the verdict, and the
// plain-English reasons that produced it. Version 2 adds shipment
// details, an order-excess tolerance, a workflow status per check,
// a version number (for duplicate-PO saves), and a settings table
// that holds the user's saved email signature. Version 3 adds the
// detail-check summary saved with a check, the container plan
// (type + count), a status-changed timestamp (for "Chase" badges),
// and a factory_layouts table that remembers where each factory's
// packing-list figures live inside its Excel files. The settings
// table also holds container capacities and per-buyer tolerances
// as JSON under their own keys.

import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const VERDICTS = [
  "ok",
  "tolerance",
  "amend",
  "hold",
  "incomplete",
] as const;

export const CHECK_STATUSES = [
  "checked",
  "sent_factory",
  "buyer_approved",
  "booking_amended",
  "inspection_done",
  "handed_over",
] as const;

export const INSPECTION_RESULTS = [
  "not_yet",
  "pass",
  "fail",
  "re_inspection",
] as const;

export const checks = sqliteTable("checks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  poNumber: text("po_number").notNull(),
  factory: text("factory").notNull(),
  buyer: text("buyer").notNull().default("Payperwear"),
  style: text("style").notNull().default(""),
  invoiceNo: text("invoice_no").notNull().default(""),
  container: text("container").notNull().default(""),
  shipmentMode: text("shipment_mode").notNull().default("Sea"),
  cutOffDate: text("cut_off_date").notNull().default(""),
  tolerancePct: real("tolerance_pct").notNull().default(0),
  orderQty: real("order_qty"),
  dummyShipQty: real("dummy_ship_qty"),
  dummyCartons: real("dummy_cartons"),
  dummyCbm: real("dummy_cbm"),
  dummyNetWeight: real("dummy_net_weight"),
  dummyGrossWeight: real("dummy_gross_weight"),
  finalShipQty: real("final_ship_qty"),
  finalCartons: real("final_cartons"),
  finalCbm: real("final_cbm"),
  finalNetWeight: real("final_net_weight"),
  finalGrossWeight: real("final_gross_weight"),
  verdict: text("verdict", { enum: VERDICTS }).notNull(),
  reasons: text("reasons").notNull(), // JSON array of strings
  detailSummary: text("detail_summary").notNull().default(""),
  containerType: text("container_type").notNull().default(""),
  containerCount: real("container_count"),
  // Version 4: partial shipments, air qty, container groups, inspection
  // and the per-style breakdown (JSON) saved with a multi-style check.
  previousQty: real("previous_qty"),
  airQty: real("air_qty"),
  containerGroup: text("container_group").notNull().default(""),
  inspectionDate: text("inspection_date").notNull().default(""),
  inspectionResult: text("inspection_result", { enum: INSPECTION_RESULTS })
    .notNull()
    .default("not_yet"),
  styleBreakdown: text("style_breakdown").notNull().default(""),
  status: text("status", { enum: CHECK_STATUSES })
    .notNull()
    .default("checked"),
  statusChangedAt: integer("status_changed_at", { mode: "timestamp_ms" }),
  version: integer("version").notNull().default(1),
  createdAt: integer("created_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const factoryLayouts = sqliteTable("factory_layouts", {
  factory: text("factory").primaryKey(),
  layoutJson: text("layout_json").notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date()),
});
