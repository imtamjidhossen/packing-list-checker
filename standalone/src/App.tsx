import { useEffect, useMemo, useRef, useState } from "react";
import {
  Building2,
  CheckCircle2,
  ClipboardCheck,
  ClipboardList,
  FileText,
  History as HistoryIcon,
  LayoutDashboard,
  Moon,
  Monitor,
  OctagonAlert,
  PencilLine,
  Plus,
  SearchX,
  Settings as SettingsIcon,
  Sun,
} from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
  CONTAINER_TYPES,
  containerFit,
  cutOffInfo,
  parseCapacities,
  readDetailFile,
  readMultiStyleFile,
  workingDaysBetween,
  type ContainerCapacity,
  type ContainerTypeKey,
  type DetailResult,
  type FactoryLayout,
  type MultiStyleResult,
} from "./detailCheck";

// Standalone build: the Space SDK's field-attribute helper and safe-area
// scrim are replaced with local no-ops (they only added input attributes
// and a notch scrim inside the Space shell).
const SafeAreaTopScrim = (_props: { backgroundColor?: string }) => null;
const FIELDS: Record<string, Record<string, Record<string, unknown>>> =
  new Proxy(
    {},
    {
      get: () =>
        new Proxy({}, { get: () => ({}) }),
    },
  ) as Record<string, Record<string, Record<string, unknown>>>;

type SavedCheck = ApiResponse<typeof api, "getCheck">["check"];
type HistoryItem = ApiResponse<typeof api, "listChecks">["checks"][number];
type Verdict = "ok" | "tolerance" | "amend" | "hold" | "incomplete";

// One row of a saved multi-style breakdown (stored as JSON with a check).
interface StyleBreakdownRow {
  styleName: string;
  sheetName: string;
  orderQty: number | null;
  previousQty: number;
  seaQty: number | null;
  airQty: number;
  cartons: number | null;
  cbm: number | null;
  netWeight: number | null;
  grossWeight: number | null;
}
type CheckStatus =
  | "checked"
  | "sent_factory"
  | "buyer_approved"
  | "booking_amended"
  | "inspection_done"
  | "handed_over";
type InspectionResult = "not_yet" | "pass" | "fail" | "re_inspection";

// ---------------------------------------------------------------------------
// Types and field definitions
// ---------------------------------------------------------------------------

type FigureKey = "shipQty" | "cartons" | "cbm" | "netWeight" | "grossWeight";
type FigureSet = Record<FigureKey, string>;

interface FieldDef {
  key: FigureKey;
  label: string;
  bn: string;
  unit: string;
  decimals: 0 | 2;
  dummyField: string;
  finalField: string;
  aliases: string[];
}

const FIELD_DEFS: FieldDef[] = [
  {
    key: "shipQty",
    label: "Ship qty",
    bn: "শিপ পরিমাণ",
    unit: "pcs",
    decimals: 0,
    dummyField: "dummyShipQty",
    finalField: "finalShipQty",
    aliases: ["shipqty", "shipquantity", "shippedqty", "shippedquantity", "shippingqty", "qty", "quantity", "pcs", "totalqty", "totalquantity"],
  },
  {
    key: "cartons",
    label: "Cartons",
    bn: "কার্টুন সংখ্যা",
    unit: "",
    decimals: 0,
    dummyField: "dummyCartons",
    finalField: "finalCartons",
    aliases: ["cartons", "carton", "ctn", "ctns", "noofcartons", "numberofcartons", "totalcartons", "cartonqty"],
  },
  {
    key: "cbm",
    label: "CBM",
    bn: "সিবিএম",
    unit: "m³",
    decimals: 2,
    dummyField: "dummyCbm",
    finalField: "finalCbm",
    aliases: ["cbm", "volume", "cbmm3", "totalcbm", "totalvolume"],
  },
  {
    key: "netWeight",
    label: "Net weight",
    bn: "নেট ওজন",
    unit: "kg",
    decimals: 2,
    dummyField: "dummyNetWeight",
    finalField: "finalNetWeight",
    aliases: ["netweight", "netwt", "netweightkg", "nweight", "totalnetweight", "nettweight"],
  },
  {
    key: "grossWeight",
    label: "Gross weight",
    bn: "গ্রস ওজন",
    unit: "kg",
    decimals: 2,
    dummyField: "dummyGrossWeight",
    finalField: "finalGrossWeight",
    aliases: ["grossweight", "grosswt", "grossweightkg", "gweight", "totalgrossweight"],
  },
];

const EMPTY_SET: FigureSet = {
  shipQty: "",
  cartons: "",
  cbm: "",
  netWeight: "",
  grossWeight: "",
};

const FACTORIES = [
  "Ahsan Composite",
  "Ibrahim Knit Garments",
  "Mahdeen Sweaters",
  "RKG Ltd",
  "Niagara Textiles",
  "Other",
];

const STATUS_OPTIONS: { value: CheckStatus; label: string }[] = [
  { value: "checked", label: "Checked" },
  { value: "sent_factory", label: "Sent to factory" },
  { value: "buyer_approved", label: "Buyer approved" },
  { value: "booking_amended", label: "Booking amended" },
  { value: "inspection_done", label: "Inspection done" },
  { value: "handed_over", label: "Handed over" },
];

const INSPECTION_OPTIONS: { value: InspectionResult; label: string }[] = [
  { value: "not_yet", label: "Not yet" },
  { value: "pass", label: "Pass" },
  { value: "fail", label: "Fail" },
  { value: "re_inspection", label: "Re-inspection" },
];

const VERDICT_LABELS: Record<Verdict, string> = {
  ok: "OK to proceed",
  tolerance: "Within tolerance – confirm buyer approval",
  amend: "Amend booking before handover",
  hold: "Hold — do not hand over",
  incomplete: "Incomplete",
};

const VERDICT_BADGES: Record<Verdict, string> = {
  ok: "OK",
  tolerance: "TOLERANCE",
  amend: "AMEND",
  hold: "HOLD",
  incomplete: "INCOMPLETE",
};

// Sample data from PO 2026-479 (Ahsan Composite), pre-filled for testing.
const SAMPLE = {
  poNumber: "2026-479",
  factory: "Ahsan Composite",
  invoiceNo: "ACL/EXP-2026/1119",
  orderQty: "86200",
  dummy: {
    shipQty: "86550",
    cartons: "1003",
    cbm: "62.37",
    netWeight: "14891.00",
    grossWeight: "16412.70",
  } as FigureSet,
  final: {
    shipQty: "86450",
    cartons: "1002",
    cbm: "62.30",
    netWeight: "14875.40",
    grossWeight: "16395.80",
  } as FigureSet,
};

const DRAFT_KEY = "packing-list-checker-draft-v2";
const THEME_KEY = "plc-theme";

// The six steps of the phone wizard (also the numbered sections on
// desktop). History is not a step — it is its own view.
const WIZARD_STEPS = [
  { en: "Order details", bn: "অর্ডারের তথ্য" },
  { en: "Dummy figures", bn: "ডামি সংখ্যা" },
  { en: "Final figures", bn: "ফাইনাল সংখ্যা" },
  { en: "Detail check", bn: "বিস্তারিত যাচাই" },
  { en: "Result", bn: "ফলাফল" },
  { en: "Drafts", bn: "খসড়া" },
];
const SAVE_TIMEOUT_MS = 15000;
// Build stamp shown in the footer — update this text on every build so
// the deployed build can be identified from the page itself.
const BUILD_STAMP = "Build 2026-12-05 · v4.1 verdict";

type ThemeChoice = "light" | "dark" | "system";

function loadThemeChoice(): ThemeChoice {
  try {
    const t = window.localStorage.getItem(THEME_KEY);
    return t === "light" || t === "dark" ? t : "system";
  } catch {
    return "system";
  }
}

function scrollToEl(el: HTMLElement | null) {
  if (!el) return;
  const reduce =
    typeof window !== "undefined" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
}

// ---------------------------------------------------------------------------
// Number helpers
// ---------------------------------------------------------------------------

function parseNum(raw: string): number | null {
  const t = raw.replace(/,/g, "").trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

function fmtVal(v: number | null, decimals: number): string {
  if (v == null) return "—";
  return v.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

function fmtDiff(diff: number, decimals: number): string {
  if (diff === 0) return fmtVal(0, decimals);
  const sign = diff > 0 ? "+" : "-";
  return sign + fmtVal(Math.abs(diff), decimals);
}

function fmtPct(v: number): string {
  const sign = v > 0 ? "+" : v < 0 ? "-" : "";
  return `${sign}${Math.abs(v).toFixed(2)}%`;
}

function numToStr(v: number | null): string {
  return v == null ? "" : String(v);
}

// Display form for a figure value: integers stay whole, decimal
// figures always show exactly two decimals (62.30, never
// 60.569999…) in the inputs.
function numToStrDec(v: number | null, decimals: number): string {
  if (v == null) return "";
  return decimals === 0 ? String(Math.round(v)) : v.toFixed(2);
}

function formatFigureValue(def: FieldDef, raw: string): string {
  const n = parseNum(raw);
  if (n == null) return raw;
  return numToStrDec(n, def.decimals);
}

// The signature field holds just the sender's name. Older saves may hold a
// whole multi-line sign-off block; take the name line out of it so drafts
// never print "Best regards" twice.
function signatureName(raw: string): string {
  const lines = raw
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");
  const kept = lines.filter((l) => !/^best regards,?$/i.test(l));
  return kept[0] ?? "";
}

// ---------------------------------------------------------------------------
// File / paste parsing (CSV + Excel + free text)
// ---------------------------------------------------------------------------

function normalizeKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  const pushCell = () => {
    row.push(cell);
    cell = "";
  };
  const pushRow = () => {
    pushCell();
    rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (inQuotes) {
      if (c === '"') {
        if (text.charAt(i + 1) === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ",") {
      pushCell();
    } else if (c === "\n") {
      pushRow();
    } else if (c !== "\r") {
      cell += c;
    }
  }
  if (cell !== "" || row.length > 0) pushRow();
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

interface ParsedFigures {
  figures: Partial<FigureSet>;
  orderQty: string | null;
  poNumber: string | null;
  factory: string | null;
  filledCount: number;
}

function emptyParsed(): ParsedFigures {
  return { figures: {}, orderQty: null, poNumber: null, factory: null, filledCount: 0 };
}

function matchLabel(rawKey: string): FieldDef | "orderQty" | "po" | "factory" | null {
  const key = normalizeKey(rawKey);
  if (key === "") return null;
  if (key === "orderqty" || key === "orderquantity" || key === "orderedqty" || key === "orderqtypcs") {
    return "orderQty";
  }
  if (key === "po" || key === "ponumber" || key === "pono" || key === "purchaseorder" || key === "purchaseorderno") {
    return "po";
  }
  if (key === "factory" || key === "factoryname" || key === "supplier" || key === "manufacturer") {
    return "factory";
  }
  for (const def of FIELD_DEFS) {
    if (def.aliases.includes(key)) return def;
  }
  return null;
}

function applyPair(parsed: ParsedFigures, rawKey: string, rawVal: string): boolean {
  const m = matchLabel(rawKey);
  const val = rawVal.trim();
  if (!m || val === "") return false;
  if (m === "orderQty") {
    if (parseNum(val) != null) {
      parsed.orderQty = val.replace(/,/g, "");
      return true;
    }
    return false;
  }
  if (m === "po") {
    parsed.poNumber = val;
    return true;
  }
  if (m === "factory") {
    parsed.factory = val;
    return true;
  }
  if (parseNum(val) != null) {
    parsed.figures[m.key] = val.replace(/,/g, "");
    return true;
  }
  return false;
}

function extractFromRows(rows: string[][]): ParsedFigures {
  const parsed = emptyParsed();
  let filled = 0;
  if (rows.length >= 2) {
    // Header row + data row(s): use the first data row.
    const header = rows[0] ?? [];
    const data = rows[1] ?? [];
    for (let i = 0; i < header.length; i++) {
      if (applyPair(parsed, header[i] ?? "", data[i] ?? "")) filled++;
    }
  }
  if (filled === 0) {
    // Key/value format: each row is "Field name, value".
    for (const r of rows) {
      if (r.length >= 2 && applyPair(parsed, r[0] ?? "", r[1] ?? "")) filled++;
    }
  }
  parsed.filledCount = Object.keys(parsed.figures).length;
  return parsed;
}

function parsePastedText(text: string): ParsedFigures {
  const parsed = emptyParsed();
  // Split pasted email/WhatsApp text into "label: value" pairs. Separators
  // seen in the wild: colon, tab, comma, equals, or two+ spaces.
  const rows: string[][] = [];
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim();
    if (t === "") continue;
    // "Label: value" / "Label = value" / tab-separated. The value keeps its
    // thousands commas — parseNum strips them later.
    const m = t.match(/^(.*?)\s*[:=\t]\s*(.+)$/);
    if (m && m[1] && m[2]) {
      rows.push([m[1], m[2]]);
      continue;
    }
    // "Label, value" — only when the part before the first comma is a label
    // (no digits), so a bare number like "86,550" is never split apart.
    const commaIdx = t.indexOf(",");
    if (commaIdx > 0 && !/\d/.test(t.slice(0, commaIdx))) {
      rows.push([t.slice(0, commaIdx), t.slice(commaIdx + 1)]);
      continue;
    }
    const twoSpace = t.split(/\s{2,}/);
    if (twoSpace.length >= 2) {
      rows.push([twoSpace[0] ?? "", twoSpace.slice(1).join(" ")]);
    }
  }
  for (const r of rows) {
    applyPair(parsed, r[0] ?? "", r[1] ?? "");
  }
  parsed.filledCount = Object.keys(parsed.figures).length;
  return parsed;
}

async function readFigureFile(file: File): Promise<ParsedFigures> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".csv") || name.endsWith(".txt")) {
    return extractFromRows(parseCsv(await file.text()));
  }
  const XLSX = await import("xlsx");
  const wb = XLSX.read(await file.arrayBuffer());
  const firstSheetName = wb.SheetNames[0];
  if (!firstSheetName) throw new Error("No sheet found in this file.");
  const sheet = wb.Sheets[firstSheetName];
  if (!sheet) throw new Error("No sheet found in this file.");
  const aoa = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    raw: false,
  }) as unknown[][];
  const rows = aoa.map((r) => r.map((c) => String(c ?? "")));
  return extractFromRows(rows);
}

const TEMPLATE_CSV = [
  "Field,Value",
  "PO number,",
  "Factory,",
  "Order qty,",
  "Ship qty,",
  "Cartons,",
  "CBM,",
  "Net weight,",
  "Gross weight,",
  "",
].join("\n");

// ---------------------------------------------------------------------------
// Comparison logic
// ---------------------------------------------------------------------------

interface RowResult {
  def: FieldDef;
  dummy: number | null;
  final: number | null;
  diff: number | null;
  changed: boolean;
}

interface Issue {
  text: string;
  blocking: boolean;
}

interface SanityRow {
  key: string;
  label: string;
  unit: string;
  dummy: number | null;
  final: number | null;
  changePct: number | null;
  suspicious: boolean;
}

interface Analysis {
  rows: RowResult[];
  issues: Issue[];
  reasons: string[];
  verdict: Verdict;
  incompleteReasons: string[];
  sanity: SanityRow[];
  sanityWarnings: string[];
  orderQtyNum: number | null;
  excessPcs: number | null;
  excessPct: number | null;
  excessNote: string | null;
  anyChange: boolean;
  shortBalance: number;
  shortPct: number;
  shortBeyond: boolean;
}

const SANITY_THRESHOLD_PCT = 20;

function ratio(num: number | null, den: number | null): number | null {
  if (num == null || den == null || den === 0) return null;
  return num / den;
}

function sanityRow(
  key: string,
  label: string,
  unit: string,
  d: number | null,
  f: number | null,
): SanityRow {
  let changePct: number | null = null;
  if (d != null && f != null && d !== 0) {
    changePct = Math.round(((f - d) / Math.abs(d)) * 10000) / 100;
  }
  return {
    key,
    label,
    unit,
    dummy: d,
    final: f,
    changePct,
    suspicious: changePct != null && Math.abs(changePct) >= SANITY_THRESHOLD_PCT,
  };
}

function analyze(
  poNumber: string,
  factory: string,
  orderQtyRaw: string,
  tolerancePct: number,
  dummy: FigureSet,
  fin: FigureSet,
  // True when the detail check covered only part of the shipment
  // (some style sheets were NOT checked): no balance may be computed
  // against the full order qty from partial figures.
  partialCheck = false,
  // Version 4 partial shipments: quantities already shipped in earlier
  // shipments, plus any AIR QTY in this shipment. The balance is
  // always computed by the app as Order − Previous − This shipment
  // (this shipment includes its air qty) — never copied from a sheet,
  // because factories use opposite sign conventions for "balance".
  previousQty = 0,
  airQty = 0,
): Analysis {
  const issues: Issue[] = [];
  const incompleteReasons: string[] = [];
  const orderQtyNum = parseNum(orderQtyRaw);

  if (poNumber.trim() === "") incompleteReasons.push("PO number is blank.");
  if (factory.trim() === "") incompleteReasons.push("Factory is not selected.");
  if (orderQtyNum == null) {
    incompleteReasons.push("Order qty is blank.");
  } else if (orderQtyNum <= 0) {
    incompleteReasons.push("Order qty is zero — please type the real order qty.");
  }

  const rows: RowResult[] = FIELD_DEFS.map((def) => {
    const d = parseNum(dummy[def.key]);
    const f = parseNum(fin[def.key]);
    if (d == null) {
      incompleteReasons.push(`Dummy ${def.label.toLowerCase()} is blank.`);
    } else if (d <= 0) {
      incompleteReasons.push(`Dummy ${def.label.toLowerCase()} is zero — please check the figure.`);
    }
    if (f == null) {
      incompleteReasons.push(`Final ${def.label.toLowerCase()} is blank.`);
    } else if (f <= 0) {
      incompleteReasons.push(`Final ${def.label.toLowerCase()} is zero — please check the figure.`);
    }
    let diff: number | null = null;
    let changed = false;
    if (d != null && f != null) {
      const factor = def.decimals === 0 ? 1 : 100;
      diff = Math.round((f - d) * factor) / factor;
      changed = diff !== 0;
    }
    return { def, dummy: d, final: f, diff, changed };
  });

  const dNet = parseNum(dummy.netWeight);
  const dGross = parseNum(dummy.grossWeight);
  const fNet = parseNum(fin.netWeight);
  const fGross = parseNum(fin.grossWeight);
  if (dNet != null && dGross != null && dGross < dNet) {
    incompleteReasons.push(
      `Dummy gross weight (${fmtVal(dGross, 2)} kg) is less than dummy net weight (${fmtVal(dNet, 2)} kg) — that cannot be right.`,
    );
  }
  if (fNet != null && fGross != null && fGross < fNet) {
    incompleteReasons.push(
      `Final gross weight (${fmtVal(fGross, 2)} kg) is less than final net weight (${fmtVal(fNet, 2)} kg) — that cannot be right.`,
    );
  }

  for (const r of incompleteReasons) issues.push({ text: r, blocking: true });

  // ----- sanity checks (per-piece / per-carton ratios) ---------------------
  const dShip = parseNum(dummy.shipQty);
  const dCtn = parseNum(dummy.cartons);
  const dCbm = parseNum(dummy.cbm);
  const fShip = parseNum(fin.shipQty);
  const fCtn = parseNum(fin.cartons);
  const fCbm = parseNum(fin.cbm);

  const sanity: SanityRow[] = [
    sanityRow("netPerPiece", "Net weight per piece", "kg", ratio(dNet, dShip), ratio(fNet, fShip)),
    sanityRow("grossPerCarton", "Gross weight per carton", "kg", ratio(dGross, dCtn), ratio(fGross, fCtn)),
    sanityRow("cbmPerCarton", "CBM per carton", "m³", ratio(dCbm, dCtn), ratio(fCbm, fCtn)),
    sanityRow("pcsPerCarton", "Pieces per carton", "pcs", ratio(dShip, dCtn), ratio(fShip, fCtn)),
  ];
  const sanityWarnings: string[] = [];
  for (const s of sanity) {
    if (s.suspicious && s.changePct != null) {
      const text = `Possible typing mistake: ${s.label.toLowerCase()} changed by ${fmtPct(s.changePct)} (dummy ${s.dummy == null ? "—" : s.dummy.toFixed(3)} ${s.unit} → final ${s.final == null ? "—" : s.final.toFixed(3)} ${s.unit}). Please re-check the figures.`;
      sanityWarnings.push(text);
      issues.push({ text, blocking: false });
    }
  }

  // ----- changed figures ----------------------------------------------------
  let anyChange = false;
  for (const row of rows) {
    if (row.changed && row.diff != null) {
      anyChange = true;
      const unit = row.def.unit ? ` ${row.def.unit}` : "";
      issues.push({
        text: `${row.def.label} changed: ${fmtVal(row.dummy, row.def.decimals)}${unit} (dummy) → ${fmtVal(row.final, row.def.decimals)}${unit} (final), difference ${fmtDiff(row.diff, row.def.decimals)}${unit}.`,
        blocking: true,
      });
    }
  }

  // ----- excess over order (cumulative, incl. previous + air) -------------
  const cumulativeShip =
    fShip != null ? previousQty + airQty + fShip : null;
  let excessPcs: number | null = null;
  let excessPct: number | null = null;
  if (cumulativeShip != null && orderQtyNum != null && orderQtyNum > 0) {
    excessPcs = cumulativeShip - orderQtyNum;
    excessPct = Math.round((excessPcs / orderQtyNum) * 10000) / 100;
  }
  const overOrder = excessPcs != null && excessPcs > 0;
  const withinTolerance =
    overOrder && excessPct != null && excessPct <= tolerancePct;

  if (overOrder && excessPcs != null && excessPct != null) {
    issues.push({
      text:
        previousQty > 0 || airQty > 0
          ? `Cumulative ship qty ${fmtVal(cumulativeShip, 0)} pcs (previous ${fmtVal(previousQty, 0)} + this shipment ${fmtVal(fShip, 0)}${airQty > 0 ? ` + air ${fmtVal(airQty, 0)}` : ""}) is more than order qty ${fmtVal(orderQtyNum, 0)} pcs: cumulative excess +${fmtVal(excessPcs, 0)} pcs (${fmtPct(excessPct)}). Buyer approval required for the excess.`
          : `Final ship qty ${fmtVal(fShip, 0)} pcs is more than order qty ${fmtVal(orderQtyNum, 0)} pcs: excess +${fmtVal(excessPcs, 0)} pcs (${fmtPct(excessPct)}).`,
      blocking: !withinTolerance,
    });
  }

  // Buyer-approval wording for the excess, shown in the verdict box. This
  // never changes the verdict itself: changed booking figures still give
  // "Amend booking before handover" whatever the tolerance is.
  let excessNote: string | null = null;
  if (overOrder && excessPcs != null && excessPct != null) {
    if (withinTolerance) {
      const tol = String(Math.round(tolerancePct * 100) / 100);
      excessNote = `Excess +${fmtVal(excessPcs, 0)} pcs (${fmtPct(excessPct)}) is within the ${tol}% tolerance — buyer confirmation still required before handover.`;
    } else {
      excessNote = `Buyer approval required for the +${fmtVal(excessPcs, 0)} pcs excess before handover.`;
    }
  }
  if (
    dShip != null &&
    orderQtyNum != null &&
    dShip > orderQtyNum &&
    fShip !== dShip
  ) {
    issues.push({
      text: `Dummy ship qty ${fmtVal(dShip, 0)} pcs was also more than order qty ${fmtVal(orderQtyNum, 0)} pcs (+${fmtVal(dShip - orderQtyNum, 0)} pcs).`,
      blocking: false,
    });
  }

  // ----- short shipment -------------------------------------------------------
  // The remaining quantity is always called the "balance". A shortage
  // beyond the tolerance can never pass as OK; within tolerance the
  // balance line is still shown. When only part of the shipment was
  // checked (some style sheets NOT checked), no balance is computed
  // against the full order qty — the balance simply cannot be
  // confirmed until all styles are checked.
  let shortBalance = 0;
  let shortPct = 0;
  if (!partialCheck && cumulativeShip != null && orderQtyNum != null && orderQtyNum > 0 && cumulativeShip < orderQtyNum) {
    shortBalance = orderQtyNum - cumulativeShip;
    shortPct = Math.round((shortBalance / orderQtyNum) * 10000) / 100;
  }
  const shortBeyond = shortBalance > 0 && shortPct > tolerancePct;
  if (partialCheck && fShip != null && orderQtyNum != null && orderQtyNum > 0 && fShip < orderQtyNum) {
    issues.push({
      text: "Balance cannot be confirmed until all styles are checked.",
      blocking: false,
    });
  }
  if (shortBalance > 0) {
    issues.push({
      text: shortBeyond
        ? `Short shipment — buyer confirmation required for the balance of ${fmtVal(shortBalance, 0)} pcs before handover.`
        : `Short shipment within tolerance — balance of ${fmtVal(shortBalance, 0)} pcs not shipped (order ${fmtVal(orderQtyNum, 0)} pcs, final ${fmtVal(fShip, 0)} pcs).`,
      blocking: false,
    });
  }

  // ----- verdict -------------------------------------------------------------
  let verdict: Verdict;
  if (incompleteReasons.length > 0) {
    verdict = "incomplete";
  } else if (anyChange) {
    verdict = "amend";
  } else if (overOrder && withinTolerance) {
    verdict = "tolerance";
  } else if (overOrder) {
    verdict = "hold";
  } else {
    verdict = "ok";
  }

  const reasons = issues.filter((i) => i.blocking).map((i) => i.text);
  return {
    rows,
    issues,
    reasons,
    verdict,
    incompleteReasons,
    sanity,
    sanityWarnings,
    orderQtyNum,
    excessPcs,
    excessPct,
    excessNote,
    anyChange,
    shortBalance,
    shortPct,
    shortBeyond,
  };
}

// ---------------------------------------------------------------------------
// Small components
// ---------------------------------------------------------------------------

function BiLabel({
  htmlFor,
  en,
  bn,
}: {
  htmlFor: string;
  en: string;
  bn: string;
}) {
  return (
    <label htmlFor={htmlFor} className="block text-[13px] font-semibold text-[var(--text)]">
      {en}
      <span className="block text-xs font-normal text-[var(--muted)]">{bn}</span>
    </label>
  );
}

function FigureCard({
  title,
  bn,
  subtitle,
  step,
  values,
  onChange,
  target,
  onUpload,
  uploadMsg,
  highlights,
}: {
  title: string;
  bn: string;
  subtitle: string;
  step?: number;
  values: FigureSet;
  onChange: (key: FigureKey, value: string) => void;
  target: "dummy" | "final";
  onUpload: (target: "dummy" | "final", file: File) => void;
  uploadMsg: string | null;
  highlights?: Partial<Record<FigureKey, { old: string; next: string }>>;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const saveFields = FIELDS.saveCheck as unknown as Record<
    string,
    React.InputHTMLAttributes<HTMLInputElement>
  >;
  return (
    <section
      className={
        target === "final"
          ? "rounded-[var(--radius)] border-2 border-[var(--accent)] bg-[var(--surface)] p-5 shadow-[var(--shadow)]"
          : "rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)]"
      }
    >
      <h2 className="font-display text-lg font-bold text-[var(--text)]">
        {step != null ? (
          <span
            aria-hidden="true"
            className="mr-2.5 inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[9px] align-middle text-sm font-bold text-[var(--accent)]"
            style={{ backgroundColor: "var(--accent-tint)" }}
          >
            {step}
          </span>
        ) : null}
        {title}
      </h2>
      <p className="text-sm text-[var(--dim)]">{bn}</p>
      <p className="mt-0.5 text-sm text-[var(--dim)]">{subtitle}</p>
      <div className="mt-3 grid grid-cols-2 gap-3">
        {FIELD_DEFS.map((def) => {
          const id = `${target}-${def.key}`;
          const serverProps =
            saveFields[target === "dummy" ? def.dummyField : def.finalField] ?? {};
          const value = values[def.key];
          const hl = highlights?.[def.key];
          return (
            <div key={def.key} className={def.key === "shipQty" ? "col-span-2" : ""}>
              <BiLabel
                htmlFor={id}
                en={`${def.label}${def.unit ? ` (${def.unit})` : ""}`}
                bn={def.bn}
              />
              <input
                {...serverProps}
                id={id}
                type="number"
                inputMode="decimal"
                step={def.decimals === 0 ? "1" : "any"}
                min={0}
                placeholder="—"
                value={value}
                onChange={(e) => onChange(def.key, e.target.value)}
                onBlur={(e) => {
                  // Inputs always display rounded values (60.57,
                  // never 60.569999…).
                  const n = parseNum(e.target.value);
                  if (n != null) onChange(def.key, numToStrDec(n, def.decimals));
                }}
                className={`num mt-1.5 min-h-[48px] w-full rounded-[10px] border-[1.5px] px-3.5 py-2.5 text-base font-semibold text-[var(--text)] ${
                  value.trim() === ""
                    ? "border-[var(--danger)] bg-[var(--input-bg)]"
                    : hl
                      ? "border-[var(--accent)]"
                      : "border-[var(--input-border)] bg-[var(--input-bg)]"
                }`}
                style={
                  hl
                    ? { backgroundColor: "var(--accent-tint)" }
                    : undefined
                }
              />
              {hl ? (
                <p className="mt-1 text-xs font-bold text-[var(--accent)]">
                  From file: {hl.old === "" ? "blank" : fmtVal(parseNum(hl.old), def.decimals)} → {fmtVal(parseNum(hl.next), def.decimals)}
                </p>
              ) : value.trim() === "" ? (
                <p className="mt-1 text-xs font-semibold text-[var(--danger)]">
                  Missing figure
                </p>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="no-print mt-4">
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.txt,.xlsx,.xls"
          className="hidden"
          aria-label={`Upload file for ${title}`}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUpload(target, f);
            e.target.value = "";
          }}
        />
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="min-h-12 w-full rounded-xl border-2 border-dashed border-[var(--accent)] bg-[var(--surface-alt)] px-4 py-3 text-base font-semibold text-[var(--accent)]"
        >
          Upload CSV / Excel for these figures
        </button>
        {uploadMsg ? (
          <p className="mt-2 text-sm text-[var(--dim)]">{uploadMsg}</p>
        ) : null}
      </div>
    </section>
  );
}

interface PendingImport {
  target: "dummy" | "final";
  source: string;
  parsed: ParsedFigures;
}

function ImportConfirmDialog({
  pending,
  onConfirm,
  onCancel,
}: {
  pending: PendingImport;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { parsed } = pending;
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Confirm figures read from file"
    >
      <div className="max-h-full w-full overflow-y-auto bg-[var(--surface)] p-5 sm:max-h-[85vh] sm:max-w-md sm:rounded-[var(--radius)]">
        <h2 className="font-display text-lg font-bold text-[var(--text)]">
          Check the figures before using them
        </h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Read from {pending.source} for the{" "}
          {pending.target === "dummy" ? "Dummy / Booking" : "Final"} figures.
          Nothing was guessed — a figure is only filled when it was found.
          Please confirm each number is correct.
        </p>
        <table className="mt-3 w-full border-collapse text-left">
          <tbody>
            {parsed.poNumber ? (
              <tr className="border-b border-[var(--border)]">
                <th scope="row" className="py-2 pr-2 text-sm font-semibold text-[var(--text)]">PO number</th>
                <td className="num py-2 text-right text-base text-[var(--text)]">{parsed.poNumber}</td>
              </tr>
            ) : null}
            {parsed.factory ? (
              <tr className="border-b border-[var(--border)]">
                <th scope="row" className="py-2 pr-2 text-sm font-semibold text-[var(--text)]">Factory</th>
                <td className="py-2 text-right text-base text-[var(--text)]">{parsed.factory}</td>
              </tr>
            ) : null}
            {parsed.orderQty ? (
              <tr className="border-b border-[var(--border)]">
                <th scope="row" className="py-2 pr-2 text-sm font-semibold text-[var(--text)]">Order qty (pcs)</th>
                <td className="num py-2 text-right text-base text-[var(--text)]">
                  {fmtVal(parseNum(parsed.orderQty), 0)}
                </td>
              </tr>
            ) : null}
            {FIELD_DEFS.map((def) => {
              const v = parsed.figures[def.key];
              return (
                <tr key={def.key} className="border-b border-[var(--hairline)] last:border-b-0 hover:bg-[var(--surface-alt)]">
                  <th scope="row" className="py-2 pr-2 text-sm font-semibold text-[var(--text)]">
                    {def.label}
                    {def.unit ? <span className="font-normal text-[var(--dim)]"> ({def.unit})</span> : null}
                  </th>
                  <td className="num py-2 text-right text-base text-[var(--text)]">
                    {v != null ? (
                      fmtVal(parseNum(v), def.decimals)
                    ) : (
                      <span className="font-semibold text-[var(--danger)]">Not found</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="mt-4 flex flex-col gap-2">
          <button
            type="button"
            onClick={onConfirm}
            className="btn-primary min-h-[52px] rounded-[10px] px-5 py-3 text-lg font-bold"
          >
            Use these figures
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
          >
            Cancel — keep my typed figures
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detail check confirm dialog (Version 3)
// ---------------------------------------------------------------------------

const DETAIL_GROUPS: { title: string; labels: string[] }[] = [
  { title: "Totals", labels: ["Detail row totals"] },
  { title: "Carton ranges", labels: ["Carton number ranges"] },
  { title: "Sizes", labels: ["Size totals"] },
  { title: "CBM", labels: ["CBM from carton measurements"] },
];

function DetailConfirmDialog({
  result,
  source,
  typedOrderQty,
  onConfirm,
  onCancel,
}: {
  result: DetailResult;
  source: string;
  typedOrderQty: string;
  onConfirm: (orderChoice: "typed" | "file") => void;
  onCancel: () => void;
}) {
  // The typed Order qty is never overwritten by a file: when the two
  // differ the user picks which one to keep (default: the typed one;
  // the file's value when nothing was typed).
  const [orderChoice, setOrderChoice] = useState<"typed" | "file">(() =>
    typedOrderQty.trim() === "" ? "file" : "typed",
  );
  const fileOrderNum = result.orderQty ? parseNum(result.orderQty) : null;
  const typedOrderNum = parseNum(typedOrderQty);
  const orderDiffers =
    fileOrderNum != null && fileOrderNum !== typedOrderNum;
  const grouped = DETAIL_GROUPS.map((g) => ({
    title: g.title,
    lines: result.lines.filter((l) => g.labels.includes(l.label)),
  })).filter((g) => g.lines.length > 0);
  const groupedLabels = new Set(DETAIL_GROUPS.flatMap((g) => g.labels));
  const otherLines = result.lines.filter((l) => !groupedLabels.has(l.label));
  if (otherLines.length > 0) {
    grouped.push({ title: "Other checks", lines: otherLines });
  }
  const docProblemCount =
    result.docErrors.length + (result.docCheckNote ? 1 : 0);
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Detail check results"
    >
      <div className="flex h-full w-full flex-col bg-[var(--surface)] shadow-[var(--shadow)] sm:h-auto sm:max-h-[88vh] sm:max-w-lg sm:rounded-[var(--radius)]">
        <div className="flex-1 overflow-y-auto p-5">
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            Detail check — {source}
          </h2>
          <p className="num mt-1 text-xs text-[var(--dim)]">
            {result.debug
              ? result.debug.text
              : "Parser: no detail table recognised in this file"}
          </p>
          {!result.recognised ? (
            <>
              <p className="mt-2 text-base text-[var(--text)]">
                This file layout was not recognised — no figures were guessed.
              </p>
              <p className="mt-1 text-sm text-[var(--dim)]">
                Please type the final figures by hand, or use a file with a
                colour / carton-number detail table.
              </p>
            </>
          ) : (
            <>
              <p className="mt-1 text-sm text-[var(--dim)]">
                The detail rows inside the file were checked before anything
                is used. Please read each group, then choose.
              </p>
              <p className="mt-3 text-base text-[var(--text)]">
                Sheet read:{" "}
                <span className="font-bold">{result.sheetName}</span>
                {result.poNumber ? (
                  <>
                    {" "}· PO {result.poNumber}
                  </>
                ) : null}
              </p>
              {result.multiSheetNote ? (
                <p
                  className="mt-2 rounded-xl border px-3 py-2 text-base font-bold text-[var(--text)]"
                  style={{
                    borderColor: "var(--warn-border)",
                    backgroundColor: "var(--warn-bg)",
                  }}
                  role="alert"
                >
                  ⚠ {result.multiSheetNote}
                </p>
              ) : null}
              {grouped.map((g) => {
                const pass = g.lines.filter((l) => l.ok).length;
                const prob = g.lines.length - pass;
                return (
                  <div key={g.title} className="mt-4">
                    <p className="flex items-baseline justify-between gap-2 text-base font-extrabold text-[var(--text)]">
                      {g.title}
                      <span
                        className="text-xs font-bold"
                        style={{
                          color: prob > 0 ? "var(--warn-ink)" : "var(--ok)",
                        }}
                      >
                        {pass} pass{prob > 0 ? ` · ${prob} problem${prob > 1 ? "s" : ""}` : ""}
                      </span>
                    </p>
                    <ul className="mt-1.5 space-y-2">
                      {g.lines.map((l) => (
                        <li
                          key={l.label}
                          className="rounded-xl border px-3 py-2"
                          style={{
                            borderColor: l.ok
                              ? "var(--ok-border)"
                              : "var(--warn-border)",
                            backgroundColor: l.ok
                              ? "var(--ok-bg)"
                              : "var(--warn-bg)",
                          }}
                        >
                          <span className="text-base font-bold text-[var(--text)]">
                            {l.ok ? "✓ Pass" : "⚠ Problem"} — {l.label}
                          </span>
                          <span className="block text-sm text-[var(--text)]">
                            {l.text}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
              <div className="mt-4">
                <p className="flex items-baseline justify-between gap-2 text-base font-extrabold text-[var(--text)]">
                  Document errors
                  <span
                    className="text-xs font-bold"
                    style={{
                      color:
                        docProblemCount > 0
                          ? "var(--danger)"
                          : "var(--ok)",
                    }}
                  >
                    {docProblemCount === 0
                      ? "0 problems"
                      : `${docProblemCount} problem${docProblemCount > 1 ? "s" : ""}`}
                  </span>
                </p>
                {result.docErrors.length > 0 ? (
                  <div
                    className="mt-1.5 rounded-xl border px-3 py-2"
                    style={{
                      borderColor: "var(--danger-border)",
                      backgroundColor: "var(--danger-bg)",
                    }}
                  >
                    <ul className="list-disc space-y-1 pl-5 text-sm text-[var(--text)]">
                      {result.docErrors.map((e) => (
                        <li key={e}>{e}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {result.docCheckNote ? (
                  <p
                    className="mt-2 rounded-xl border px-3 py-2 text-base font-semibold text-[var(--text)]"
                    style={{
                      borderColor: "var(--warn-border)",
                      backgroundColor: "var(--warn-bg)",
                    }}
                  >
                    ⚠ Document check incomplete: {result.docCheckNote} The
                    file was not confirmed clean.
                  </p>
                ) : null}
                {result.docErrors.length === 0 && !result.docCheckNote ? (
                  <p
                    className="mt-1.5 text-base font-semibold"
                    style={{ color: "var(--ok)" }}
                  >
                    ✓ No document errors found (no #REF!, no blank header
                    fields, invoice numbers match).
                  </p>
                ) : null}
              </div>
              <div className="mt-4">
                <p className="text-base font-extrabold text-[var(--text)]">
                  Figures that will fill the Final figures
                </p>
                <table className="mt-1.5 w-full border-collapse text-left">
                  <tbody>
                    {FIELD_DEFS.map((def) => {
                      const v = result.figures[def.key];
                      return (
                        <tr
                          key={def.key}
                          className="border-b border-[var(--hairline)] last:border-b-0"
                        >
                          <th
                            scope="row"
                            className="py-1.5 pr-2 text-sm font-semibold text-[var(--text)]"
                          >
                            {def.label}
                            {def.unit ? (
                              <span className="font-normal text-[var(--dim)]">
                                {" "}
                                ({def.unit})
                              </span>
                            ) : null}
                          </th>
                          <td className="num py-1.5 text-right text-base text-[var(--text)]">
                            {v != null ? (
                              fmtVal(parseNum(v), def.decimals)
                            ) : (
                              <span className="font-semibold text-[var(--danger)]">
                                Not found — typed value kept
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {fileOrderNum != null ? (
                <div
                  className="mt-4 rounded-xl border px-3 py-2"
                  style={{
                    borderColor: orderDiffers
                      ? "var(--warn-border)"
                      : "var(--border)",
                    backgroundColor: orderDiffers
                      ? "var(--warn-bg)"
                      : "var(--surface-alt)",
                  }}
                >
                  {orderDiffers ? (
                    <>
                      <p className="text-base font-bold text-[var(--text)]">
                        Order qty: file says {fmtVal(fileOrderNum, 0)} — you
                        typed{" "}
                        {typedOrderNum != null
                          ? fmtVal(typedOrderNum, 0)
                          : "nothing"}
                        .
                      </p>
                      <p className="mt-0.5 text-sm text-[var(--dim)]">
                        The file only fills the Final figures. Which order
                        qty should be kept?
                      </p>
                      <div
                        role="radiogroup"
                        aria-label="Which order qty to keep"
                        className="mt-2 flex flex-col gap-2"
                      >
                        <button
                          type="button"
                          role="radio"
                          aria-checked={orderChoice === "typed"}
                          onClick={() => setOrderChoice("typed")}
                          className="min-h-[48px] rounded-[10px] border px-3 py-2 text-left text-base font-semibold"
                          style={{
                            borderColor:
                              orderChoice === "typed"
                                ? "var(--accent)"
                                : "var(--border)",
                            backgroundColor:
                              orderChoice === "typed"
                                ? "var(--accent-tint)"
                                : "var(--surface)",
                            color: "var(--text)",
                          }}
                        >
                          {orderChoice === "typed" ? "✓ " : ""}Keep my typed
                          order qty:{" "}
                          {typedOrderNum != null
                            ? fmtVal(typedOrderNum, 0)
                            : "blank"}
                        </button>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={orderChoice === "file"}
                          onClick={() => setOrderChoice("file")}
                          className="min-h-[48px] rounded-[10px] border px-3 py-2 text-left text-base font-semibold"
                          style={{
                            borderColor:
                              orderChoice === "file"
                                ? "var(--accent)"
                                : "var(--border)",
                            backgroundColor:
                              orderChoice === "file"
                                ? "var(--accent-tint)"
                                : "var(--surface)",
                            color: "var(--text)",
                          }}
                        >
                          {orderChoice === "file" ? "✓ " : ""}Use the file
                          order qty: {fmtVal(fileOrderNum, 0)}
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className="text-base text-[var(--text)]">
                      Order qty: the file says {fmtVal(fileOrderNum, 0)} —
                      same as your typed order qty. Your typed order qty is
                      kept.
                    </p>
                  )}
                </div>
              ) : null}
            </>
          )}
        </div>
        <div className="border-t border-[var(--border)] bg-[var(--surface)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          {result.recognised ? (
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => onConfirm(orderChoice)}
                className="btn-primary min-h-[52px] rounded-[10px] px-5 py-3 text-lg font-bold"
              >
                Use these figures
              </button>
              <button
                type="button"
                onClick={onCancel}
                className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
              >
                Cancel — keep my typed figures
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={onCancel}
              className="btn-primary min-h-[52px] w-full rounded-[10px] px-5 py-3 text-lg font-bold"
            >
              OK — keep my typed figures
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Version 4: multi-style confirm dialog — one section per detected
// style sheet, each with its own parser debug line, grouped detail
// lines, figures and previous-ship-qty input. On phones the sections
// stack as cards. Nothing is filled until the user confirms.
// ---------------------------------------------------------------------------

function MultiConfirmDialog({
  multi,
  target,
  typedOrderQty,
  onConfirm,
  onCancel,
}: {
  multi: MultiStyleResult;
  target: "dummy" | "final";
  typedOrderQty: string;
  onConfirm: (
    prevMap: Record<string, string>,
    orderChoice: "typed" | "file",
  ) => void;
  onCancel: () => void;
}) {
  const [prevMap, setPrevMap] = useState<Record<string, string>>(() => {
    const init: Record<string, string> = {};
    for (const s of multi.styles) {
      init[s.sheetName] = s.previousQty != null ? String(s.previousQty) : "0";
    }
    return init;
  });
  const [orderChoice, setOrderChoice] = useState<"typed" | "file">(() =>
    typedOrderQty.trim() === "" ? "file" : "typed",
  );
  const typedOrderNum = parseNum(typedOrderQty);
  const fileOrderNum = multi.totals.orderQty;
  const orderDiffers =
    fileOrderNum != null && fileOrderNum !== typedOrderNum;
  const t = multi.totals;
  const totalRows: { label: string; unit: string; value: number | null; decimals: 0 | 2 }[] = [
    { label: "Ship qty (sea)", unit: "pcs", value: t.seaQty, decimals: 0 },
    ...(t.airQty > 0
      ? [{ label: "Air qty", unit: "pcs", value: t.airQty, decimals: 0 as const }]
      : []),
    { label: "Cartons", unit: "", value: t.cartons, decimals: 0 },
    { label: "CBM", unit: "m³", value: t.cbm, decimals: 2 },
    { label: "Net weight", unit: "kg", value: t.netWeight, decimals: 2 },
    { label: "Gross weight", unit: "kg", value: t.grossWeight, decimals: 2 },
  ];
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Multi-style packing list check results"
    >
      <div className="flex h-full w-full flex-col bg-[var(--surface)] shadow-[var(--shadow)] sm:h-auto sm:max-h-[88vh] sm:max-w-2xl sm:rounded-[var(--radius)]">
        <div className="flex-1 overflow-y-auto p-5">
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            {target === "final" ? "Final" : "Dummy / Booking"} packing list —{" "}
            {multi.styles.length} style{multi.styles.length === 1 ? "" : "s"} detected
          </h2>
          <p className="num mt-1 text-xs text-[var(--dim)]">{multi.debugText}</p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Every style sheet in the workbook was checked. Please read each
            style, then choose. Nothing is guessed.
          </p>
          {multi.unreadableSheets.length > 0 ? (
            <p
              className="mt-2 rounded-xl border px-3 py-2 text-base font-bold text-[var(--text)]"
              style={{ borderColor: "var(--danger-border)", backgroundColor: "var(--danger-bg)" }}
              role="alert"
            >
              ⚠ Unreadable packing-list sheets (NOT checked):{" "}
              {multi.unreadableSheets.join(", ")}
            </p>
          ) : null}
          <div className="mt-3 flex flex-col gap-4">
            {multi.styles.map((s) => {
              const grouped = DETAIL_GROUPS.map((g) => ({
                title: g.title,
                lines: s.result.lines.filter((l) => g.labels.includes(l.label)),
              })).filter((g) => g.lines.length > 0);
              const groupedLabels = new Set(DETAIL_GROUPS.flatMap((g) => g.labels));
              const other = s.result.lines.filter((l) => !groupedLabels.has(l.label));
              if (other.length > 0) grouped.push({ title: "Other checks", lines: other });
              const figRows: { label: string; value: string }[] = [
                { label: "Order qty (from sheet)", value: s.orderQty != null ? `${fmtVal(s.orderQty, 0)} pcs` : "Not stated on sheet" },
                { label: "Ship qty (sea)", value: s.seaQty != null ? `${fmtVal(s.seaQty, 0)} pcs` : "Not found" },
                ...(s.airQty > 0
                  ? [{ label: "Air qty", value: `${fmtVal(s.airQty, 0)} pcs` }]
                  : []),
                { label: "Cartons", value: s.cartons != null ? fmtVal(s.cartons, 0) : "Not found" },
                { label: "CBM", value: s.cbm != null ? `${fmtVal(s.cbm, 2)} m³` : "Not found" },
                { label: "Net weight", value: s.netWeight != null ? `${fmtVal(s.netWeight, 2)} kg` : "Not found" },
                { label: "Gross weight", value: s.grossWeight != null ? `${fmtVal(s.grossWeight, 2)} kg` : "Not found" },
              ];
              return (
                <section
                  key={s.sheetName}
                  className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
                  aria-label={`Style ${s.styleName}`}
                >
                  <h3 className="font-display text-base font-extrabold text-[var(--text)]">
                    {s.styleName}{" "}
                    <span className="text-sm font-semibold text-[var(--dim)]">
                      (sheet: {s.sheetName})
                    </span>
                  </h3>
                  <p className="num mt-0.5 text-xs text-[var(--dim)]">
                    {s.result.debug ? s.result.debug.text : "Parser: no debug"}
                  </p>
                  {grouped.map((g) => (
                    <div key={g.title} className="mt-3">
                      <p className="text-sm font-extrabold text-[var(--text)]">{g.title}</p>
                      <ul className="mt-1 space-y-1.5">
                        {g.lines.map((l) => (
                          <li
                            key={l.label}
                            className="rounded-xl border px-3 py-2"
                            style={{
                              borderColor: l.ok ? "var(--ok-border)" : "var(--warn-border)",
                              backgroundColor: l.ok ? "var(--ok-bg)" : "var(--warn-bg)",
                            }}
                          >
                            <span className="text-sm font-bold text-[var(--text)]">
                              {l.ok ? "✓ Pass" : "⚠ Problem"} — {l.label}
                            </span>
                            <span className="block text-sm text-[var(--text)]">{l.text}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                  <table className="mt-3 w-full border-collapse text-left">
                    <tbody>
                      {figRows.map((r) => (
                        <tr key={r.label} className="border-b border-[var(--hairline)] last:border-b-0">
                          <th scope="row" className="py-1.5 pr-2 text-sm font-semibold text-[var(--text)]">
                            {r.label}
                          </th>
                          <td className="num py-1.5 text-right text-base text-[var(--text)]">{r.value}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="mt-2">
                    <BiLabel
                      htmlFor={`prev-${s.sheetName}`}
                      en={`Previous ship qty — ${s.styleName} (pcs)`}
                      bn="আগের শিপমেন্ট (পিস)"
                    />
                    <input
                      id={`prev-${s.sheetName}`}
                      type="number"
                      inputMode="decimal"
                      step="1"
                      min={0}
                      value={prevMap[s.sheetName] ?? "0"}
                      onChange={(e) =>
                        setPrevMap((m) => ({ ...m, [s.sheetName]: e.target.value }))
                      }
                      className="w-full rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-3.5 py-3 text-base text-[var(--text)]"
                      aria-label={`Previous ship qty for ${s.styleName}`}
                    />
                  </div>
                </section>
              );
            })}
          </div>
          <div className="mt-4">
            <p className="flex items-baseline justify-between gap-2 text-base font-extrabold text-[var(--text)]">
              Document errors (all sheets)
              <span
                className="text-xs font-bold"
                style={{ color: multi.docErrors.length > 0 || multi.docCheckNote ? "var(--danger)" : "var(--ok)" }}
              >
                {multi.docErrors.length === 0 && !multi.docCheckNote
                  ? "0 problems"
                  : `${multi.docErrors.length + (multi.docCheckNote ? 1 : 0)} problem(s)`}
              </span>
            </p>
            {multi.docErrors.length > 0 ? (
              <div
                className="mt-1.5 rounded-xl border px-3 py-2"
                style={{ borderColor: "var(--danger-border)", backgroundColor: "var(--danger-bg)" }}
              >
                <ul className="list-disc space-y-1 pl-5 text-sm text-[var(--text)]">
                  {multi.docErrors.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {multi.docCheckNote ? (
              <p
                className="mt-2 rounded-xl border px-3 py-2 text-base font-semibold text-[var(--text)]"
                style={{ borderColor: "var(--warn-border)", backgroundColor: "var(--warn-bg)" }}
              >
                ⚠ Document check incomplete: {multi.docCheckNote} The file was
                not confirmed clean.
              </p>
            ) : null}
            {multi.docErrors.length === 0 && !multi.docCheckNote ? (
              <p className="mt-1.5 text-base font-semibold" style={{ color: "var(--ok)" }}>
                ✓ No document errors found.
              </p>
            ) : null}
            {multi.vgmGross != null ? (
              <p className="mt-1.5 text-sm text-[var(--text)]">
                VGM gross weight: {fmtVal(multi.vgmGross, 2)} kg (compared with
                the packing list gross weight above).
              </p>
            ) : null}
          </div>
          <div className="mt-4">
            <p className="text-base font-extrabold text-[var(--text)]">
              Shipment totals that will fill the {target === "final" ? "Final" : "Dummy / Booking"} figures
            </p>
            <table className="mt-1.5 w-full border-collapse text-left">
              <tbody>
                {totalRows.map((r) => (
                  <tr key={r.label} className="border-b border-[var(--hairline)] last:border-b-0">
                    <th scope="row" className="py-1.5 pr-2 text-sm font-semibold text-[var(--text)]">
                      {r.label}
                      {r.unit ? <span className="font-normal text-[var(--dim)]"> ({r.unit})</span> : null}
                    </th>
                    <td className="num py-1.5 text-right text-base text-[var(--text)]">
                      {r.value != null ? (
                        fmtVal(r.value, r.decimals)
                      ) : (
                        <span className="font-semibold text-[var(--danger)]">
                          Not found — typed value kept
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {orderDiffers ? (
            <div
              className="mt-4 rounded-xl border px-3 py-2"
              style={{ borderColor: "var(--warn-border)", backgroundColor: "var(--warn-bg)" }}
            >
              <p className="text-base font-bold text-[var(--text)]">
                Order qty: the styles&apos; sheets total {fmtVal(fileOrderNum, 0)} — you
                typed {typedOrderNum != null ? fmtVal(typedOrderNum, 0) : "nothing"}.
                Which order qty should be kept?
              </p>
              <div role="radiogroup" aria-label="Which order qty to keep" className="mt-2 flex flex-col gap-2">
                <button
                  type="button"
                  role="radio"
                  aria-checked={orderChoice === "typed"}
                  onClick={() => setOrderChoice("typed")}
                  className="min-h-[48px] rounded-[10px] border px-3 py-2 text-left text-base font-semibold"
                  style={{
                    borderColor: orderChoice === "typed" ? "var(--accent)" : "var(--border)",
                    backgroundColor: orderChoice === "typed" ? "var(--accent-tint)" : "var(--surface)",
                    color: "var(--text)",
                  }}
                >
                  {orderChoice === "typed" ? "✓ " : ""}Keep my typed order qty:{" "}
                  {typedOrderNum != null ? fmtVal(typedOrderNum, 0) : "blank"}
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={orderChoice === "file"}
                  onClick={() => setOrderChoice("file")}
                  className="min-h-[48px] rounded-[10px] border px-3 py-2 text-left text-base font-semibold"
                  style={{
                    borderColor: orderChoice === "file" ? "var(--accent)" : "var(--border)",
                    backgroundColor: orderChoice === "file" ? "var(--accent-tint)" : "var(--surface)",
                    color: "var(--text)",
                  }}
                >
                  {orderChoice === "file" ? "✓ " : ""}Use the file order qty total:{" "}
                  {fmtVal(fileOrderNum, 0)}
                </button>
              </div>
            </div>
          ) : null}
        </div>
        <div className="border-t border-[var(--border)] bg-[var(--surface)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <div className="flex flex-col gap-2">
            <button
              type="button"
              onClick={() => onConfirm(prevMap, orderChoice)}
              className="btn-primary min-h-[52px] rounded-[10px] px-5 py-3 text-lg font-bold"
            >
              Use these figures
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
            >
              Cancel — keep my typed figures
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Draft autosave (this device)
// ---------------------------------------------------------------------------

interface DraftState {
  poNumber: string;
  factory: string;
  buyer: string;
  style: string;
  invoiceNo: string;
  container: string;
  containerType: string;
  containerCount: string;
  shipmentMode: string;
  cutOffDate: string;
  orderQty: string;
  tolerancePct: string;
  dummy: FigureSet;
  fin: FigureSet;
  // Version 4 fields (optional so older saved drafts still load).
  previousQty?: string;
  airQty?: string;
  containerGroup?: string;
  inspectionDate?: string;
  inspectionResult?: InspectionResult;
}

function loadDraft(): DraftState | null {
  try {
    const raw = window.localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<DraftState>;
    if (!p || typeof p !== "object") return null;
    const str = (v: unknown): string => (typeof v === "string" ? v : "");
    const set = (v: unknown): FigureSet => {
      const o = (v ?? {}) as Partial<FigureSet>;
      return {
        shipQty: str(o.shipQty),
        cartons: str(o.cartons),
        cbm: str(o.cbm),
        netWeight: str(o.netWeight),
        grossWeight: str(o.grossWeight),
      };
    };
    return {
      poNumber: str(p.poNumber),
      factory: str(p.factory),
      buyer: str(p.buyer) || "Payperwear",
      style: str(p.style),
      invoiceNo: str(p.invoiceNo),
      container: str(p.container),
      containerType: str(p.containerType),
      containerCount: str(p.containerCount),
      shipmentMode: str(p.shipmentMode) || "Sea",
      cutOffDate: str(p.cutOffDate),
      orderQty: str(p.orderQty),
      tolerancePct: str(p.tolerancePct) || "0",
      dummy: set(p.dummy),
      fin: set(p.fin),
      previousQty: str(p.previousQty) || "0",
      airQty: str(p.airQty),
      containerGroup: str(p.containerGroup),
      inspectionDate: str(p.inspectionDate),
      inspectionResult: (["not_yet", "pass", "fail", "re_inspection"].includes(
        str(p.inspectionResult),
      )
        ? str(p.inspectionResult)
        : "not_yet") as InspectionResult,
    };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Main app
// ---------------------------------------------------------------------------

export function App() {
  const queryClient = useQueryClient();

  const [draft] = useState<DraftState | null>(() =>
    typeof window === "undefined" ? null : loadDraft(),
  );
  const [poNumber, setPoNumber] = useState(draft?.poNumber ?? SAMPLE.poNumber);
  const [factory, setFactory] = useState(draft?.factory ?? SAMPLE.factory);
  const [buyer, setBuyer] = useState(draft?.buyer ?? "Payperwear");
  const [style, setStyle] = useState(draft?.style ?? "");
  const [invoiceNo, setInvoiceNo] = useState(draft?.invoiceNo ?? SAMPLE.invoiceNo);
  const [container, setContainer] = useState(draft?.container ?? "");
  const [containerType, setContainerType] = useState(draft?.containerType ?? "");
  const [containerCount, setContainerCount] = useState(draft?.containerCount ?? "");
  const [shipmentMode, setShipmentMode] = useState(draft?.shipmentMode ?? "Sea");
  const [cutOffDate, setCutOffDate] = useState(draft?.cutOffDate ?? "");
  const [orderQty, setOrderQty] = useState(draft?.orderQty ?? SAMPLE.orderQty);
  const [tolerancePct, setTolerancePct] = useState(draft?.tolerancePct ?? "0");
  const [dummy, setDummy] = useState<FigureSet>(draft?.dummy ?? SAMPLE.dummy);
  const [fin, setFin] = useState<FigureSet>(draft?.fin ?? SAMPLE.final);
  const [uploadMsgs, setUploadMsgs] = useState<{
    dummy: string | null;
    final: string | null;
  }>({ dummy: null, final: null });
  const [pendingImport, setPendingImport] = useState<PendingImport | null>(null);
  const [pasteTarget, setPasteTarget] = useState<"dummy" | "final">("final");
  const [pasteText, setPasteText] = useState("");
  const [pasteMsg, setPasteMsg] = useState<string | null>(null);
  const [emailA, setEmailA] = useState("");
  const [emailAEdited, setEmailAEdited] = useState(false);
  const [emailB, setEmailB] = useState("");
  const [emailBEdited, setEmailBEdited] = useState(false);
  const [signature, setSignature] = useState("");
  const [signatureMsg, setSignatureMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [loadedId, setLoadedId] = useState<number | null>(null);
  const [dupChoices, setDupChoices] = useState<
    ApiResponse<typeof api, "findByPo">["matches"] | null
  >(null);
  const [historySearch, setHistorySearch] = useState("");
  const [historyVerdict, setHistoryVerdict] = useState<string>("all");
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  // Version 3 state
  const [theme, setTheme] = useState<ThemeChoice>(() =>
    typeof window === "undefined" ? "system" : loadThemeChoice(),
  );
  // Layout state: History is its own view; on phones the check is a
  // step wizard (1 Order, 2 Dummy, 3 Final, 4 Detail, 5 Result, 6 Drafts).
  const [view, setView] = useState<"check" | "history" | "settings">("check");
  const [wizardStep, setWizardStep] = useState(1);
  const [maxStep, setMaxStep] = useState(1);
  const [pendingDetail, setPendingDetail] = useState<{
    result: DetailResult;
    source: string;
  } | null>(null);
  // Changed-field highlighting: every field an upload fills or changes
  // keeps a visible old → new note until the user edits it by hand.
  const [finHighlights, setFinHighlights] = useState<
    Partial<Record<FigureKey, { old: string; next: string }>>
  >({});
  const [dummyHighlights, setDummyHighlights] = useState<
    Partial<Record<FigureKey, { old: string; next: string }>>
  >({});
  const [orderHighlight, setOrderHighlight] = useState<{
    old: string;
    next: string;
  } | null>(null);
  const [changeNotes, setChangeNotes] = useState<string[]>([]);
  const [layoutNotice, setLayoutNotice] = useState<{
    factory: string;
    sheet: string;
  } | null>(null);
  const [pendingLayout, setPendingLayout] = useState<FactoryLayout | null>(null);
  const [detailResult, setDetailResult] = useState<DetailResult | null>(null);
  const [savedDetailSummary, setSavedDetailSummary] = useState("");
  const [chaseItem, setChaseItem] = useState<HistoryItem | null>(null);
  const [capacityDraft, setCapacityDraft] = useState<
    Record<ContainerTypeKey, ContainerCapacity> | null
  >(null);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);
  // ----- Version 4 state ------------------------------------------------------
  const [previousQty, setPreviousQty] = useState(draft?.previousQty ?? "0");
  const [airQty, setAirQty] = useState(draft?.airQty ?? "");
  const [containerGroup, setContainerGroup] = useState(draft?.containerGroup ?? "");
  const [inspectionDate, setInspectionDate] = useState(draft?.inspectionDate ?? "");
  const [inspectionResult, setInspectionResult] = useState<InspectionResult>(
    draft?.inspectionResult ?? "not_yet",
  );
  const [activeMulti, setActiveMulti] = useState<MultiStyleResult | null>(null);
  const [dummyMulti, setDummyMulti] = useState<MultiStyleResult | null>(null);
  const [stylePrevious, setStylePrevious] = useState<Record<string, string>>({});
  const [pendingMulti, setPendingMulti] = useState<{
    multi: MultiStyleResult;
    source: string;
    target: "dummy" | "final";
    batchIndex?: number;
  } | null>(null);
  const [loadedBreakdown, setLoadedBreakdown] = useState<StyleBreakdownRow[]>([]);
  const [versionCompare, setVersionCompare] = useState<string[]>([]);
  const [invoiceDup, setInvoiceDup] = useState<
    ApiResponse<typeof api, "findByInvoice">["matches"] | null
  >(null);
  const [historyGroup, setHistoryGroup] = useState<string>("all");
  const [groupFitType, setGroupFitType] = useState<string>("40HQ");
  const [groupFitCount, setGroupFitCount] = useState("1");
  const [backupMsg, setBackupMsg] = useState<string | null>(null);
  const [pendingBackupImport, setPendingBackupImport] = useState<{
    checksJson: string;
    settingsJson: string;
    layoutsJson: string;
    checkCount: number;
    layoutCount: number;
    exportedAt: string;
  } | null>(null);
  const [batchQueue, setBatchQueue] = useState<File[]>([]);
  const [batchResults, setBatchResults] = useState<
    { name: string; verdict: string; id: number | null; note: string }[]
  >([]);
  const [volumetricDraft, setVolumetricDraft] = useState("");

  const resultsRef = useRef<HTMLDivElement>(null);

  const toleranceNum = useMemo(() => {
    const n = parseNum(tolerancePct);
    return n != null && n >= 0 ? n : 0;
  }, [tolerancePct]);

  // True when the last detail check left some style sheets unchecked
  // (this session's result, or a saved check's multi-sheet summary):
  // the balance sentence is shown instead of any computed balance.
  const stylesUnchecked =
    (activeMulti?.unreadableSheets.length ?? 0) > 0 ||
    (detailResult?.uncheckedSheets.length ?? 0) > 0 ||
    /^This file has \d+ style sheets:/m.test(savedDetailSummary);

  // Total previous-shipped qty: the per-style values when a multi-style
  // file was confirmed, otherwise the single typed field.
  const previousTotal = useMemo(() => {
    if (activeMulti) {
      return activeMulti.styles.reduce(
        (a, s) => a + (parseNum(stylePrevious[s.sheetName] ?? "") ?? s.previousQty ?? 0),
        0,
      );
    }
    return parseNum(previousQty) ?? 0;
  }, [activeMulti, stylePrevious, previousQty]);
  const airTotal = useMemo(() => {
    if (activeMulti) return activeMulti.totals.airQty;
    return parseNum(airQty) ?? 0;
  }, [activeMulti, airQty]);

  const analysis = useMemo(
    () =>
      analyze(
        poNumber,
        factory,
        orderQty,
        toleranceNum,
        dummy,
        fin,
        stylesUnchecked,
        previousTotal,
        airTotal,
      ),
    [
      poNumber, factory, orderQty, toleranceNum, dummy, fin, stylesUnchecked,
      previousTotal, airTotal,
    ],
  );

  // ----- Version 4: per-style calculations -----------------------------------
  // Per-style rows for the result table: order, previous, this shipment
  // (sea + air), cumulative, balance and excess/shortage %. The balance
  // is always computed here (Order − Previous − This shipment), never
  // copied from a sheet.
  const styleCalcs = useMemo(() => {
    interface CalcRow extends StyleBreakdownRow {
      thisShip: number | null;
      cumulative: number | null;
      balance: number | null;
      pct: number | null;
      problems: string[];
    }
    const rows: CalcRow[] = [];
    const mk = (
      base: StyleBreakdownRow,
      problems: string[],
    ): CalcRow => {
      const thisShip =
        base.seaQty != null ? base.seaQty + base.airQty : null;
      const cumulative =
        thisShip != null ? base.previousQty + thisShip : null;
      const balance =
        base.orderQty != null && cumulative != null
          ? base.orderQty - cumulative
          : null;
      const pct =
        base.orderQty != null && base.orderQty > 0 && cumulative != null
          ? Math.round(((cumulative - base.orderQty) / base.orderQty) * 10000) / 100
          : null;
      return { ...base, thisShip, cumulative, balance, pct, problems };
    };
    if (activeMulti) {
      for (const s of activeMulti.styles) {
        rows.push(
          mk(
            {
              styleName: s.styleName,
              sheetName: s.sheetName,
              orderQty: s.orderQty,
              previousQty:
                parseNum(stylePrevious[s.sheetName] ?? "") ?? s.previousQty ?? 0,
              seaQty: s.seaQty,
              airQty: s.airQty,
              cartons: s.cartons,
              cbm: s.cbm,
              netWeight: s.netWeight,
              grossWeight: s.grossWeight,
            },
            s.result.lines
              .filter((l) => !l.ok)
              .map((l) => `${l.label}: ${l.text}`),
          ),
        );
      }
    } else {
      for (const b of loadedBreakdown) rows.push(mk(b, []));
    }
    return rows;
  }, [activeMulti, stylePrevious, loadedBreakdown]);

  // Hold reasons driven by individual styles: the strictest style
  // drives the overall verdict — a problem style is never averaged away.
  // Per-style EXCESS is deliberately NOT a hold reason: under the verdict
  // priority it is an "Amend booking" driver (see multiAmendReasons),
  // while a per-style SHORTAGE beyond tolerance stays a Hold reason.
  const multiHoldReasons = useMemo(() => {
    const out: string[] = [];
    if (!activeMulti) return out;
    for (const name of activeMulti.unreadableSheets) {
      out.push(`Style sheet "${name}" could not be read — it is NOT checked.`);
    }
    for (const r of styleCalcs) {
      for (const p of r.problems) {
        out.push(`Style ${r.styleName} detail check problem — ${p}`);
      }
      if (r.orderQty == null) {
        out.push(
          `Style ${r.styleName}: order qty not stated on the sheet — its balance cannot be confirmed.`,
        );
      } else if (
        r.pct != null &&
        r.pct < 0 &&
        Math.abs(r.pct) > toleranceNum &&
        r.balance != null
      ) {
        out.push(
          `Short shipment — buyer confirmation required: Style ${r.styleName} balance remaining ${fmtVal(r.balance, 0)} pcs.`,
        );
      }
    }
    return out;
  }, [activeMulti, styleCalcs, toleranceNum]);

  // Amend-booking reasons driven by individual styles: a cumulative
  // excess beyond tolerance on any style (verdict priority rule 3).
  const multiAmendReasons = useMemo(() => {
    const out: string[] = [];
    if (!activeMulti) return out;
    for (const r of styleCalcs) {
      if (r.orderQty == null) continue;
      if (r.pct != null && r.pct > toleranceNum) {
        out.push(
          `Style ${r.styleName}: cumulative excess +${fmtVal((r.cumulative ?? 0) - r.orderQty, 0)} pcs (${fmtPct(r.pct)}) — buyer approval required.`,
        );
      }
    }
    return out;
  }, [activeMulti, styleCalcs, toleranceNum]);

  // ----- detail-check status --------------------------------------------------
  // What the detail check / document scan found, whether it came from a
  // file confirmed in this session or from a saved check's summary.
  const detailStatus = useMemo(() => {
    if (activeMulti) {
      return {
        ran: true,
        problems: styleCalcs.flatMap((r) =>
          r.problems.map((p) => `${r.styleName}: ${p}`),
        ),
        docErrors: activeMulti.docErrors,
        docIncomplete: activeMulti.docCheckNote,
        unchecked: activeMulti.unreadableSheets,
        multiSheetNote:
          activeMulti.unreadableSheets.length > 0
            ? `Unreadable style sheets NOT checked: ${activeMulti.unreadableSheets.join(", ")}.`
            : null,
      };
    }
    if (detailResult) {
      return {
        ran: true,
        problems: detailResult.lines
          .filter((l) => !l.ok)
          .map((l) => `${l.label}: ${l.text}`),
        docErrors: detailResult.docErrors,
        docIncomplete: detailResult.docCheckNote,
        unchecked: detailResult.uncheckedSheets,
        multiSheetNote: detailResult.multiSheetNote,
      };
    }
    if (savedDetailSummary.trim() !== "") {
      const problems: string[] = [];
      const docErrors: string[] = [];
      let docIncomplete: string | null = null;
      let multiSheetNote: string | null = null;
      for (const line of savedDetailSummary.split("\n")) {
        if (line.startsWith("PROBLEM: ")) problems.push(line.slice(9));
        else if (line.startsWith("Document error: ")) {
          docErrors.push(line.slice(16));
        } else if (line.startsWith("Document check incomplete: ")) {
          docIncomplete = line.slice(27);
        } else if (line.startsWith("This file has ")) {
          multiSheetNote = line;
        }
      }
      return {
        ran: true,
        problems,
        docErrors,
        docIncomplete,
        unchecked: multiSheetNote ? ["—"] : [],
        multiSheetNote,
      };
    }
    return {
      ran: false,
      problems: [] as string[],
      docErrors: [] as string[],
      docIncomplete: null as string | null,
      unchecked: [] as string[],
      multiSheetNote: null as string | null,
    };
  }, [activeMulti, styleCalcs, detailResult, savedDetailSummary]);

  // ----- effective verdict ------------------------------------------------------
  // Verdict priority (v4.1, applied in this order):
  // 1. Detail check Problem, unchecked styles, or unreadable sheets → Hold.
  // 2. Short shipment beyond tolerance (any style, or the summary total)
  //    → Hold, "Short shipment — buyer confirmation required".
  // 3. Final ≠ Dummy on any figure, or cumulative excess beyond
  //    tolerance → "Amend booking before handover". Document errors
  //    alongside add "Corrected file required"; the excess adds the
  //    buyer-approval sentence (analysis.excessNote).
  // 4. Figures match Dummy and no excess, but document errors exist
  //    → Hold.
  // 5. Detail check not run (typed figures only): the verdict comes
  //    from rules 2–3 on the summary figures, always with the
  //    "Detail check not run — summary figures only" warning, and
  //    rule 6 (green OK) is blocked.
  // 6. "OK to proceed" only when the summary figures, the detail
  //    check and the document scan all pass.
  // Document-incomplete (missing header fields, file not confirmed
  // clean) with no document errors keeps Hold, as before.
  const effective = useMemo(() => {
    const base = analysis;
    const holdReasons: string[] = [];
    let shortHeading = false;
    // Hold conditions are gathered even when figures are missing: a
    // failed check outranks "Incomplete". Incomplete is only for
    // missing user inputs when no check has failed; missing figures
    // are then listed as additional reasons under Hold.
    // Rule 1: detail problems, unchecked styles, unreadable sheets.
    for (const p of detailStatus.problems) {
      holdReasons.push(`Detail check problem — ${p}`);
    }
    // Per-style hold reasons (shortage per style, missing style order
    // qty, unreadable sheets). Style detail problems are already
    // listed above via detailStatus.problems; per-style excess is an
    // Amend driver (multiAmendReasons), never a Hold reason.
    for (const r of multiHoldReasons) {
      if (r.includes("detail check problem")) continue;
      if (!holdReasons.includes(r)) holdReasons.push(r);
    }
    if (detailStatus.unchecked.length > 0) {
      holdReasons.push(
        detailStatus.multiSheetNote ??
          "Some style sheets in the file were NOT checked.",
      );
    }
    // Rule 2: short shipment beyond tolerance on the summary total.
    if (base.shortBeyond && detailStatus.unchecked.length === 0) {
      holdReasons.push(
        `Short shipment — buyer confirmation required for the balance of ${fmtVal(base.shortBalance, 0)} pcs before handover.`,
      );
      shortHeading =
        detailStatus.ran &&
        detailStatus.problems.length === 0 &&
        detailStatus.unchecked.length === 0 &&
        holdReasons.length === 1;
    }
    // Document-incomplete keeps Hold when there are no document
    // errors to drive rules 3–4 (the file was not confirmed clean).
    if (
      detailStatus.docIncomplete &&
      detailStatus.docErrors.length === 0
    ) {
      holdReasons.push(
        `Document check incomplete: ${detailStatus.docIncomplete} The file was not confirmed clean.`,
      );
    }
    // Rule 3 driver: changed figures, or a cumulative excess beyond
    // tolerance — on the summary total (analysis marks that case
    // "hold" on its own; here it is an Amend driver) or on any style.
    const excessBeyond =
      (base.excessPcs != null &&
        base.excessPct != null &&
        base.excessPcs > 0 &&
        base.excessPct > toleranceNum) ||
      multiAmendReasons.length > 0;
    const detailNotRun = !detailStatus.ran;
    const detailNotRunWarning = detailNotRun
      ? "Detail check not run — summary figures only. Upload the final packing list file to run the detail check before handover."
      : null;
    let verdict: Verdict;
    if (holdReasons.length > 0) {
      verdict = "hold";
    } else if (base.verdict === "incomplete") {
      verdict = "incomplete";
    } else if (base.anyChange || excessBeyond) {
      // Rule 3 (document errors, if any, add "Corrected file required"
      // to the reasons below — they do not escalate this to Hold).
      verdict = "amend";
    } else if (detailStatus.docErrors.length > 0) {
      // Rule 4: figures match and no excess, but the file has errors.
      verdict = "hold";
    } else if (base.verdict === "hold") {
      // The summary analysis only reaches "hold" on its own for an
      // excess beyond tolerance, which rule 3 makes an Amend.
      verdict = "amend";
    } else {
      verdict = base.verdict;
    }
    // Rule 5: a summary-only check never shows green OK — with no
    // rule 2–3 driver and no other problem, the un-run detail check
    // itself holds the shipment, with the warning as its reason.
    if (detailNotRun && verdict === "ok") {
      verdict = "hold";
      if (detailNotRunWarning) holdReasons.push(detailNotRunWarning);
    }
    let reasons: string[];
    if (verdict === "ok") {
      reasons = [
        "All figures match the dummy / booking figures.",
        "Final ship qty is not more than the order qty.",
        "Detail check passed and the document scan found no errors.",
      ];
    } else if (verdict === "incomplete") {
      reasons = base.reasons;
    } else if (verdict === "hold") {
      reasons = [
        ...holdReasons,
        ...multiAmendReasons.filter((r) => !holdReasons.includes(r)),
        ...base.reasons.filter((r) => !holdReasons.includes(r)),
      ];
      if (detailStatus.docErrors.length > 0) {
        reasons.push(
          "Corrected file required — the packing list file has document errors (see the detail check).",
        );
      }
    } else if (verdict === "amend") {
      reasons = [
        ...(detailStatus.docErrors.length > 0
          ? [
              "Corrected file required — the packing list file has document errors (see the detail check).",
            ]
          : []),
        ...multiAmendReasons,
        ...base.reasons,
      ];
    } else {
      reasons = base.reasons.length > 0 ? base.reasons : base.issues.map((i) => i.text);
    }
    // Rule 5 warning: always shown for a summary-only check, first in
    // the reason list (and rendered prominently in the verdict card).
    if (detailNotRunWarning && verdict !== "ok") {
      reasons = [
        detailNotRunWarning,
        ...reasons.filter((r) => r !== detailNotRunWarning),
      ];
    }
    const strip = (s: string) => s.replace(/\.+$/, "");
    const reasonLine =
      verdict === "hold"
        ? `Hold because: ${reasons.map(strip).join("; ")}.`
        : verdict === "amend"
          ? `Amend booking because: ${reasons.map(strip).join("; ")}.`
          : null;
    const correctionPending =
      detailStatus.docErrors.length > 0 ||
      detailStatus.problems.length > 0 ||
      detailStatus.docIncomplete != null ||
      detailStatus.unchecked.length > 0 ||
      multiHoldReasons.some(
        (r) =>
          r.includes("detail check problem") ||
          r.includes("could not be read") ||
          r.includes("order qty not stated"),
      );
    return {
      verdict,
      reasons,
      reasonLine,
      shortHeading,
      correctionPending,
      detailNotRunWarning,
    };
  }, [analysis, detailStatus, multiHoldReasons, multiAmendReasons, toleranceNum]);

  // Autosave the typed inputs on this device.
  useEffect(() => {
    try {
      const state: DraftState = {
        poNumber,
        factory,
        buyer,
        style,
        invoiceNo,
        container,
        containerType,
        containerCount,
        shipmentMode,
        cutOffDate,
        orderQty,
        tolerancePct,
        dummy,
        fin,
        previousQty,
        airQty,
        containerGroup,
        inspectionDate,
        inspectionResult,
      };
      window.localStorage.setItem(DRAFT_KEY, JSON.stringify(state));
    } catch {
      // Storage full or blocked — the check still works without autosave.
    }
  }, [
    poNumber, factory, buyer, style, invoiceNo, container, containerType,
    containerCount, shipmentMode, cutOffDate, orderQty, tolerancePct, dummy,
    fin, previousQty, airQty, containerGroup, inspectionDate, inspectionResult,
  ]);

  // Theme: apply the saved choice to <html data-theme> (the inline script
  // in index.html already set it before first paint) and persist changes.
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore — theme still applies for this session
    }
  }, [theme]);

  const history = useQuery({
    queryKey: ["checks"],
    queryFn: () => api.listChecks({ limit: 100 }),
  });

  const signatureQuery = useQuery({
    queryKey: ["signature"],
    queryFn: () => api.getSignature({}),
  });
  useEffect(() => {
    if (signatureQuery.data) {
      setSignature(signatureName(signatureQuery.data.signature));
    }
  }, [signatureQuery.data]);

  // ----- save with timeout + duplicate handling -----------------------------
  const saveTimeoutRef = useRef<number | null>(null);

  const clearSaveTimer = () => {
    if (saveTimeoutRef.current != null) {
      window.clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
  };

  const buildPayload = () => ({
    poNumber: poNumber.trim(),
    factory: factory.trim(),
    buyer: buyer.trim(),
    style: style.trim(),
    invoiceNo: invoiceNo.trim(),
    container: container.trim(),
    shipmentMode,
    cutOffDate,
    tolerancePct: toleranceNum,
    orderQty: analysis.orderQtyNum,
    dummyShipQty: parseNum(dummy.shipQty),
    dummyCartons: parseNum(dummy.cartons),
    dummyCbm: parseNum(dummy.cbm),
    dummyNetWeight: parseNum(dummy.netWeight),
    dummyGrossWeight: parseNum(dummy.grossWeight),
    finalShipQty: parseNum(fin.shipQty),
    finalCartons: parseNum(fin.cartons),
    finalCbm: parseNum(fin.cbm),
    finalNetWeight: parseNum(fin.netWeight),
    finalGrossWeight: parseNum(fin.grossWeight),
    verdict: effective.verdict,
    reasons:
      effective.verdict === "ok"
        ? [
            "All figures match the dummy / booking figures.",
            "Final ship qty is not more than the order qty.",
            "Detail check passed and the document scan found no errors.",
          ]
        : effective.reasons,
    detailSummary:
      activeMulti?.summaryText ?? detailResult?.summaryText ?? savedDetailSummary,
    containerType,
    containerCount: parseNum(containerCount),
    previousQty: previousTotal > 0 ? previousTotal : null,
    airQty: airTotal > 0 ? airTotal : null,
    containerGroup: containerGroup.trim(),
    inspectionDate,
    inspectionResult,
    styleBreakdown:
      styleCalcs.length > 0
        ? JSON.stringify(
            styleCalcs.map((r) => ({
              styleName: r.styleName,
              sheetName: r.sheetName,
              orderQty: r.orderQty,
              previousQty: r.previousQty,
              seaQty: r.seaQty,
              airQty: r.airQty,
              cartons: r.cartons,
              cbm: r.cbm,
              netWeight: r.netWeight,
              grossWeight: r.grossWeight,
            })),
          )
        : "",
  });

  const armSaveTimeout = () => {
    clearSaveTimer();
    saveTimeoutRef.current = window.setTimeout(() => {
      saveMutation.reset();
      updateMutation.reset();
      setSaveMsg(null);
      setSaveError(
        "Saving took too long and was stopped. Please check your connection and tap “Save this check” again.",
      );
    }, SAVE_TIMEOUT_MS);
  };

  const saveMutation = useMutation({
    mutationFn: (payload: Parameters<typeof api.saveCheck>[0]) =>
      api.saveCheck(payload),
    onSuccess: (res) => {
      clearSaveTimer();
      setLoadedId(res.id);
      setSaveMsg("Saved to history as a new check.");
      setSaveError(null);
      void queryClient.invalidateQueries({ queryKey: ["checks"] });
    },
    onError: (err) => {
      clearSaveTimer();
      setSaveMsg(null);
      setSaveError(
        err instanceof Error ? err.message : "Could not save. Please try again.",
      );
    },
  });

  const updateMutation = useMutation({
    mutationFn: (args: Parameters<typeof api.updateCheck>[0]) =>
      api.updateCheck(args),
    onSuccess: (res) => {
      clearSaveTimer();
      setLoadedId(res.id);
      setSaveMsg("Existing check updated in history.");
      setSaveError(null);
      void queryClient.invalidateQueries({ queryKey: ["checks"] });
    },
    onError: (err) => {
      clearSaveTimer();
      setSaveMsg(null);
      setSaveError(
        err instanceof Error ? err.message : "Could not save. Please try again.",
      );
    },
  });

  const findMutation = useMutation({
    mutationFn: (po: string) => api.findByPo({ poNumber: po }),
    onSuccess: (res) => {
      if (res.matches.length > 0) {
        setDupChoices(res.matches);
      } else {
        armSaveTimeout();
        saveMutation.mutate(buildPayload());
      }
    },
    onError: () => {
      // If the duplicate check itself fails, still try to save as new.
      armSaveTimeout();
      saveMutation.mutate(buildPayload());
    },
  });

  const invoiceDupMutation = useMutation({
    mutationFn: (inv: string) => api.findByInvoice({ invoiceNo: inv }),
    onSuccess: (res) => {
      const others = res.matches.filter(
        (m) => m.poNumber !== poNumber.trim(),
      );
      if (others.length > 0) {
        setInvoiceDup(others);
      } else {
        findMutation.mutate(poNumber.trim());
      }
    },
    onError: () => {
      findMutation.mutate(poNumber.trim());
    },
  });

  const saving =
    invoiceDupMutation.isPending ||
    findMutation.isPending ||
    saveMutation.isPending ||
    updateMutation.isPending;

  const handleSave = () => {
    if (poNumber.trim() === "") {
      setSaveError("Please type the PO number before saving.");
      setSaveMsg(null);
      return;
    }
    setSaveError(null);
    setSaveMsg(null);
    // Keep this buyer's tolerance % saved alongside the check, so it is
    // restored next time even if the tolerance field was never blurred.
    // A blank buyer means the default buyer, Payperwear — the same
    // fallback the drafts and report header already use.
    buyerToleranceMutation.mutate({
      buyer: buyer.trim() || "Payperwear",
      tolerancePct: toleranceNum,
    });
    // Duplicate-invoice guard: the same invoice number under a
    // different PO warns before anything is saved. A blank invoice
    // number skips the guard and goes straight to the PO check.
    const inv = invoiceNo.trim();
    if (inv) invoiceDupMutation.mutate(inv);
    else findMutation.mutate(poNumber.trim());
  };

  const handleSaveAnywayAfterInvoiceDup = () => {
    setInvoiceDup(null);
    findMutation.mutate(poNumber.trim());
  };

  const handleSaveAsNew = () => {
    setDupChoices(null);
    armSaveTimeout();
    saveMutation.mutate(buildPayload());
  };

  const handleUpdateExisting = (id: number) => {
    setDupChoices(null);
    armSaveTimeout();
    updateMutation.mutate({ id, ...buildPayload() });
  };

  const parseBreakdown = (json: string): StyleBreakdownRow[] => {
    try {
      const parsed: unknown = JSON.parse(json || "[]");
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
        .map((r) => ({
          styleName: typeof r.styleName === "string" ? r.styleName : "",
          sheetName: typeof r.sheetName === "string" ? r.sheetName : "",
          orderQty: typeof r.orderQty === "number" ? r.orderQty : null,
          previousQty: typeof r.previousQty === "number" ? r.previousQty : 0,
          seaQty: typeof r.seaQty === "number" ? r.seaQty : null,
          airQty: typeof r.airQty === "number" ? r.airQty : 0,
          cartons: typeof r.cartons === "number" ? r.cartons : null,
          cbm: typeof r.cbm === "number" ? r.cbm : null,
          netWeight: typeof r.netWeight === "number" ? r.netWeight : null,
          grossWeight: typeof r.grossWeight === "number" ? r.grossWeight : null,
        }));
    } catch {
      return [];
    }
  };

  // Version compare: when a re-checked PO is reopened, show what
  // changed since the previous saved version (figures + verdict).
  const loadVersionCompare = async (
    loaded: NonNullable<ApiResponse<typeof api, "getCheck">["check"]>,
  ) => {
    try {
      const res = await api.listCheckVersions({ poNumber: loaded.poNumber });
      const versions = res.checks;
      const idx = versions.findIndex((v) => v.id === loaded.id);
      const prev = idx >= 0 ? versions[idx + 1] : undefined;
      if (!prev) {
        setVersionCompare([]);
        return;
      }
      const lines: string[] = [];
      const cmp = (
        label: string,
        a: number | null,
        b: number | null,
        decimals: 0 | 2,
      ) => {
        if (a !== b) {
          lines.push(
            `${label}: ${fmtVal(b, decimals)} → ${fmtVal(a, decimals)} (changed since last version)`,
          );
        }
      };
      cmp("Order qty", loaded.orderQty, prev.orderQty, 0);
      cmp("Final ship qty", loaded.finalShipQty, prev.finalShipQty, 0);
      cmp("Final cartons", loaded.finalCartons, prev.finalCartons, 0);
      cmp("Final CBM", loaded.finalCbm, prev.finalCbm, 2);
      cmp("Final net weight", loaded.finalNetWeight, prev.finalNetWeight, 2);
      cmp("Final gross weight", loaded.finalGrossWeight, prev.finalGrossWeight, 2);
      cmp("Dummy ship qty", loaded.dummyShipQty, prev.dummyShipQty, 0);
      if (loaded.verdict !== prev.verdict) {
        lines.push(
          `Verdict: ${VERDICT_LABELS[prev.verdict]} → ${VERDICT_LABELS[loaded.verdict]} (changed since last version)`,
        );
      }
      setVersionCompare(
        lines.length > 0
          ? lines
          : ["No figure or verdict changes since the last version."],
      );
    } catch {
      setVersionCompare([]);
    }
  };

  const loadMutation = useMutation({
    mutationFn: (id: number) => api.getCheck({ id }),
    onSuccess: (res) => {
      const c: SavedCheck = res.check;
      if (!c) return;
      setPoNumber(c.poNumber);
      setFactory(c.factory);
      setBuyer(c.buyer || "Payperwear");
      setStyle(c.style);
      setInvoiceNo(c.invoiceNo);
      setContainer(c.container);
      setShipmentMode(c.shipmentMode || "Sea");
      setCutOffDate(c.cutOffDate);
      setTolerancePct(String(c.tolerancePct));
      setOrderQty(numToStr(c.orderQty));
      setDummy({
        shipQty: numToStrDec(c.dummyShipQty, 0),
        cartons: numToStrDec(c.dummyCartons, 0),
        cbm: numToStrDec(c.dummyCbm, 2),
        netWeight: numToStrDec(c.dummyNetWeight, 2),
        grossWeight: numToStrDec(c.dummyGrossWeight, 2),
      });
      setFin({
        shipQty: numToStrDec(c.finalShipQty, 0),
        cartons: numToStrDec(c.finalCartons, 0),
        cbm: numToStrDec(c.finalCbm, 2),
        netWeight: numToStrDec(c.finalNetWeight, 2),
        grossWeight: numToStrDec(c.finalGrossWeight, 2),
      });
      setFinHighlights({});
      setDummyHighlights({});
      setOrderHighlight(null);
      setChangeNotes([]);
      setLayoutNotice(null);
      setLoadedId(c.id);
      setDetailResult(null);
      setActiveMulti(null);
      setDummyMulti(null);
      setStylePrevious({});
      setPreviousQty(c.previousQty != null ? String(c.previousQty) : "0");
      setAirQty(c.airQty != null ? String(c.airQty) : "");
      setContainerGroup(c.containerGroup ?? "");
      setInspectionDate(c.inspectionDate ?? "");
      setInspectionResult((c.inspectionResult ?? "not_yet") as InspectionResult);
      setLoadedBreakdown(parseBreakdown(c.styleBreakdown ?? ""));
      setVersionCompare([]);
      void loadVersionCompare(c);
      setSavedDetailSummary(c.detailSummary ?? "");
      setContainerType(c.containerType ?? "");
      setContainerCount(c.containerCount != null ? String(c.containerCount) : "");
      setEmailAEdited(false);
      setEmailBEdited(false);
      setSaveMsg("Loaded from history.");
      setSaveError(null);
      setView("check");
      setWizardStep(5);
      setMaxStep((m) => Math.max(m, 5));
      scrollToEl(resultsRef.current);
    },
    onError: (err) => {
      setSaveError(err instanceof Error ? err.message : "Could not load that check.");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => api.deleteCheck({ id }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["checks"] });
    },
    onError: (err) => {
      setSaveError(err instanceof Error ? err.message : "Could not delete that check.");
    },
  });

  const statusMutation = useMutation({
    mutationFn: (args: { id: number; status: CheckStatus }) =>
      api.setCheckStatus(args),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["checks"] });
    },
    onError: (err) => {
      setSaveError(err instanceof Error ? err.message : "Could not update the status.");
    },
  });

  const signatureMutation = useMutation({
    mutationFn: (sig: string) => api.saveSignature({ signature: sig }),
    onSuccess: () => {
      setSignatureMsg("Signature saved. It will be added to both email drafts.");
      void queryClient.invalidateQueries({ queryKey: ["signature"] });
    },
    onError: (err) => {
      setSignatureMsg(
        err instanceof Error ? err.message : "Could not save the signature.",
      );
    },
  });

  // ----- Version 3: app settings + factory layouts ---------------------------
  const appSettings = useQuery({
    queryKey: ["appSettings"],
    queryFn: () => api.getAppSettings({}),
  });
  const v4Settings = useQuery({
    queryKey: ["v4Settings"],
    queryFn: () => api.getV4Settings({}),
  });
  const volumetricMutation = useMutation({
    mutationFn: (factor: number) => api.saveVolumetricFactor({ factor }),
    onSuccess: () => {
      setSettingsMsg("Air volumetric factor saved.");
      void queryClient.invalidateQueries({ queryKey: ["v4Settings"] });
    },
    onError: (err) => {
      setSettingsMsg(
        err instanceof Error ? err.message : "Could not save the factor.",
      );
    },
  });
  const layoutsQuery = useQuery({
    queryKey: ["factoryLayouts"],
    queryFn: () => api.listFactoryLayouts({}),
  });

  const capacities = useMemo(
    () => parseCapacities(appSettings.data?.containerCapacity ?? ""),
    [appSettings.data],
  );
  const buyerTolerances = useMemo(() => {
    try {
      const parsed: unknown = JSON.parse(
        appSettings.data?.buyerTolerances || "{}",
      );
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, number>;
      }
    } catch {
      // fall through to empty map
    }
    return {} as Record<string, number>;
  }, [appSettings.data]);

  const savedLayoutForFactory = useMemo((): FactoryLayout | null => {
    const row = (layoutsQuery.data?.layouts ?? []).find(
      (l) => l.factory === factory.trim(),
    );
    if (!row) return null;
    try {
      return JSON.parse(row.layoutJson) as FactoryLayout;
    } catch {
      return null;
    }
  }, [layoutsQuery.data, factory]);

  const capacityMutation = useMutation({
    mutationFn: (json: string) => api.saveContainerCapacity({ json }),
    onSuccess: () => {
      setSettingsMsg("Container capacities saved.");
      void queryClient.invalidateQueries({ queryKey: ["appSettings"] });
    },
    onError: (err) => {
      setSettingsMsg(
        err instanceof Error ? err.message : "Could not save capacities.",
      );
    },
  });

  const buyerToleranceMutation = useMutation({
    mutationFn: (args: { buyer: string; tolerancePct: number }) =>
      api.saveBuyerTolerance(args),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["appSettings"] });
    },
  });

  const layoutMutation = useMutation({
    mutationFn: (args: { factory: string; layoutJson: string }) =>
      api.saveFactoryLayout(args),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["factoryLayouts"] });
    },
  });

  const deleteLayoutMutation = useMutation({
    mutationFn: (f: string) => api.deleteFactoryLayout({ factory: f }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["factoryLayouts"] });
    },
    onError: (err) => {
      setSettingsMsg(
        err instanceof Error ? err.message : "Could not delete that layout.",
      );
    },
  });

  // Save a pending factory layout as soon as a factory name is present,
  // and say so — with a Forget option — instead of saving silently.
  useEffect(() => {
    if (!pendingLayout) return;
    const f = factory.trim();
    if (f === "") return;
    layoutMutation.mutate({
      factory: f,
      layoutJson: JSON.stringify(pendingLayout),
    });
    setLayoutNotice({ factory: f, sheet: pendingLayout.sheetName });
    setPendingLayout(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingLayout, factory]);

  // ----- shared text blocks ---------------------------------------------------
  const excessLine = useMemo(() => {
    // Whenever some style sheets were NOT checked, the balance line is
    // the unconfirmed-balance sentence — regardless of whether the
    // figures needed for an excess/shortage computation are present.
    if (stylesUnchecked) {
      return "Balance cannot be confirmed until all styles are checked.";
    }
    if (analysis.excessPcs == null || analysis.excessPct == null) {
      return "Excess over order: — (order qty or final ship qty missing)";
    }
    if (analysis.excessPcs > 0) {
      return `Excess over order: +${fmtVal(analysis.excessPcs, 0)} pcs (${fmtPct(analysis.excessPct)})`;
    }
    if (analysis.excessPcs < 0) {
      return `Short by ${fmtVal(Math.abs(analysis.excessPcs), 0)} pcs — balance of ${fmtVal(Math.abs(analysis.excessPcs), 0)} pcs not shipped (${fmtPct(analysis.excessPct)})`;
    }
    return "Ship qty is exactly the order qty (no excess)";
  }, [analysis, stylesUnchecked]);

  // ----- Version 3 derived values: container fit + cut-off countdown --------
  const fit = useMemo(
    () =>
      containerFit(
        containerType,
        parseNum(containerCount),
        parseNum(fin.cbm),
        parseNum(fin.grossWeight),
        parseNum(dummy.cbm),
        capacities,
      ),
    [containerType, containerCount, fin, dummy, capacities],
  );
  const cutOff = useMemo(() => cutOffInfo(cutOffDate), [cutOffDate]);
  const detailWarnings = useMemo(
    () => detailResult?.warnings ?? [],
    [detailResult],
  );

  const diffTableText = useMemo(() => {    const lines = ["Figure | Dummy | Final | Difference"];
    for (const row of analysis.rows) {
      const unit = row.def.unit ? ` ${row.def.unit}` : "";
      lines.push(
        `${row.def.label}${unit} | ${fmtVal(row.dummy, row.def.decimals)} | ${fmtVal(row.final, row.def.decimals)} | ${row.diff == null ? "—" : fmtDiff(row.diff, row.def.decimals)}`,
      );
    }
    return lines.join("\n");
  }, [analysis]);

  const headerLines = useMemo(() => {
    const lines = [
      `PO: ${poNumber.trim() || "—"}`,
      `Factory: ${factory.trim() || "—"}`,
      `Buyer: ${buyer.trim() || "Payperwear"}`,
    ];
    if (style.trim()) lines.push(`Style: ${style.trim()}`);
    if (invoiceNo.trim()) lines.push(`Invoice no.: ${invoiceNo.trim()}`);
    if (container.trim()) lines.push(`Container: ${container.trim()}`);
    if (containerType) {
      lines.push(
        `Container plan: ${containerCount.trim() || "?"} × ${containerType} (typical capacity)`,
      );
    }
    lines.push(`Shipment mode: ${shipmentMode}`);
    if (cutOffDate) lines.push(`Booking cut-off date: ${cutOffDate}`);
    if (containerGroup.trim()) lines.push(`Container group: ${containerGroup.trim()}`);
    if (inspectionDate || inspectionResult !== "not_yet") {
      lines.push(
        `Inspection: ${INSPECTION_OPTIONS.find((o) => o.value === inspectionResult)?.label ?? inspectionResult}${inspectionDate ? ` on ${inspectionDate}` : ""}`,
      );
    }
    lines.push(`Order qty: ${fmtVal(analysis.orderQtyNum, 0)} pcs`);
    if (previousTotal > 0) {
      lines.push(`Previous ship qty: ${fmtVal(previousTotal, 0)} pcs`);
    }
    if (airTotal > 0) lines.push(`Air qty: ${fmtVal(airTotal, 0)} pcs`);
    lines.push(excessLine);
    return lines;
  }, [poNumber, factory, buyer, style, invoiceNo, container, containerType, containerCount, shipmentMode, cutOffDate, analysis, excessLine, containerGroup, inspectionDate, inspectionResult, previousTotal, airTotal]);

  const signOff = useMemo(() => {
    const name = signatureName(signature);
    return name ? `\nBest regards\n${name}` : "\nBest regards";
  }, [signature]);

  // ----- Version 4 derived text: per-style tables, air, summaries ------------
  const activeSummaryText =
    activeMulti?.summaryText ?? detailResult?.summaryText ?? savedDetailSummary;
  const activeCorrection =
    activeMulti?.correctionParagraph ?? detailResult?.correctionParagraph ?? null;

  const styleTableText = useMemo(() => {
    if (styleCalcs.length === 0) return "";
    const lines = [
      "Per-style breakdown (Order | Previous | This shipment | Cumulative | Balance | Excess/Short %):",
    ];
    for (const r of styleCalcs) {
      lines.push(
        `${r.styleName}: ${fmtVal(r.orderQty, 0)} | ${fmtVal(r.previousQty, 0)} | ${fmtVal(r.thisShip, 0)} | ${fmtVal(r.cumulative, 0)} | ${fmtVal(r.balance, 0)} | ${r.pct == null ? "—" : fmtPct(r.pct)}`,
      );
    }
    const tOrder = styleCalcs.reduce((a, r) => a + (r.orderQty ?? 0), 0);
    const tPrev = styleCalcs.reduce((a, r) => a + r.previousQty, 0);
    const tThis = styleCalcs.reduce((a, r) => a + (r.thisShip ?? 0), 0);
    const tCum = styleCalcs.reduce((a, r) => a + (r.cumulative ?? 0), 0);
    lines.push(
      `TOTAL: ${fmtVal(tOrder, 0)} | ${fmtVal(tPrev, 0)} | ${fmtVal(tThis, 0)} | ${fmtVal(tCum, 0)} | ${fmtVal(tOrder - tCum, 0)} | —`,
    );
    return lines.join("\n");
  }, [styleCalcs]);

  // Per-style Dummy-vs-Final differences when both figure sets came
  // from workbooks.
  const styleDiffText = useMemo(() => {
    if (!dummyMulti || !activeMulti) return "";
    const lines: string[] = [];
    for (const f of activeMulti.styles) {
      const d = dummyMulti.styles.find((x) => x.styleName === f.styleName);
      if (!d) {
        lines.push(`${f.styleName}: no matching style in the booking workbook.`);
        continue;
      }
      const parts: string[] = [];
      const cmp = (
        label: string,
        dv: number | null,
        fv: number | null,
        decimals: 0 | 2,
      ) => {
        if (dv !== fv) {
          parts.push(
            `${label} ${fmtDiff((fv ?? 0) - (dv ?? 0), decimals)} (dummy ${fmtVal(dv, decimals)} → final ${fmtVal(fv, decimals)})`,
          );
        }
      };
      cmp("ship qty", d.seaQty, f.seaQty, 0);
      cmp("cartons", d.cartons, f.cartons, 0);
      cmp("CBM", d.cbm, f.cbm, 2);
      cmp("net", d.netWeight, f.netWeight, 2);
      cmp("gross", d.grossWeight, f.grossWeight, 2);
      lines.push(
        parts.length > 0
          ? `${f.styleName}: differences — ${parts.join("; ")}`
          : `${f.styleName}: all figures match the booking workbook (differences 0).`,
      );
    }
    return lines.join("\n");
  }, [dummyMulti, activeMulti]);

  // Air mode: volumetric weight = CBM × factor (default 167 kg/CBM,
  // editable in Settings). Warn when volumetric exceeds gross.
  const volumetricFactor = useMemo(() => {
    const saved = parseNum(v4Settings.data?.volumetricFactor ?? "");
    return saved != null && saved > 0 ? saved : 167;
  }, [v4Settings.data]);
  const volumetric = useMemo(() => {
    const cbm = parseNum(fin.cbm);
    const gross = parseNum(fin.grossWeight);
    if (cbm == null) return null;
    const kg = Math.round(cbm * volumetricFactor * 100) / 100;
    return {
      kg,
      exceeds: gross != null && kg > gross,
      gross,
    };
  }, [fin.cbm, fin.grossWeight, volumetricFactor]);
  const showAirWarning =
    volumetric != null &&
    volumetric.exceeds &&
    (airTotal > 0 || shipmentMode !== "Sea");
  const airWarningText = showAirWarning
    ? `Air volumetric weight ${fmtVal(volumetric.kg, 2)} kg (CBM × ${volumetricFactor}) is more than the gross weight ${fmtVal(volumetric.gross, 2)} kg — air freight will be charged on the volumetric weight.`
    : null;

  // ----- email drafts -----------------------------------------------------------
  const shortLine = useMemo(() => {
    if (analysis.shortBalance <= 0) return null;
    return analysis.shortBeyond
      ? `Short shipment — buyer confirmation required for the balance of ${fmtVal(analysis.shortBalance, 0)} pcs before handover.`
      : `Short shipment within tolerance — the balance of ${fmtVal(analysis.shortBalance, 0)} pcs was not shipped.`;
  }, [analysis]);

  const draftA = useMemo(() => {
    const po = poNumber.trim() || "—";
    const fac = factory.trim() || "—";
    // The heading always matches the body state: a correction request
    // when a correction is pending, an amendment request only when the
    // booking figures actually changed, a hold notice on Hold.
    if (effective.verdict === "ok" && !effective.correctionPending) {
      return [
        `Subject: Packing list confirmed – PO ${po} – ${fac}`,
        "",
        "Dear Merchandiser,",
        "",
        `The final packing list figures for PO ${po} (${fac}) match the booking figures. No booking amendment is needed.`,
        "",
        ...headerLines,
        "",
        diffTableText,
        ...(styleTableText ? ["", styleTableText] : []),
        ...(styleDiffText ? ["", styleDiffText] : []),
        ...(airWarningText ? ["", airWarningText] : []),
        "",
        "Thank you.",
        ...(shortLine ? ["", shortLine] : []),
        "",
        "Handover will proceed after buyer approval of the final figures.",
        signOff,
      ].join("\n");
    }
    const subject = effective.correctionPending
      ? `Packing list correction required – PO ${po} – ${fac}`
      : effective.verdict === "amend"
        ? `Booking amendment request – PO ${po} – ${fac}`
        : effective.verdict === "hold"
          ? `Shipment on hold – PO ${po} – ${fac}`
          : `Packing list check – PO ${po} – ${fac}`;
    const intro: string[] = [];
    // Exactly one opening instruction, matching the verdict state: a
    // Hold draft never also tells the factory to amend the booking
    // (the difference table and correction paragraph below carry the
    // details); an Amend draft leads with the amendment request.
    if (effective.verdict === "hold") {
      intro.push(
        `Please do not hand over the shipment for PO ${po} (${fac}) yet.`,
      );
    } else if (analysis.anyChange) {
      intro.push(
        `Please amend the sea-shipment booking for PO ${po} (${fac}, buyer ${buyer.trim() || "Payperwear"}). The booking was made with the dummy packing list figures, but the final packing list figures are different.`,
      );
    }
    if (effective.correctionPending) {
      intro.push(
        "The packing list file also needs correction and must be resent before handover — the items to correct are listed below.",
      );
    }
    return [
      `Subject: ${subject}`,
      "",
      "Dear Merchandiser,",
      "",
      ...intro,
      "",
      ...headerLines,
      "",
      "Difference table (final vs booking):",
      diffTableText,
      ...(styleTableText ? ["", styleTableText] : []),
      ...(styleDiffText ? ["", styleDiffText] : []),
      ...(airWarningText ? ["", airWarningText] : []),
      "",
      `Verdict: ${VERDICT_LABELS[effective.verdict]}`,
      ...(effective.reasonLine ? [effective.reasonLine] : []),
      ...(shortLine ? ["", shortLine] : []),
      "",
      "Handover will proceed after buyer approval of the final figures.",
      ...(activeCorrection ? ["", activeCorrection] : []),
      signOff,
    ].join("\n");
  }, [analysis, effective, shortLine, poNumber, factory, buyer, headerLines, diffTableText, signOff, activeCorrection, styleTableText, styleDiffText, airWarningText]);

  const draftB = useMemo(() => {
    const po = poNumber.trim() || "—";
    const fac = factory.trim() || "—";
    // While a factory correction is pending, approval is stated as
    // subject to the corrected file — never a plain "OK to proceed".
    const approvalLine = effective.correctionPending
      ? "Approval is subject to the factory's corrected file — please treat any approval as conditional until the corrected packing list is received and checked."
      : effective.verdict === "hold" &&
          analysis.excessPcs != null &&
          analysis.excessPcs > 0
        ? "The final ship qty is over the order qty. Please confirm your approval covers the final figures, including the excess, before handover."
        : effective.verdict === "hold"
          ? "This shipment is on hold — please do not approve handover yet."
          : effective.verdict === "tolerance"
            ? "The excess over order is within our tolerance. Please confirm approval so the shipment can proceed."
            : "Please confirm approval of these final figures. Thank you.";
    return [
      `Subject: Booking approval request – PO ${po} – ${fac}`,
      "",
      "Dear Prince / Arifur Rahman,",
      "",
      `Please approve the booking for PO ${po} (${fac}) on the final packing list figures below.`,
      "",
      ...headerLines,
      "",
      "Difference table (final vs booking):",
      diffTableText,
      ...(styleTableText ? ["", styleTableText] : []),
      ...(styleDiffText ? ["", styleDiffText] : []),
      ...(airWarningText ? ["", airWarningText] : []),
      "",
      `Verdict: ${VERDICT_LABELS[effective.verdict]}`,
      ...(effective.reasonLine ? [effective.reasonLine] : []),
      approvalLine,
      ...(shortLine ? ["", shortLine] : []),
      signOff,
    ].join("\n");
  }, [analysis, effective, shortLine, poNumber, factory, headerLines, diffTableText, signOff, styleTableText, styleDiffText, airWarningText]);

  useEffect(() => {
    if (!emailAEdited) setEmailA(draftA);
  }, [draftA, emailAEdited]);
  useEffect(() => {
    if (!emailBEdited) setEmailB(draftB);
  }, [draftB, emailBEdited]);

  const whatsappText = useMemo(() => {
    const diffs = analysis.rows
      .filter((r) => r.changed && r.diff != null)
      .map((r) => `${r.def.label} ${fmtDiff(r.diff as number, r.def.decimals)}${r.def.unit ? ` ${r.def.unit}` : ""}`)
      .join(", ");
    return [
      `Packing list check – PO ${poNumber.trim() || "—"} (${factory.trim() || "—"})`,
      `Verdict: ${VERDICT_LABELS[effective.verdict]}`,
      ...(effective.reasonLine ? [effective.reasonLine] : []),
      diffs ? `Changes: ${diffs}` : "Changes: none – all figures match",
      excessLine,
    ].join("\n");
  }, [analysis, effective, poNumber, factory, excessLine]);

  const reportText = useMemo(() => {
    const lines: string[] = [
      "PACKING LIST CHECK REPORT",
      `Date: ${new Date().toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}`,
      ...headerLines,
      "",
      diffTableText,
      "",
      `VERDICT: ${VERDICT_LABELS[effective.verdict].toUpperCase()}`,
    ];
    if (effective.reasonLine) lines.push(effective.reasonLine);
    if (effective.verdict === "ok") {
      lines.push("- All figures match the dummy / booking figures.");
      lines.push("- Final ship qty is not more than the order qty.");
      lines.push("- Detail check passed and the document scan found no errors.");
    } else {
      for (const r of effective.reasons) lines.push(`- ${r}`);
    }
    if (analysis.issues.some((i) => !i.blocking)) {
      lines.push("", "WARNINGS:");
      for (const i of analysis.issues) {
        if (!i.blocking) lines.push(`- ${i.text}`);
      }
    }
    lines.push("", "SANITY CHECKS (Dummy → Final):");
    for (const s of analysis.sanity) {
      lines.push(
        `- ${s.label}: ${s.dummy == null ? "—" : s.dummy.toFixed(3)} ${s.unit} → ${s.final == null ? "—" : s.final.toFixed(3)} ${s.unit}${s.changePct != null ? ` (${fmtPct(s.changePct)})` : ""}${s.suspicious ? " — POSSIBLE TYPING MISTAKE" : ""}`,
      );
    }
    if (fit.lines.length > 0) {
      lines.push("", "CONTAINER FIT (typical capacity):");
      for (const l of fit.lines) lines.push(`- ${l}`);
    }
    const detailText = activeSummaryText;
    if (detailText) {
      lines.push("", "DETAIL CHECK (packing list file):");
      for (const l of detailText.split("\n")) lines.push(`- ${l}`);
    }
    if (styleTableText) {
      lines.push("", "PER-STYLE BREAKDOWN:");
      for (const l of styleTableText.split("\n")) lines.push(l);
    }
    if (styleDiffText) {
      lines.push("", "PER-STYLE DIFFERENCES (booking workbook vs final workbook):");
      for (const l of styleDiffText.split("\n")) lines.push(l);
    }
    if (airWarningText) lines.push("", `AIR: ${airWarningText}`);
    return lines.join("\n");
  }, [analysis, effective, headerLines, diffTableText, fit, detailResult, savedDetailSummary, styleTableText, styleDiffText, airWarningText]);

  // ----- handlers ---------------------------------------------------------------
  const copyText = async (text: string, which: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
    }
    setCopied(which);
    window.setTimeout(() => setCopied((c) => (c === which ? null : c)), 2500);
  };

  const downloadTextFile = (filename: string, text: string, type: string) => {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const downloadReport = () => {
    downloadTextFile(
      `packing-check-${poNumber.trim() || "po"}.txt`,
      reportText,
      "text/plain;charset=utf-8",
    );
  };

  const downloadPdf = async () => {
    try {
      const { jsPDF } = await import("jspdf");
      const doc = new jsPDF({ unit: "mm", format: "a4" });
      const pageWidth = doc.internal.pageSize.getWidth();
      const pageHeight = doc.internal.pageSize.getHeight();
      const margin = 14;
      let y = margin;
      const line = (text: string, size: number, bold: boolean, gap: number) => {
        doc.setFont("helvetica", bold ? "bold" : "normal");
        doc.setFontSize(size);
        const wrapped = doc.splitTextToSize(
          text,
          pageWidth - margin * 2,
        ) as string[];
        for (const w of wrapped) {
          if (y > pageHeight - margin) {
            doc.addPage();
            y = margin;
          }
          doc.text(w, margin, y);
          y += size * 0.45 + 1.2;
        }
        y += gap;
      };
      const tableLine = (text: string) => {
        doc.setFont("courier", "normal");
        doc.setFontSize(9.5);
        if (y > pageHeight - margin) {
          doc.addPage();
          y = margin;
        }
        doc.text(text, margin, y);
        y += 5;
      };

      line("Packing List Check Report", 16, true, 2);
      line(
        `Checked: ${new Date().toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}`,
        10,
        false,
        3,
      );
      for (const h of headerLines) line(h, 11, false, 0.5);
      y += 3;
      line("Comparison (Dummy vs Final)", 12, true, 1);
      for (const t of diffTableText.split("\n")) tableLine(t);
      y += 3;
      line(`VERDICT: ${verdictHeading}`, 13, true, 1);
      for (const r of displayReasons) line(`- ${r}`, 10.5, false, 0.5);
      const notes = analysis.issues.filter((i) => !i.blocking);
      if (notes.length > 0) {
        y += 2;
        line("Warnings", 12, true, 1);
        for (const n of notes) line(`- ${n.text}`, 10.5, false, 0.5);
      }
      y += 2;
      line("Sanity checks (Dummy -> Final)", 12, true, 1);
      for (const s of analysis.sanity) {
        tableLine(
          `${s.label}: ${s.dummy == null ? "—" : s.dummy.toFixed(3)} ${s.unit} -> ${s.final == null ? "—" : s.final.toFixed(3)} ${s.unit}${s.changePct != null ? ` (${fmtPct(s.changePct)})` : ""}${s.suspicious ? " — POSSIBLE TYPING MISTAKE" : ""}`,
        );
      }
      if (fit.lines.length > 0) {
        y += 2;
        line("Container fit (typical capacity)", 12, true, 1);
        for (const l of fit.lines) line(`- ${l}`, 10.5, false, 0.5);
      }
      const detailText = activeSummaryText;
      if (detailText) {
        y += 2;
        line("Detail check (packing list file)", 12, true, 1);
        for (const l of detailText.split("\n")) line(`- ${l}`, 10.5, false, 0.5);
      }
      if (styleTableText) {
        y += 2;
        line("Per-style breakdown", 12, true, 1);
        for (const l of styleTableText.split("\n")) tableLine(l);
      }
      if (styleDiffText) {
        y += 2;
        line("Per-style differences (booking vs final workbook)", 12, true, 1);
        for (const l of styleDiffText.split("\n")) line(`- ${l}`, 10.5, false, 0.5);
      }
      if (airWarningText) {
        y += 2;
        line(`Air: ${airWarningText}`, 10.5, false, 0.5);
      }
      doc.save(`packing-check-${poNumber.trim() || "po"}.pdf`);
    } catch {
      setSaveError("Could not create the PDF. Please use “Download report (.txt)” instead.");
    }
  };

  const downloadTemplate = () => {
    downloadTextFile("packing-list-template.csv", TEMPLATE_CSV, "text/csv;charset=utf-8");
  };

  const handleUpload = async (target: "dummy" | "final", file: File) => {
    const lower = file.name.toLowerCase();
    // Version 4: a factory packing-list Excel file — uploaded as the
    // Final figures OR as the Dummy / Booking figures — gets the
    // multi-style workbook check: every style sheet is detected and
    // shown on the same per-style confirm screen. When no style sheet
    // is recognised, the single-sheet detail dialog is the fallback.
    if (lower.endsWith(".xls") || lower.endsWith(".xlsx")) {
      try {
        const current = {
          finalCartons: parseNum(fin.cartons),
          finalShipQty: parseNum(fin.shipQty),
          finalCbm: parseNum(fin.cbm),
          invoiceNo: invoiceNo || null,
          poNumber: poNumber || null,
        };
        const multi = await readMultiStyleFile(file, current, savedLayoutForFactory);
        if (multi.styles.length > 0) {
          setPendingMulti({ multi, source: `file "${file.name}"`, target });
          return;
        }
        if (target === "final") {
          const result = await readDetailFile(file, current, savedLayoutForFactory);
          setPendingDetail({ result, source: `file "${file.name}"` });
          return;
        }
        setUploadMsgs((m) => ({
          ...m,
          dummy:
            "No packing-list style sheets were recognised in this booking file — no figures were guessed. Please type the dummy figures by hand.",
        }));
        return;
      } catch {
        setUploadMsgs((m) => ({
          ...m,
          [target]: "Could not read this file. Please try a .csv, .xlsx or .xls file.",
        }));
      }
      return;
    }
    try {
      const parsed = await readFigureFile(file);
      if (parsed.filledCount === 0 && !parsed.orderQty && !parsed.poNumber) {
        setUploadMsgs((m) => ({
          ...m,
          [target]:
            "Could not find figures in this file. Please use the sample template or a file with rows like Ship qty, Cartons, CBM, Net weight, Gross weight.",
        }));
        return;
      }
      setPendingImport({ target, source: `file "${file.name}"`, parsed });
    } catch {
      setUploadMsgs((m) => ({
        ...m,
        [target]: "Could not read this file. Please try a .csv, .xlsx or .xls file.",
      }));
    }
  };

  const confirmDetail = (orderChoice: "typed" | "file") => {
    if (!pendingDetail) return;
    const { result } = pendingDetail;
    if (result.recognised) {
      // Fill the Final figures only, and record every change so it is
      // visibly highlighted with its old → new values — nothing an
      // upload does is silent.
      const notes: string[] = [];
      const highlights: Partial<
        Record<FigureKey, { old: string; next: string }>
      > = {};
      const nextFin: FigureSet = { ...fin };
      for (const def of FIELD_DEFS) {
        const raw = result.figures[def.key];
        if (raw == null) continue;
        const formatted = formatFigureValue(def, raw);
        if (formatted !== fin[def.key]) {
          highlights[def.key] = { old: fin[def.key], next: formatted };
          notes.push(
            `${def.label}: ${fin[def.key] === "" ? "blank" : fmtVal(parseNum(fin[def.key]), def.decimals)} → ${fmtVal(parseNum(formatted), def.decimals)} (from the file)`,
          );
        }
        nextFin[def.key] = formatted;
      }
      setFin(nextFin);
      setFinHighlights(highlights);
      // The typed Order qty is never overwritten by a file: it changes
      // only when the user picked the file's value in the dialog.
      if (result.orderQty) {
        const fileOrderNum = parseNum(result.orderQty);
        const fileOrderStr =
          fileOrderNum != null
            ? String(Math.round(fileOrderNum))
            : result.orderQty;
        if (fileOrderStr !== orderQty) {
          if (orderChoice === "file") {
            setOrderQty(fileOrderStr);
            setOrderHighlight({ old: orderQty, next: fileOrderStr });
            notes.push(
              `Order qty: ${orderQty === "" ? "blank" : fmtVal(parseNum(orderQty), 0)} → ${fmtVal(fileOrderNum, 0)} (file value — you chose it in the dialog)`,
            );
          } else {
            notes.push(
              `Order qty kept as you typed it: ${fmtVal(parseNum(orderQty), 0)} pcs (the file says ${fmtVal(fileOrderNum, 0)} pcs)`,
            );
          }
        }
      }
      if (result.poNumber && result.poNumber.trim() !== poNumber.trim()) {
        notes.push(
          `PO number: ${poNumber.trim() === "" ? "blank" : poNumber.trim()} → ${result.poNumber.trim()} (from the file)`,
        );
        setPoNumber(result.poNumber);
      }
      setChangeNotes(notes);
      setDetailResult(result);
      setActiveMulti(null);
      setLoadedBreakdown([]);
      setStylePrevious({});
      setSavedDetailSummary("");
      // Remember this factory's layout for next time (the confirm screen
      // is still shown on every upload) — but only when the parse passed
      // its totals check, so a failed parse never overwrites a good
      // saved layout with unstable figures. The layout stays pending
      // until a factory name is present — the effect below saves it
      // then — and the message tells the user that, so nothing is
      // silently skipped.
      let layoutNote = "";
      const totalsPassed = result.lines.some(
        (l) => l.label === "Detail row totals" && l.ok,
      );
      if (result.layout && totalsPassed) {
        setPendingLayout(result.layout);
        if (factory.trim() === "") {
          layoutNote =
            " Pick or type the factory name above and this file layout will be remembered for that factory.";
        }
      }
      setUploadMsgs((m) => ({
        ...m,
        final:
          "Final figures filled from the packing list file after the detail check. Please check the numbers above." +
          layoutNote,
      }));
    }
    setPendingDetail(null);
  };

  // ----- Version 4: multi-style confirm + batch check -------------------------
  const confirmMulti = async (
    prevMap: Record<string, string>,
    orderChoice: "typed" | "file",
  ) => {
    if (!pendingMulti) return;
    const { multi, target, batchIndex } = pendingMulti;
    const t = multi.totals;
    const totalsSet: FigureSet = {
      shipQty: t.seaQty != null ? String(Math.round(t.seaQty)) : "",
      cartons: t.cartons != null ? String(Math.round(t.cartons)) : "",
      cbm: t.cbm != null ? t.cbm.toFixed(2) : "",
      netWeight: t.netWeight != null ? String(t.netWeight) : "",
      grossWeight: t.grossWeight != null ? String(t.grossWeight) : "",
    };
    const applySet = (
      currentSet: FigureSet,
      setHighlights: (
        h: Partial<Record<FigureKey, { old: string; next: string }>>,
      ) => void,
    ): string[] => {
      const notes: string[] = [];
      const highlights: Partial<Record<FigureKey, { old: string; next: string }>> = {};
      for (const def of FIELD_DEFS) {
        const raw = totalsSet[def.key];
        if (raw === "") continue;
        const formatted = formatFigureValue(def, raw);
        if (formatted !== currentSet[def.key]) {
          highlights[def.key] = { old: currentSet[def.key], next: formatted };
          notes.push(
            `${def.label}: ${currentSet[def.key] === "" ? "blank" : fmtVal(parseNum(currentSet[def.key]), def.decimals)} → ${fmtVal(parseNum(formatted), def.decimals)} (from the file, ${multi.styles.length} style${multi.styles.length === 1 ? "" : "s"})`,
          );
        }
      }
      setHighlights(highlights);
      return notes;
    };

    if (batchIndex != null) {
      // Batch mode: save this file as its own History entry, record its
      // verdict, then move to the next file in the queue.
      const firstPo = multi.styles[0]?.result.poNumber ?? null;
      const batchPo = (firstPo ?? poNumber).trim();
      const batchFin: FigureSet = totalsSet;
      const batchAnalysis = analyze(
        batchPo,
        factory,
        orderChoice === "file" && t.orderQty != null
          ? String(t.orderQty)
          : orderQty,
        toleranceNum,
        dummy,
        batchFin,
        multi.unreadableSheets.length > 0,
        multi.styles.reduce(
          (a, s) => a + (parseNum(prevMap[s.sheetName] ?? "") ?? s.previousQty ?? 0),
          0,
        ),
        t.airQty,
      );
      let batchVerdict: Verdict = batchAnalysis.verdict;
      const hasProblems =
        multi.styles.some((s) => s.result.lines.some((l) => !l.ok)) ||
        multi.unreadableSheets.length > 0;
      // Same verdict priority as the main check (v4.1): detail
      // problems / unreadable sheets and short shipments beyond
      // tolerance hold; changed figures or an excess beyond tolerance
      // amend the booking (document errors only add "Corrected file
      // required"); document errors with matching figures hold; a
      // document-incomplete scan with no document errors holds.
      const batchExcessBeyond =
        (batchAnalysis.excessPcs != null &&
          batchAnalysis.excessPct != null &&
          batchAnalysis.excessPcs > 0 &&
          batchAnalysis.excessPct > toleranceNum) ||
        multi.styles.some((s) => {
          if (s.orderQty == null || s.seaQty == null) return false;
          const prev =
            parseNum(prevMap[s.sheetName] ?? "") ?? s.previousQty ?? 0;
          const pct =
            ((prev + s.seaQty + s.airQty - s.orderQty) / s.orderQty) * 100;
          return pct > toleranceNum;
        });
      const batchStyleShort = multi.styles.some((s) => {
        if (s.orderQty == null || s.seaQty == null) return false;
        const prev =
          parseNum(prevMap[s.sheetName] ?? "") ?? s.previousQty ?? 0;
        const pct =
          ((prev + s.seaQty + s.airQty - s.orderQty) / s.orderQty) * 100;
        return pct < 0 && Math.abs(pct) > toleranceNum;
      });
      if (hasProblems || batchAnalysis.shortBeyond || batchStyleShort) {
        batchVerdict = "hold";
      } else if (multi.docCheckNote && multi.docErrors.length === 0) {
        batchVerdict = "hold";
      } else if (batchAnalysis.verdict !== "incomplete") {
        if (batchAnalysis.anyChange || batchExcessBeyond) {
          batchVerdict = "amend";
        } else if (multi.docErrors.length > 0) {
          batchVerdict = "hold";
        } else if (batchVerdict === "hold") {
          batchVerdict = "amend";
        }
      }
      let savedId: number | null = null;
      let note = "";
      if (batchPo === "") {
        note = "No PO number found — not saved.";
      } else {
        try {
          const res = await api.saveCheck({
            poNumber: batchPo,
            factory: factory.trim(),
            buyer: buyer.trim(),
            style: style.trim(),
            invoiceNo: invoiceNo.trim(),
            container: container.trim(),
            shipmentMode,
            cutOffDate,
            tolerancePct: toleranceNum,
            orderQty:
              orderChoice === "file" && t.orderQty != null
                ? t.orderQty
                : batchAnalysis.orderQtyNum,
            dummyShipQty: parseNum(dummy.shipQty),
            dummyCartons: parseNum(dummy.cartons),
            dummyCbm: parseNum(dummy.cbm),
            dummyNetWeight: parseNum(dummy.netWeight),
            dummyGrossWeight: parseNum(dummy.grossWeight),
            finalShipQty: t.seaQty,
            finalCartons: t.cartons,
            finalCbm: t.cbm,
            finalNetWeight: t.netWeight,
            finalGrossWeight: t.grossWeight,
            verdict: batchVerdict,
            reasons: [
              `Batch check of ${pendingMulti.source}: ${multi.styles.length} style(s), verdict ${VERDICT_LABELS[batchVerdict]}.`,
            ],
            detailSummary: multi.summaryText,
            containerType,
            containerCount: parseNum(containerCount),
            previousQty: null,
            airQty: t.airQty > 0 ? t.airQty : null,
            containerGroup: containerGroup.trim(),
            inspectionDate,
            inspectionResult,
            styleBreakdown: JSON.stringify(
              multi.styles.map((s) => ({
                styleName: s.styleName,
                sheetName: s.sheetName,
                orderQty: s.orderQty,
                previousQty: parseNum(prevMap[s.sheetName] ?? "") ?? s.previousQty ?? 0,
                seaQty: s.seaQty,
                airQty: s.airQty,
                cartons: s.cartons,
                cbm: s.cbm,
                netWeight: s.netWeight,
                grossWeight: s.grossWeight,
              })),
            ),
          });
          savedId = res.id;
          void queryClient.invalidateQueries({ queryKey: ["checks"] });
        } catch {
          note = "Could not save this file's check.";
        }
      }
      setBatchResults((rs) => [
        ...rs,
        {
          name: pendingMulti.source,
          verdict: VERDICT_LABELS[batchVerdict],
          id: savedId,
          note,
        },
      ]);
      setPendingMulti(null);
      const nextIndex = batchIndex + 1;
      const nextFile = batchQueue[nextIndex];
      if (nextFile) {
        void runBatchFile(nextFile, nextIndex, batchQueue);
      } else {
        setBatchQueue([]);
      }
      return;
    }

    if (target === "final") {
      const notes = applySet(fin, setFinHighlights);
      setFin({
        shipQty: totalsSet.shipQty !== "" ? formatFigureValue(FIELD_DEFS[0] as FieldDef, totalsSet.shipQty) : fin.shipQty,
        cartons: totalsSet.cartons !== "" ? formatFigureValue(FIELD_DEFS[1] as FieldDef, totalsSet.cartons) : fin.cartons,
        cbm: totalsSet.cbm !== "" ? formatFigureValue(FIELD_DEFS[2] as FieldDef, totalsSet.cbm) : fin.cbm,
        netWeight: totalsSet.netWeight !== "" ? formatFigureValue(FIELD_DEFS[3] as FieldDef, totalsSet.netWeight) : fin.netWeight,
        grossWeight: totalsSet.grossWeight !== "" ? formatFigureValue(FIELD_DEFS[4] as FieldDef, totalsSet.grossWeight) : fin.grossWeight,
      });
      setStylePrevious(prevMap);
      setActiveMulti(multi);
      setDetailResult(null);
      setSavedDetailSummary("");
      setLoadedBreakdown([]);
      if (t.orderQty != null && orderChoice === "file") {
        const fileOrderStr = String(Math.round(t.orderQty));
        if (fileOrderStr !== orderQty) {
          setOrderQty(fileOrderStr);
          setOrderHighlight({ old: orderQty, next: fileOrderStr });
          notes.push(
            `Order qty: ${orderQty === "" ? "blank" : fmtVal(parseNum(orderQty), 0)} → ${fmtVal(t.orderQty, 0)} (file total — you chose it in the dialog)`,
          );
        }
      } else if (t.orderQty != null) {
        notes.push(
          `Order qty kept as you typed it: ${fmtVal(parseNum(orderQty), 0)} pcs (the styles' sheets total ${fmtVal(t.orderQty, 0)} pcs)`,
        );
      }
      const firstPo = multi.styles[0]?.result.poNumber ?? null;
      if (firstPo && firstPo.trim() !== poNumber.trim()) {
        notes.push(
          `PO number: ${poNumber.trim() === "" ? "blank" : poNumber.trim()} → ${firstPo.trim()} (from the file)`,
        );
        setPoNumber(firstPo);
      }
      setChangeNotes(notes);
      // Layout memory: save the first style's layout for this factory,
      // only when its totals check passed (same rule as v3/v7).
      const firstStyle = multi.styles[0];
      if (
        firstStyle &&
        firstStyle.result.layout &&
        firstStyle.result.lines.some((l) => l.label === "Detail row totals" && l.ok)
      ) {
        setPendingLayout(firstStyle.result.layout);
      }
      setUploadMsgs((m) => ({
        ...m,
        final: `Final figures filled from the packing list file (${multi.styles.length} style${multi.styles.length === 1 ? "" : "s"} checked). Please check the numbers above.`,
      }));
    } else {
      const notes = applySet(dummy, setDummyHighlights);
      setDummy({
        shipQty: totalsSet.shipQty !== "" ? formatFigureValue(FIELD_DEFS[0] as FieldDef, totalsSet.shipQty) : dummy.shipQty,
        cartons: totalsSet.cartons !== "" ? formatFigureValue(FIELD_DEFS[1] as FieldDef, totalsSet.cartons) : dummy.cartons,
        cbm: totalsSet.cbm !== "" ? formatFigureValue(FIELD_DEFS[2] as FieldDef, totalsSet.cbm) : dummy.cbm,
        netWeight: totalsSet.netWeight !== "" ? formatFigureValue(FIELD_DEFS[3] as FieldDef, totalsSet.netWeight) : dummy.netWeight,
        grossWeight: totalsSet.grossWeight !== "" ? formatFigureValue(FIELD_DEFS[4] as FieldDef, totalsSet.grossWeight) : dummy.grossWeight,
      });
      setDummyMulti(multi);
      setChangeNotes(notes);
      setUploadMsgs((m) => ({
        ...m,
        dummy: `Dummy / Booking figures filled from the booking workbook (${multi.styles.length} style${multi.styles.length === 1 ? "" : "s"} checked). Please check the numbers above.`,
      }));
    }
    setPendingMulti(null);
  };

  const runBatchFile = async (file: File, index: number, list: File[]) => {
    try {
      const multi = await readMultiStyleFile(
        file,
        {
          finalCartons: parseNum(fin.cartons),
          finalShipQty: parseNum(fin.shipQty),
          finalCbm: parseNum(fin.cbm),
          invoiceNo: invoiceNo || null,
          poNumber: poNumber || null,
        },
        savedLayoutForFactory,
      );
      if (multi.styles.length === 0) {
        setBatchResults((rs) => [
          ...rs,
          {
            name: `file "${file.name}"`,
            verdict: "Not recognised",
            id: null,
            note: "No packing-list style sheets recognised — not saved.",
          },
        ]);
        const nextFile = list[index + 1];
        if (nextFile) void runBatchFile(nextFile, index + 1, list);
        else setBatchQueue([]);
        return;
      }
      setPendingMulti({
        multi,
        source: `file "${file.name}"`,
        target: "final",
        batchIndex: index,
      });
    } catch {
      setBatchResults((rs) => [
        ...rs,
        {
          name: `file "${file.name}"`,
          verdict: "Could not read",
          id: null,
          note: "The file could not be read — not saved.",
        },
      ]);
      const nextFile = list[index + 1];
      if (nextFile) void runBatchFile(nextFile, index + 1, list);
      else setBatchQueue([]);
    }
  };

  const handleBatchFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files).slice(0, 5);
    setBatchResults([]);
    setBatchQueue(list);
    const first = list[0];
    if (first) void runBatchFile(first, 0, list);
  };

  const cancelPendingMulti = () => {
    if (pendingMulti?.batchIndex != null) {
      const idx = pendingMulti.batchIndex;
      setBatchResults((rs) => [
        ...rs,
        {
          name: pendingMulti.source,
          verdict: "Skipped",
          id: null,
          note: "Cancelled at the confirm screen — not saved.",
        },
      ]);
      setPendingMulti(null);
      const nextFile = batchQueue[idx + 1];
      if (nextFile) void runBatchFile(nextFile, idx + 1, batchQueue);
      else setBatchQueue([]);
      return;
    }
    setPendingMulti(null);
  };

  const handlePasteRead = () => {
    if (pasteText.trim() === "") {
      setPasteMsg("Paste the figures first, then tap “Read pasted figures”.");
      return;
    }
    const parsed = parsePastedText(pasteText);
    if (parsed.filledCount === 0 && !parsed.orderQty && !parsed.poNumber) {
      setPasteMsg(
        "Could not find figures in the pasted text. Use one line per figure, like “Ship qty: 86,450”.",
      );
      return;
    }
    setPasteMsg(null);
    setPendingImport({ target: pasteTarget, source: "pasted text", parsed });
  };

  const confirmImport = () => {
    if (!pendingImport) return;
    const { target, parsed } = pendingImport;
    const current = target === "dummy" ? dummy : fin;
    const notes: string[] = [];
    const highlights: Partial<
      Record<FigureKey, { old: string; next: string }>
    > = {};
    const nextSet: FigureSet = { ...current };
    for (const def of FIELD_DEFS) {
      const raw = parsed.figures[def.key];
      if (raw == null) continue;
      const formatted = formatFigureValue(def, raw);
      if (formatted !== current[def.key]) {
        highlights[def.key] = { old: current[def.key], next: formatted };
        notes.push(
          `${def.label}: ${current[def.key] === "" ? "blank" : fmtVal(parseNum(current[def.key]), def.decimals)} → ${fmtVal(parseNum(formatted), def.decimals)} (from ${pendingImport.source})`,
        );
      }
      nextSet[def.key] = formatted;
    }
    if (target === "dummy") {
      setDummy(nextSet);
      setDummyHighlights(highlights);
    } else {
      setFin(nextSet);
      setFinHighlights(highlights);
    }
    if (parsed.orderQty && parsed.orderQty !== orderQty) {
      notes.push(
        `Order qty: ${orderQty === "" ? "blank" : fmtVal(parseNum(orderQty), 0)} → ${fmtVal(parseNum(parsed.orderQty), 0)} (from ${pendingImport.source})`,
      );
      setOrderQty(parsed.orderQty);
      setOrderHighlight({ old: orderQty, next: parsed.orderQty });
    }
    if (parsed.poNumber && parsed.poNumber.trim() !== poNumber.trim()) {
      notes.push(
        `PO number: ${poNumber.trim() === "" ? "blank" : poNumber.trim()} → ${parsed.poNumber.trim()} (from ${pendingImport.source})`,
      );
      setPoNumber(parsed.poNumber);
    }
    if (parsed.factory && parsed.factory.trim() !== factory.trim()) {
      notes.push(
        `Factory: ${factory.trim() === "" ? "blank" : factory.trim()} → ${parsed.factory.trim()} (from ${pendingImport.source})`,
      );
      setFactory(parsed.factory);
    }
    setChangeNotes(notes);
    setUploadMsgs((m) => ({
      ...m,
      [target]: `Filled ${parsed.filledCount} figure(s) from ${pendingImport.source}. Please check the numbers above.`,
    }));
    setPendingImport(null);
  };

  const handleNew = () => {
    setPoNumber("");
    setFactory("Ahsan Composite");
    setBuyer("Payperwear");
    setStyle("");
    setInvoiceNo("");
    setContainer("");
    setContainerType("");
    setContainerCount("");
    setShipmentMode("Sea");
    setCutOffDate("");
    setOrderQty("");
    setTolerancePct("0");
    setDummy(EMPTY_SET);
    setFin(EMPTY_SET);
    setFinHighlights({});
    setDummyHighlights({});
    setOrderHighlight(null);
    setChangeNotes([]);
    setLayoutNotice(null);
    setDetailResult(null);
    setActiveMulti(null);
    setDummyMulti(null);
    setStylePrevious({});
    setPreviousQty("0");
    setAirQty("");
    setContainerGroup("");
    setInspectionDate("");
    setInspectionResult("not_yet");
    setLoadedBreakdown([]);
    setVersionCompare([]);
    setBatchResults([]);
    setSavedDetailSummary("");
    setPendingDetail(null);
    setPendingMulti(null);
    setPendingImport(null);
    setPendingLayout(null);
    setLoadedId(null);
    setEmailAEdited(false);
    setEmailBEdited(false);
    setSaveMsg(null);
    setSaveError(null);
    setUploadMsgs({ dummy: null, final: null });
    setPasteText("");
    setPasteMsg(null);
    setView("check");
    setWizardStep(1);
    setMaxStep(1);
    try {
      window.localStorage.removeItem(DRAFT_KEY);
    } catch {
      // ignore
    }
  };

  const handleSample = () => {
    setPoNumber(SAMPLE.poNumber);
    setFactory(SAMPLE.factory);
    setInvoiceNo(SAMPLE.invoiceNo);
    setOrderQty(SAMPLE.orderQty);
    setDummy(SAMPLE.dummy);
    setFin(SAMPLE.final);
    setLoadedId(null);
    setEmailAEdited(false);
    setEmailBEdited(false);
    setSaveMsg(null);
    setSaveError(null);
    // Document-scan state is per file: loading the sample starts a new
    // check, so every flag, sheet name and detail result from a
    // previously uploaded file is cleared — nothing from an earlier
    // file may leak into this check's dialog, verdict, drafts or PDF.
    setDetailResult(null);
    setActiveMulti(null);
    setDummyMulti(null);
    setStylePrevious({});
    setPreviousQty("0");
    setAirQty("");
    setLoadedBreakdown([]);
    setVersionCompare([]);
    setSavedDetailSummary("");
    setPendingDetail(null);
    setPendingMulti(null);
    setPendingImport(null);
    setPendingLayout(null);
    setFinHighlights({});
    setDummyHighlights({});
    setOrderHighlight(null);
    setChangeNotes([]);
    setLayoutNotice(null);
    setUploadMsgs({ dummy: null, final: null });
  };

  // ----- Version 4: backup export / import -----------------------------------
  const handleExportBackup = async () => {
    try {
      const data = await api.exportBackup({});
      const payload = {
        app: "packing-list-checker",
        version: 4,
        exportedAt: data.exportedAt,
        checks: JSON.parse(data.checksJson) as unknown,
        settings: JSON.parse(data.settingsJson) as unknown,
        layouts: JSON.parse(data.layoutsJson) as unknown,
      };
      downloadTextFile(
        `packing-list-checker-backup-${data.exportedAt.slice(0, 10)}.json`,
        JSON.stringify(payload, null, 2),
        "application/json;charset=utf-8",
      );
      await api.saveLastBackup({ date: data.exportedAt });
      void queryClient.invalidateQueries({ queryKey: ["v4Settings"] });
      setBackupMsg(
        `Backup exported: ${data.checkCount} check(s), ${data.layoutCount} layout(s), settings and signature.`,
      );
    } catch {
      setBackupMsg("Could not export the backup. Please try again.");
    }
  };

  const handleBackupFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        exportedAt?: string;
        checks?: unknown[];
        settings?: unknown[];
        layouts?: unknown[];
      };
      if (!Array.isArray(parsed.checks)) {
        setBackupMsg("That file is not a Packing List Checker backup.");
        return;
      }
      setPendingBackupImport({
        checksJson: JSON.stringify(parsed.checks),
        settingsJson: JSON.stringify(parsed.settings ?? []),
        layoutsJson: JSON.stringify(parsed.layouts ?? []),
        checkCount: parsed.checks.length,
        layoutCount: Array.isArray(parsed.layouts) ? parsed.layouts.length : 0,
        exportedAt: parsed.exportedAt ?? "",
      });
    } catch {
      setBackupMsg("Could not read that backup file.");
    }
  };

  const handleImportBackup = async () => {
    if (!pendingBackupImport) return;
    try {
      const res = await api.importBackup({
        checksJson: pendingBackupImport.checksJson,
        settingsJson: pendingBackupImport.settingsJson,
        layoutsJson: pendingBackupImport.layoutsJson,
      });
      setBackupMsg(
        `Backup restored: ${res.restoredChecks} check(s), ${res.restoredSettings} setting(s), ${res.restoredLayouts} layout(s). Checks already in History were skipped.`,
      );
      void queryClient.invalidateQueries({ queryKey: ["checks"] });
      void queryClient.invalidateQueries({ queryKey: ["appSettings"] });
      void queryClient.invalidateQueries({ queryKey: ["factoryLayouts"] });
      void queryClient.invalidateQueries({ queryKey: ["signature"] });
      void queryClient.invalidateQueries({ queryKey: ["v4Settings"] });
    } catch {
      setBackupMsg("Could not restore that backup. Please try again.");
    }
    setPendingBackupImport(null);
  };

  const filteredHistory = useMemo(() => {
    const all = history.data?.checks ?? [];
    const q = historySearch.trim().toLowerCase();
    return all.filter((c) => {
      if (historyVerdict !== "all" && c.verdict !== historyVerdict) return false;
      if (historyGroup !== "all" && (c.containerGroup || "") !== historyGroup) {
        return false;
      }
      if (q && !c.poNumber.toLowerCase().includes(q) && !c.factory.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [history.data, historySearch, historyVerdict, historyGroup]);

  const historyGroups = useMemo(() => {
    const set = new Set<string>();
    for (const c of history.data?.checks ?? []) {
      if (c.containerGroup) set.add(c.containerGroup);
    }
    return [...set].sort();
  }, [history.data]);

  // Group view totals + container fit on the group total.
  const groupTotals = useMemo(() => {
    if (historyGroup === "all") return null;
    const rows = filteredHistory;
    const sum = (pick: (c: HistoryItem) => number | null) =>
      rows.reduce((a, c) => a + (pick(c) ?? 0), 0);
    return {
      count: rows.length,
      pcs: sum((c) => c.finalShipQty),
      cartons: sum((c) => c.finalCartons),
      cbm: Math.round(sum((c) => c.finalCbm) * 100) / 100,
      net: Math.round(sum((c) => c.finalNetWeight) * 100) / 100,
      gross: Math.round(sum((c) => c.finalGrossWeight) * 100) / 100,
    };
  }, [historyGroup, filteredHistory]);
  const groupFit = useMemo(() => {
    if (!groupTotals) return null;
    return containerFit(
      groupFitType,
      parseNum(groupFitCount),
      groupTotals.cbm,
      groupTotals.gross,
      null,
      capacities,
    );
  }, [groupTotals, groupFitType, groupFitCount, capacities]);

  const exportHistoryExcel = async () => {
    try {
      const XLSX = await import("xlsx");
      const rows = filteredHistory.map((c) => ({
        PO: c.poNumber,
        Factory: c.factory,
        Date: new Date(c.createdAt).toLocaleString("en-GB"),
        Verdict: VERDICT_LABELS[c.verdict],
        Status: STATUS_OPTIONS.find((s) => s.value === c.status)?.label ?? c.status,
        Version: c.version,
      }));
      const ws = XLSX.utils.json_to_sheet(rows);
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Checks");
      XLSX.writeFile(wb, "packing-list-history.xlsx");
      setExportMsg(`Exported ${rows.length} check(s) to Excel.`);
    } catch {
      setExportMsg("Could not export. Please try again.");
    }
  };

  const exportWeeklySummary = async () => {
    try {
      const XLSX = await import("xlsx");
      const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
      const rows = (history.data?.checks ?? [])
        .filter((c) => new Date(c.createdAt).getTime() >= weekAgo)
        .map((c) => ({
          PO: c.poNumber,
          Factory: c.factory,
          Verdict: VERDICT_LABELS[c.verdict],
          Status:
            STATUS_OPTIONS.find((s) => s.value === c.status)?.label ?? c.status,
          "Cut-off": c.cutOffDate || "—",
          Date: new Date(c.createdAt).toLocaleDateString("en-GB"),
        }));
      const ws = XLSX.utils.json_to_sheet(
        rows.length > 0
          ? rows
          : [{ PO: "", Factory: "", Verdict: "", Status: "", "Cut-off": "", Date: "" }],
      );
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, "Weekly summary");
      XLSX.writeFile(wb, "packing-list-weekly-summary.xlsx");
      setExportMsg(`Weekly summary exported (${rows.length} check(s) from the last 7 days).`);
    } catch {
      setExportMsg("Could not export the weekly summary. Please try again.");
    }
  };

  const chaseDraftFor = (item: HistoryItem): string => {
    const name = signatureName(signature);
    const sign = name ? `\nBest regards\n${name}` : "\nBest regards";
    return [
      `Hello, a gentle follow-up on PO ${item.poNumber}${item.factory ? ` (${item.factory})` : ""}.`,
      "The packing list check was sent earlier and we are still waiting for confirmation. Please confirm the booking amendment to the final figures and the buyer approval, so the shipment can proceed to handover. Thank you.",
      sign,
    ].join("\n");
  };

  const verdictStyle = (
    v: Verdict,
  ): { border: string; bg: string; ink: string; tile: string } => {
    switch (v) {
      case "ok":
        return {
          border: "var(--ok-border)",
          bg: "var(--ok-bg)",
          ink: "var(--ok)",
          tile: "var(--ok)",
        };
      case "tolerance":
      case "amend":
        return {
          border: "var(--warn-border)",
          bg: "var(--warn-bg)",
          ink: "var(--warn-ink)",
          tile: "var(--amber-tile)",
        };
      case "incomplete":
        return {
          border: "var(--border)",
          bg: "var(--surface-alt)",
          ink: "var(--dim)",
          tile: "var(--muted)",
        };
      default:
        return {
          border: "var(--danger-border)",
          bg: "var(--danger-bg)",
          ink: "var(--danger)",
          tile: "var(--danger)",
        };
    }
  };
  // Colour honesty: the verdict card is green only when the verdict is
  // OK and there is no warning or problem anywhere below it. Any
  // warning — sanity, detail, document or non-blocking issue — takes
  // the green fill away.
  const warningCount =
    detailWarnings.length +
    analysis.sanityWarnings.length +
    analysis.issues.filter((i) => !i.blocking).length;
  const vs =
    effective.verdict === "ok" && warningCount > 0
      ? verdictStyle("tolerance")
      : verdictStyle(effective.verdict);
  const factoryIsListed = FACTORIES.includes(factory);

  const displayReasons = effective.reasons;

  const verdictHeading =
    effective.verdict === "hold" && effective.shortHeading
      ? `Short shipment — buyer confirmation required for the balance of ${fmtVal(analysis.shortBalance, 0)} pcs before handover`
      : VERDICT_LABELS[effective.verdict];

  const inputCls =
    "num mt-1.5 min-h-[48px] w-full rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-3.5 py-3 text-base font-semibold text-[var(--text)]";
  const textInputCls =
    "mt-1.5 min-h-[48px] w-full rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-3.5 py-3 text-base font-semibold text-[var(--text)]";

  const stepBadge = (n: number) => (
    <span
      aria-hidden="true"
      className="mr-2.5 inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[9px] align-middle text-sm font-bold text-[var(--accent)]"
            style={{ backgroundColor: "var(--accent-tint)" }}
    >
      {n}
    </span>
  );

  // ----- phone step wizard --------------------------------------------------
  const figuresFilled = FIELD_DEFS.every(
    (d) => dummy[d.key].trim() !== "" && fin[d.key].trim() !== "",
  );
  const wizardDone = [
    poNumber.trim() !== "" && factory.trim() !== "" && orderQty.trim() !== "",
    FIELD_DEFS.every((d) => dummy[d.key].trim() !== ""),
    FIELD_DEFS.every((d) => fin[d.key].trim() !== ""),
    detailResult != null || savedDetailSummary !== "",
    figuresFilled,
    loadedId != null,
  ];
  const goStep = (n: number) => {
    const next = Math.min(6, Math.max(1, n));
    setWizardStep(next);
    setMaxStep((m) => Math.max(m, next));
    window.scrollTo({ top: 0 });
  };
  const canGoStep = (n: number) =>
    n <= maxStep || wizardDone.slice(0, n - 1).every(Boolean);
  // Below 768px only the current wizard step is shown; on desktop and in
  // print every step is visible (.step-hidden-mobile in theme.css).
  const stepCls = (n: number) => (wizardStep === n ? "" : "step-hidden-mobile");
  const avatarInitial = (
    signature.trim().split("\n")[0]?.trim().charAt(0) ||
    buyer.trim().charAt(0) ||
    "P"
  ).toUpperCase();

  // ----- dashboard data (real saved checks only) ----------------------------
  const allChecks = history.data?.checks ?? [];
  const dashStats = {
    total: allChecks.length,
    ok: allChecks.filter((c) => c.verdict === "ok").length,
    amend: allChecks.filter((c) => c.verdict === "amend").length,
    hold: allChecks.filter((c) => c.verdict === "hold").length,
    factories: new Set(allChecks.map((c) => c.factory).filter(Boolean)).size,
  };
  const recentChecks = allChecks.slice(0, 5);
  const statusLabel = (s: CheckStatus) =>
    STATUS_OPTIONS.find((o) => o.value === s)?.label ?? s;

  const navItems = [
    { key: "check", label: "Checker", Icon: LayoutDashboard },
    { key: "history", label: "My checks", Icon: HistoryIcon },
    { key: "settings", label: "Settings", Icon: SettingsIcon },
  ] as const;

  const themeControl = (compact: boolean) => (
    <div
      role="radiogroup"
      aria-label="Theme"
      className="inline-flex items-center overflow-hidden rounded-full border border-[var(--border)] bg-[var(--surface-alt)] p-0.5"
    >
      {(
        [
          { v: "light", label: "Light", Icon: Sun },
          { v: "dark", label: "Dark", Icon: Moon },
          { v: "system", label: "System", Icon: Monitor },
        ] as { v: ThemeChoice; label: string; Icon: typeof Sun }[]
      ).map(({ v, label, Icon }) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={theme === v}
          aria-label={`${label} theme`}
          onClick={() => setTheme(v)}
          className={`flex min-h-[44px] items-center justify-center gap-1.5 rounded-full font-semibold ${
            compact ? "px-2.5 text-[11px]" : "flex-1 px-3 text-[13px]"
          }`}
          style={{
            backgroundColor: theme === v ? "var(--accent)" : "transparent",
            color: theme === v ? "var(--accent-ink)" : "var(--dim)",
          }}
        >
          <Icon size={15} aria-hidden="true" />
          {compact ? null : label}
        </button>
      ))}
    </div>
  );

  const verdictBadge = (item: HistoryItem) => (
    <span
      className="rounded-full px-2.5 py-1 text-xs font-bold"
      style={{
        color:
          item.verdict === "ok"
            ? "var(--ok)"
            : item.verdict === "tolerance"
              ? "var(--warn-ink)"
              : item.verdict === "incomplete"
                ? "var(--dim)"
                : "var(--danger)",
        backgroundColor:
          item.verdict === "ok"
            ? "var(--ok-bg)"
            : item.verdict === "tolerance"
              ? "var(--warn-bg)"
              : item.verdict === "incomplete"
                ? "var(--surface-alt)"
                : "var(--danger-bg)",
      }}
    >
      {VERDICT_BADGES[item.verdict]}
    </span>
  );
  return (
    <div className="min-h-screen bg-[var(--bg)] md:flex">
      <SafeAreaTopScrim backgroundColor="var(--surface)" />
      {/* Sidebar — desktop app shell */}
      <aside className="no-print sticky top-0 z-40 hidden h-screen w-[248px] shrink-0 flex-col border-r border-[var(--border)] bg-[var(--surface)] md:flex">
        <div className="flex items-center gap-2.5 px-4 pb-1 pt-5">
          <span
            aria-hidden="true"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] text-white shadow-[var(--shadow-primary)]"
            style={{ backgroundImage: "var(--primary-gradient)" }}
          >
            <ClipboardCheck size={20} />
          </span>
          <div className="min-w-0">
            <p className="font-display truncate text-[15px] font-bold leading-tight text-[var(--text)]">
              Packing List Checker
            </p>
            <p className="text-xs text-[var(--dim)]">Shipment verification</p>
          </div>
        </div>
        <div className="px-3 pt-4">
          <button
            type="button"
            onClick={handleNew}
            className="btn-teal flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[10px] px-3 py-2 text-sm font-bold"
          >
            <Plus size={18} aria-hidden="true" />
            New check
          </button>
        </div>
        <nav aria-label="Main" className="mt-4 flex flex-col gap-1 px-3">
          {navItems.map(({ key, label, Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => setView(key)}
              aria-current={view === key ? "page" : undefined}
              className={`nav-item flex min-h-[44px] items-center gap-2.5 rounded-[10px] px-3 py-2 text-left text-sm font-semibold ${
                view === key ? "nav-item-active" : ""
              }`}
            >
              <Icon size={18} aria-hidden="true" />
              <span className="flex-1">{label}</span>
              {key === "history" && dashStats.total > 0 ? (
                <span className="num rounded-full bg-[var(--surface-alt)] px-2 py-0.5 text-xs font-bold text-[var(--dim)]">
                  {dashStats.total}
                </span>
              ) : null}
            </button>
          ))}
        </nav>
        <div className="mt-auto px-4 pb-5">
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[var(--muted)]">
            Theme
          </p>
          {themeControl(false)}
          <div className="mt-4 flex items-center gap-2.5 border-t border-[var(--hairline)] pt-4">
            <span
              aria-hidden="true"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold text-[var(--accent)]"
              style={{ backgroundColor: "var(--accent-tint)" }}
            >
              {avatarInitial}
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-[var(--text)]">
                {signature.trim().split("\n")[0]?.trim() || "No signature saved"}
              </p>
              <p className="truncate text-xs text-[var(--dim)]">
                Buyer · {buyer.trim() || "Payperwear"}
              </p>
            </div>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
      {/* Top bar — mobile: brand, theme, tab navigation */}
      <header
        className="no-print sticky top-0 z-40 border-b border-[var(--border)] backdrop-blur-md md:hidden"
        style={{ backgroundColor: "var(--header-bg)" }}
      >
        <div className="flex items-center gap-2.5 px-3 py-2.5">
          <span
            aria-hidden="true"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] text-white shadow-[var(--shadow-primary)]"
            style={{ backgroundImage: "var(--primary-gradient)" }}
          >
            <ClipboardCheck size={18} />
          </span>
          <div className="min-w-0 flex-1">
            <p
              className="font-display truncate text-[16px] font-bold leading-tight"
              style={{ color: "var(--header-text)" }}
            >
              Packing List Checker
            </p>
            <p
              className="truncate text-[13px] font-medium"
              style={{ color: "var(--header-dim)" }}
            >
              PO {poNumber.trim() || "—"} • {factory.trim() || "No factory"}
            </p>
          </div>
          {themeControl(true)}
        </div>
        <nav aria-label="Main" className="flex gap-1 px-3 pb-2">
          {navItems.map(({ key, label, Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => setView(key)}
              aria-current={view === key ? "page" : undefined}
              className={`nav-item flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-[10px] px-2 py-2 text-[13px] font-semibold ${
                view === key ? "nav-item-active" : ""
              }`}
            >
              <Icon size={16} aria-hidden="true" />
              {label}
            </button>
          ))}
        </nav>
      </header>
      {/* Context bar — desktop: current shipment + primary actions */}
      <div
        className="no-print sticky top-0 z-40 hidden border-b border-[var(--border)] backdrop-blur-md md:block"
        style={{ backgroundColor: "var(--header-bg)" }}
      >
        <div className="mx-auto flex w-full max-w-6xl items-center gap-3 px-6 py-3">
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-bold text-[var(--text)]">
              {view === "history"
                ? "My checks"
                : view === "settings"
                  ? "Settings"
                  : `PO ${poNumber.trim() || "—"} • ${factory.trim() || "No factory"}`}
            </p>
            <p className="truncate text-[13px] text-[var(--dim)]">
              {view === "history"
                ? "Saved checks, statuses and exports"
                : view === "settings"
                  ? "Factory layouts and container capacities"
                  : "Dummy / booking figures vs the final packing list"}
            </p>
          </div>
          <span
            className="inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[13px] font-semibold text-[var(--text)]"
            aria-label={`Buyer: ${buyer.trim() || "Payperwear"}`}
          >
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: "var(--teal)" }}
            />
            {buyer.trim() || "Payperwear"}
          </span>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="btn-primary min-h-[44px] whitespace-nowrap rounded-[10px] px-3 py-2 text-sm font-bold disabled:opacity-60"
          >
            {saving ? "Saving…" : "Save check"}
          </button>
          <button
            type="button"
            onClick={() => void downloadPdf()}
            className="btn-secondary min-h-[44px] whitespace-nowrap rounded-[10px] px-3 py-2 text-sm font-semibold"
          >
            Download report (PDF)
          </button>
        </div>
      </div>
      <main className="mx-auto w-full max-w-3xl flex-1 px-3 pb-28 sm:px-4 md:max-w-6xl md:px-6 md:pb-10">
        {view === "check" ? (
        <>
        {/* Dashboard — welcome, real saved-check statistics, recent checks.
            On phones it belongs to step 1 of the wizard; on desktop it
            always heads the checker. */}
        <div className={`no-print mt-5 ${stepCls(1)}`}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div className="min-w-0">
              <h2 className="font-display text-2xl font-bold text-[var(--text)]">
                Check a shipment
              </h2>
              <p className="mt-1 max-w-2xl text-[15px] text-[var(--dim)]">
                Type the dummy (booking) figures and the final packing list
                figures — or upload the factory file. The check runs as you
                type, and your typing is autosaved on this device.
              </p>
            </div>
            <button
              type="button"
              onClick={handleNew}
              className="btn-teal flex min-h-[48px] shrink-0 items-center justify-center gap-2 rounded-[10px] px-4 py-2.5 text-[15px] font-bold"
            >
              <Plus size={18} aria-hidden="true" />
              New check
            </button>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 lg:grid-cols-5">
            {(
              [
                { label: "Total checks", value: dashStats.total, Icon: ClipboardList, ink: "var(--accent)", tint: "var(--accent-tint)" },
                { label: "OK to proceed", value: dashStats.ok, Icon: CheckCircle2, ink: "var(--ok)", tint: "var(--ok-bg)" },
                { label: "Amend booking", value: dashStats.amend, Icon: PencilLine, ink: "var(--warn-ink)", tint: "var(--warn-bg)" },
                { label: "On hold", value: dashStats.hold, Icon: OctagonAlert, ink: "var(--danger)", tint: "var(--danger-bg)" },
                { label: "Factories checked", value: dashStats.factories, Icon: Building2, ink: "var(--teal)", tint: "var(--teal-tint)" },
              ] as const
            ).map(({ label, value, Icon, ink, tint }) => (
              <div
                key={label}
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3.5 shadow-[var(--shadow)]"
              >
                <span
                  aria-hidden="true"
                  className="flex h-8 w-8 items-center justify-center rounded-lg"
                  style={{ backgroundColor: tint, color: ink }}
                >
                  <Icon size={17} />
                </span>
                <p className="num mt-2.5 text-[22px] font-bold leading-none text-[var(--text)]">
                  {history.isPending ? "—" : value}
                </p>
                <p className="mt-1 text-[13px] font-medium text-[var(--dim)]">
                  {label}
                </p>
              </div>
            ))}
          </div>

          <section
            aria-label="Recent checks"
            className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[var(--shadow)] sm:p-5"
          >
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-display text-base font-bold text-[var(--text)]">
                Recent checks
              </h3>
              <button
                type="button"
                onClick={() => setView("history")}
                className="min-h-[44px] rounded-lg px-2 py-1 text-sm font-semibold text-[var(--accent)]"
              >
                View all
              </button>
            </div>
            {history.isPending ? (
              <p className="mt-2 text-sm text-[var(--dim)]">
                Loading saved checks…
              </p>
            ) : history.error ? (
              <p className="mt-2 text-sm" style={{ color: "var(--danger)" }}>
                Could not load your saved checks. Please reload the page.
              </p>
            ) : recentChecks.length === 0 ? (
              <div className="mt-2 flex flex-col items-start gap-2 py-2">
                <span
                  aria-hidden="true"
                  className="flex h-10 w-10 items-center justify-center rounded-[10px] text-[var(--accent)]"
                  style={{ backgroundColor: "var(--accent-tint)" }}
                >
                  <ClipboardList size={19} />
                </span>
                <p className="text-[15px] font-semibold text-[var(--text)]">
                  No saved checks yet
                </p>
                <p className="max-w-md text-sm text-[var(--dim)]">
                  Finish a check below and tap “Save this check” — it will
                  appear here and in My checks.
                </p>
                <button
                  type="button"
                  onClick={() => goStep(1)}
                  className="btn-primary mt-1 min-h-[44px] rounded-[10px] px-4 py-2 text-sm font-bold"
                >
                  Start a check
                </button>
              </div>
            ) : (
              <ul className="mt-1 divide-y divide-[var(--hairline)]">
                {recentChecks.map((item) => (
                  <li key={item.id}>
                    <button
                      type="button"
                      onClick={() => loadMutation.mutate(item.id)}
                      aria-label={`Open check for PO ${item.poNumber}`}
                      className="flex min-h-[52px] w-full items-center gap-3 rounded-lg px-1 py-2 text-left"
                    >
                      <span
                        aria-hidden="true"
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-[var(--accent)]"
                        style={{ backgroundColor: "var(--accent-tint)" }}
                      >
                        <FileText size={17} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-semibold text-[var(--text)]">
                          PO {item.poNumber}
                          {item.factory ? (
                            <span className="font-normal text-[var(--dim)]">
                              {" "}· {item.factory}
                            </span>
                          ) : null}
                        </span>
                        <span className="block text-[13px] text-[var(--dim)]">
                          {new Date(item.createdAt).toLocaleDateString("en-GB", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}
                          {" "}· {statusLabel(item.status)}
                          {item.version > 1 ? ` · v${item.version}` : ""}
                        </span>
                      </span>
                      {verdictBadge(item)}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <div className="no-print mt-4 md:hidden">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm font-semibold text-[var(--accent)]">
              Step {wizardStep} of 6 — {WIZARD_STEPS[wizardStep - 1]?.en} ·{" "}
              {WIZARD_STEPS[wizardStep - 1]?.bn}
            </p>
            <p className="num text-sm font-semibold text-[var(--dim)]">
              {Math.round((wizardStep / 6) * 100)}% complete
            </p>
          </div>
          <div
            className="mt-2 h-[6px] overflow-hidden rounded-full"
            style={{ backgroundColor: "var(--hairline)" }}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={6}
            aria-valuenow={wizardStep}
            aria-label="Check progress"
          >
            <div
              aria-hidden="true"
              className="h-full rounded-full transition-all"
              style={{
                width: `${(wizardStep / 6) * 100}%`,
                backgroundImage: "var(--primary-gradient)",
              }}
            />
          </div>
          <ol className="mt-1 flex items-center justify-between px-1" aria-label="Steps">
            {WIZARD_STEPS.map((s, i) => {
              const n = i + 1;
              const done = wizardDone[i] ?? false;
              const current = n === wizardStep;
              return (
                <li key={s.en}>
                  <button
                    type="button"
                    disabled={!canGoStep(n)}
                    onClick={() => goStep(n)}
                    aria-current={current ? "step" : undefined}
                    aria-label={`Step ${n}: ${s.en}`}
                    className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-full disabled:opacity-50"
                  >
                    <span
                      aria-hidden="true"
                      className="flex items-center justify-center rounded-full text-[11px] font-extrabold"
                      style={{
                        width: current ? 26 : 14,
                        height: current ? 26 : 14,
                        backgroundColor: done
                          ? "var(--ok)"
                          : current
                            ? "var(--accent)"
                            : "var(--surface)",
                        border: current || done
                          ? "none"
                          : "2px solid var(--border)",
                        color: "#ffffff",
                      }}
                    >
                      {current ? n : done ? "✓" : ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>

        <div className="mt-5 md:grid md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] md:items-start md:gap-5">
          <div className="flex min-w-0 flex-col">
        {/* Order details */}
        <section className={`rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] ${stepCls(1)}`}>
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            {stepBadge(1)}
            Order details
          </h2>
          <p className="text-sm text-[var(--dim)]">অর্ডারের তথ্য</p>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <BiLabel htmlFor="po-number" en="PO number" bn="পিও নম্বর" />
              <input
                {...FIELDS.saveCheck.poNumber}
                id="po-number"
                type="text"
                value={poNumber}
                onChange={(e) => setPoNumber(e.target.value)}
                placeholder="e.g. 2026-479"
                className={textInputCls}
              />
            </div>
            <div>
              <BiLabel htmlFor="factory" en="Factory" bn="কারখানা" />
              <select
                id="factory"
                value={factoryIsListed && factory !== "Other" ? factory : "Other"}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v === "Other") {
                    if (factoryIsListed) setFactory("");
                  } else {
                    setFactory(v);
                  }
                }}
                className={textInputCls}
              >
                {FACTORIES.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
              {!factoryIsListed || factory === "Other" ? (
                <input
                  {...FIELDS.saveFactoryLayout.factory}
                  id="factory-other"
                  type="text"
                  value={factory === "Other" ? "" : factory}
                  onChange={(e) => setFactory(e.target.value)}
                  placeholder="Type the factory name"
                  aria-label="Other factory name"
                  className={`${textInputCls} mt-2`}
                />
              ) : null}
            </div>
            <div>
              <BiLabel htmlFor="buyer" en="Buyer" bn="ক্রেতা" />
              <input
                {...FIELDS.saveCheck.buyer}
                id="buyer"
                type="text"
                value={buyer}
                onChange={(e) => {
                  const v = e.target.value;
                  setBuyer(v);
                  // Restore this buyer's saved tolerance % (default 0).
                  const saved = buyerTolerances[v.trim()];
                  setTolerancePct(saved != null ? String(saved) : "0");
                }}
                placeholder="Payperwear"
                className={textInputCls}
              />
            </div>
            <div>
              <BiLabel htmlFor="order-qty" en="Order qty (pcs)" bn="অর্ডার পরিমাণ (পিস)" />
              <input
                {...FIELDS.saveCheck.orderQty}
                id="order-qty"
                type="number"
                inputMode="decimal"
                step="1"
                value={orderQty}
                onChange={(e) => {
                  setOrderQty(e.target.value);
                  setOrderHighlight(null);
                }}
                placeholder="—"
                className={`${inputCls} ${
                  orderQty.trim() === "" ? "border-[var(--danger)]" : ""
                }`}
                style={
                  orderHighlight
                    ? {
                        borderColor: "var(--accent)",
                        backgroundColor: "var(--accent-tint)",
                      }
                    : undefined
                }
              />
              {orderHighlight ? (
                <p className="mt-1 text-xs font-bold text-[var(--accent)]">
                  From file: {orderHighlight.old === "" ? "blank" : fmtVal(parseNum(orderHighlight.old), 0)} → {fmtVal(parseNum(orderHighlight.next), 0)}
                </p>
              ) : orderQty.trim() === "" ? (
                <p className="mt-1 text-xs font-semibold text-[var(--danger)]">
                  Missing figure
                </p>
              ) : null}
            </div>
            <div>
              <BiLabel htmlFor="style" en="Style (optional)" bn="স্টাইল" />
              <input
                {...FIELDS.saveCheck.style}
                id="style"
                type="text"
                value={style}
                onChange={(e) => setStyle(e.target.value)}
                placeholder="Style name / number"
                className={textInputCls}
              />
            </div>
            <div>
              <BiLabel htmlFor="invoice-no" en="Invoice no. (optional)" bn="ইনভয়েস নম্বর" />
              <input
                {...FIELDS.saveCheck.invoiceNo}
                id="invoice-no"
                type="text"
                value={invoiceNo}
                onChange={(e) => setInvoiceNo(e.target.value)}
                placeholder="Invoice number"
                className={textInputCls}
              />
            </div>
            <div>
              <BiLabel htmlFor="container" en="Container (optional)" bn="কনটেইনার" />
              <input
                {...FIELDS.saveCheck.container}
                id="container"
                type="text"
                value={container}
                onChange={(e) => setContainer(e.target.value)}
                placeholder="Container number"
                className={textInputCls}
              />
            </div>
            <div>
              <BiLabel htmlFor="container-type" en="Container type" bn="কনটেইনারের ধরন" />
              <select
                id="container-type"
                value={containerType}
                onChange={(e) => setContainerType(e.target.value)}
                className={textInputCls}
                aria-label="Container type"
              >
                <option value="">Not set</option>
                {CONTAINER_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <BiLabel htmlFor="container-count" en="Number of containers" bn="কনটেইনারের সংখ্যা" />
              <input
                id="container-count"
                type="number"
                inputMode="numeric"
                step="1"
                min={0}
                value={containerCount}
                onChange={(e) => setContainerCount(e.target.value)}
                placeholder="e.g. 1"
                className={inputCls}
              />
              <p className="mt-1 text-xs text-[var(--dim)]">
                Used for the container fit check (typical capacities, editable
                in Settings below).
              </p>
            </div>
            <div>
              <BiLabel htmlFor="shipment-mode" en="Shipment mode" bn="শিপমেন্টের ধরন" />
              <select
                id="shipment-mode"
                value={shipmentMode}
                onChange={(e) => setShipmentMode(e.target.value)}
                className={textInputCls}
              >
                <option value="Sea">Sea</option>
                <option value="Air">Air</option>
                <option value="Sea-Air">Sea-Air</option>
              </select>
            </div>
            <div>
              <BiLabel htmlFor="cut-off-date" en="Booking cut-off date" bn="বুকিং কাট-অফ তারিখ" />
              <input
                {...FIELDS.saveCheck.cutOffDate}
                id="cut-off-date"
                type="date"
                value={cutOffDate}
                onChange={(e) => setCutOffDate(e.target.value)}
                className={textInputCls}
              />
              {cutOff.state !== "none" ? (
                <p
                  className="mt-1.5 inline-block rounded-full px-2.5 py-1 text-sm font-bold"
                  style={{
                    color:
                      cutOff.state === "passed"
                        ? "var(--danger)"
                        : cutOff.state === "future"
                          ? "var(--ok)"
                          : "var(--warn-ink)",
                    backgroundColor:
                      cutOff.state === "passed"
                        ? "var(--danger-bg)"
                        : cutOff.state === "future"
                          ? "var(--ok-bg)"
                          : "var(--warn-bg)",
                  }}
                  role="status"
                >
                  {cutOff.state === "passed"
                    ? "✗ "
                    : cutOff.state === "future"
                      ? "✓ "
                      : "⚠ "}
                  {cutOff.text}
                </p>
              ) : null}
            </div>
            <div>
              <BiLabel
                htmlFor="tolerance"
                en="Order-excess tolerance %"
                bn="অতিরিক্ত অর্ডার সহনসীমা %"
              />
              <input
                {...FIELDS.saveCheck.tolerancePct}
                id="tolerance"
                type="number"
                inputMode="decimal"
                step="any"
                value={tolerancePct}
                onChange={(e) => setTolerancePct(e.target.value)}
                onBlur={() => {
                  const b = buyer.trim();
                  const n = parseNum(tolerancePct);
                  if (b !== "" && n != null && n >= 0) {
                    buyerToleranceMutation.mutate({
                      buyer: b,
                      tolerancePct: n,
                    });
                  }
                }}
                placeholder="0"
                className={inputCls}
              />
              <p className="mt-1 text-xs text-[var(--dim)]">
                Excess over order up to this % can pass as “within tolerance”.
                Default 0. Saved per buyer — it comes back when you pick this
                buyer again.
              </p>
            </div>
            <div>
              <BiLabel htmlFor="previous-qty" en="Previous ship qty (pcs)" bn="আগের শিপমেন্ট (পিস)" />
              <input
                {...FIELDS.saveCheck.previousQty}
                id="previous-qty"
                type="number"
                inputMode="decimal"
                step="1"
                value={previousQty}
                onChange={(e) => setPreviousQty(e.target.value)}
                placeholder="0"
                className={inputCls}
              />
              <p className="mt-1 text-xs text-[var(--dim)]">
                Already shipped for this order in earlier shipments (default
                0). For multi-style files, set it per style on the confirm
                screen. Balance = Order − Previous − This shipment, computed
                by the app.
              </p>
            </div>
            <div>
              <BiLabel htmlFor="air-qty" en="Air qty (pcs, optional)" bn="এয়ার পরিমাণ (পিস)" />
              <input
                {...FIELDS.saveCheck.airQty}
                id="air-qty"
                type="number"
                inputMode="decimal"
                step="1"
                value={airQty}
                onChange={(e) => setAirQty(e.target.value)}
                placeholder="0"
                className={inputCls}
              />
              <p className="mt-1 text-xs text-[var(--dim)]">
                Filled from the file when it states an AIR QTY; counted in the
                cumulative balance.
              </p>
            </div>
            <div>
              <BiLabel htmlFor="container-group" en="Container group (optional)" bn="কনটেইনার গ্রুপ" />
              <input
                {...FIELDS.saveCheck.containerGroup}
                id="container-group"
                type="text"
                value={containerGroup}
                onChange={(e) => setContainerGroup(e.target.value)}
                placeholder="e.g. November 4th container"
                className={textInputCls}
              />
              <p className="mt-1 text-xs text-[var(--dim)]">
                Group checks that travel together; History can filter and
                total by group.
              </p>
            </div>
            <div>
              <BiLabel htmlFor="inspection-date" en="Inspection date (optional)" bn="ইন্সপেকশনের তারিখ" />
              <input
                {...FIELDS.saveCheck.inspectionDate}
                id="inspection-date"
                type="date"
                value={inspectionDate}
                onChange={(e) => setInspectionDate(e.target.value)}
                className={textInputCls}
              />
            </div>
            <div>
              <BiLabel htmlFor="inspection-result" en="Inspection result" bn="ইন্সপেকশনের ফলাফল" />
              <select
                id="inspection-result"
                value={inspectionResult}
                onChange={(e) => setInspectionResult(e.target.value as InspectionResult)}
                className={textInputCls}
              >
                {INSPECTION_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              {inspectionResult !== "pass" && inspectionResult !== "not_yet" ? (
                <p className="mt-1 text-xs font-semibold text-[var(--warn-ink)]">
                  Inspection has not passed — do not hand over until it does.
                </p>
              ) : null}
            </div>
          </div>
        </section>

        {/* Paste figures */}
        <section className={`no-print mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] ${stepCls(3)}`}>
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            Paste figures from email / WhatsApp
          </h2>
          <p className="text-sm text-[var(--dim)]">ইমেইল / হোয়াটসঅ্যাপ থেকে সংখ্যা বসান</p>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            Paste the text, choose which set it belongs to, then read it. You
            will see a confirm screen before anything is filled — nothing is
            guessed.
          </p>
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <div>
              <BiLabel htmlFor="paste-target" en="These figures are" bn="এই সংখ্যাগুলো" />
              <select
                id="paste-target"
                value={pasteTarget}
                onChange={(e) => setPasteTarget(e.target.value as "dummy" | "final")}
                className={textInputCls}
              >
                <option value="dummy">Dummy / Booking figures</option>
                <option value="final">Final packing list figures</option>
              </select>
            </div>
            <button
              type="button"
              onClick={downloadTemplate}
              className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
            >
              Download sample CSV template
            </button>
          </div>
          <label htmlFor="paste-box" className="sr-only">
            Paste figures text
          </label>
          <textarea
            id="paste-box"
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            rows={5}
            placeholder={"Ship qty: 86,450\nCartons: 1,002\nCBM: 62.30\nNet weight: 14,875.40\nGross weight: 16,395.80"}
            className="mt-3 w-full rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-3.5 py-3 text-base leading-relaxed text-[var(--text)]"
          />
          <button
            type="button"
            onClick={handlePasteRead}
            className="btn-primary mt-3 min-h-[52px] w-full rounded-[10px] px-5 py-3 text-lg font-bold"
          >
            Read pasted figures
          </button>
          {pasteMsg ? (
            <p className="mt-2 text-sm font-semibold" style={{ color: "var(--danger)" }}>
              {pasteMsg}
            </p>
          ) : null}
        </section>

        {/* Figure sets */}
        <div className={`mt-4 ${stepCls(2)}`}>
          <FigureCard
            title="Dummy / Booking figures"
            bn="ডামি / বুকিংয়ের সংখ্যা"
            subtitle="The figures the booking was made with."
            step={2}
            values={dummy}
            target="dummy"
            onChange={(key, value) => {
              setDummy((prev) => ({ ...prev, [key]: value }));
              setDummyHighlights((h) => {
                if (!h[key]) return h;
                const n = { ...h };
                delete n[key];
                return n;
              });
            }}
            onUpload={handleUpload}
            uploadMsg={uploadMsgs.dummy}
            highlights={dummyHighlights}
          />
        </div>
        <div className={`mt-4 ${stepCls(3)}`}>
          <FigureCard
            title="Final packing list figures"
            bn="ফাইনাল প্যাকিং লিস্টের সংখ্যা"
            subtitle="The figures from the final packing list. Uploading a factory Excel file (.xls/.xlsx) here also runs the detail-row check."
            step={3}
            values={fin}
            target="final"
            onChange={(key, value) => {
              setFin((prev) => ({ ...prev, [key]: value }));
              setFinHighlights((h) => {
                if (!h[key]) return h;
                const n = { ...h };
                delete n[key];
                return n;
              });
            }}
            onUpload={handleUpload}
            uploadMsg={uploadMsgs.final}
            highlights={finHighlights}
          />
        </div>

        {/* Version 4: batch check — up to 5 final packing-list files,
            one confirm screen per file in sequence; each file saves as
            its own History entry. */}
        <section className={`no-print mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] ${stepCls(3)}`}>
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            Batch check
          </h2>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            Choose up to 5 final packing-list files. You will confirm each
            file in turn; every confirmed file is saved as its own History
            entry with its verdict below.
          </p>
          <label
            htmlFor="batch-files"
            className="btn-secondary mt-3 inline-flex min-h-[52px] cursor-pointer items-center rounded-[10px] px-4 py-3 text-base font-semibold"
          >
            Choose files for batch check
          </label>
          <input
            id="batch-files"
            type="file"
            accept=".xls,.xlsx"
            multiple
            className="sr-only"
            aria-label="Choose up to 5 final packing list files for batch check"
            onChange={(e) => {
              handleBatchFiles(e.target.files);
              e.target.value = "";
            }}
          />
          {batchResults.length > 0 ? (
            <ul className="mt-3 space-y-2">
              {batchResults.map((r, i) => (
                <li
                  key={`${r.name}-${i}`}
                  className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] px-3 py-2"
                >
                  <span className="min-w-0 flex-1 text-sm font-semibold text-[var(--text)]">
                    {r.name} — {r.verdict}
                    {r.note ? <span className="block font-normal text-[var(--dim)]">{r.note}</span> : null}
                  </span>
                  {r.id != null ? (
                    <button
                      type="button"
                      onClick={() => loadMutation.mutate(r.id as number)}
                      className="btn-secondary min-h-[44px] rounded-[10px] px-3 py-2 text-sm font-semibold"
                      aria-label={`Open the full check for ${r.name}`}
                    >
                      Open full check
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <div className="no-print mt-4 hidden flex-wrap gap-3 md:flex">
          <button
            type="button"
            onClick={handleSample}
            className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
          >
            Load sample data
          </button>
          <button
            type="button"
            onClick={handleNew}
            className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
          >
            New check (clear all)
          </button>
        </div>

          </div>
          <div className="flex min-w-0 flex-col">
        {/* Result */}
        <div ref={resultsRef} className="mt-6 scroll-mt-24 md:mt-0">
          <div className={stepCls(5)}>
            <h2 className="font-display text-xl font-bold text-[var(--text)]">
              {stepBadge(5)}
              Result
            </h2>
            <p className="text-sm text-[var(--dim)]">ফলাফল</p>
          </div>
          <div className="hidden print:block">
            <h1 className="font-display text-2xl font-extrabold text-[var(--text)]">
              Packing List Check Report
            </h1>
            <p className="mt-1 text-sm text-[var(--text)]">
              {headerLines.join(" · ")}
            </p>
            <p className="text-sm text-[var(--text)]">
              Checked:{" "}
              {new Date().toLocaleString("en-GB", {
                day: "numeric",
                month: "short",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
              })}
            </p>
          </div>

          <div className="mt-3 flex flex-col gap-4">
          <div className="flex flex-col gap-4 md:contents">
          <div
            className={`rounded-[var(--radius)] border p-5 shadow-[var(--shadow)] ${stepCls(5)} md:order-1`}
            style={{ borderColor: vs.border, backgroundColor: vs.bg }}
            role="status"
            aria-label={`Verdict: ${verdictHeading}`}
          >
            <div className="flex items-start gap-4">
              <span
                aria-hidden="true"
                className="flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-[14px] text-[22px] font-extrabold text-white"
                style={{ backgroundColor: vs.tile }}
              >
                {effective.verdict === "ok" && warningCount === 0
                  ? "✓"
                  : effective.verdict === "incomplete"
                    ? "…"
                    : "⚠"}
              </span>
              <div className="min-w-0">
                <span
                  className="inline-block rounded-full border px-2.5 py-1 text-xs font-extrabold uppercase tracking-wide"
                  style={{
                    backgroundColor: "var(--surface)",
                    borderColor: vs.border,
                    color: vs.ink,
                  }}
                >
                  {effective.verdict === "ok" && warningCount === 0
                    ? "All clear"
                    : effective.verdict === "ok"
                      ? "OK — with warnings"
                      : effective.verdict === "amend" ||
                          effective.verdict === "hold"
                        ? "Action needed"
                        : "Check needed"}
                  {" · সিদ্ধান্ত"}
                </span>
                <p className="font-display mt-2 text-[25px] font-extrabold leading-snug text-[var(--text)]">
                  {verdictHeading}
                </p>
                <p
                  className="num mt-1.5 text-base font-semibold"
                  style={{ color: vs.ink }}
                >
                  {excessLine}
                </p>
              </div>
            </div>
            {effective.reasonLine ? (
              <p className="mt-3 text-base font-bold text-[var(--text)]">
                {effective.reasonLine}
              </p>
            ) : null}
            {effective.detailNotRunWarning ? (
              <p
                className="mt-3 rounded-[10px] border px-3.5 py-3 text-base font-bold"
                style={{
                  borderColor: "var(--warn-border)",
                  backgroundColor: "var(--warn-bg)",
                  color: "var(--warn-ink)",
                }}
                role="alert"
              >
                ⚠ {effective.detailNotRunWarning}
              </p>
            ) : null}
            <ul className="mt-3 list-disc space-y-1 pl-5 text-base text-[var(--text)]">
              {displayReasons.map((r) => (
                <li key={r}>{r}</li>
              ))}
              {analysis.excessNote ? <li>{analysis.excessNote}</li> : null}
            </ul>
            {cutOff.state !== "none" ? (
              <p className="mt-3 text-base font-bold text-[var(--text)]">
                {cutOff.state === "passed" ? "✗ " : cutOff.state === "future" ? "✓ " : "⚠ "}
                {cutOff.text}
                {cutOffDate ? ` — booking cut-off ${cutOffDate}` : ""}
              </p>
            ) : null}
            {detailWarnings.length > 0 ? (
              <>
                <p className="mt-3 text-base font-bold text-[var(--text)]">
                  Detail check warnings
                </p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-base text-[var(--text)]">
                  {detailWarnings.map((w) => (
                    <li key={w}>{w}</li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>

          {fit.lines.length > 0 ? (
            <section
              className={`rounded-[var(--radius)] border p-4 shadow-[var(--shadow)] ${stepCls(5)} md:order-6`}
              style={{
                borderColor: fit.status === "over" ? "var(--danger-border)" : "var(--ok-border)",
                backgroundColor:
                  fit.status === "over" ? "var(--danger-bg)" : "var(--ok-bg)",
              }}
              aria-label="Container fit check"
            >
              <h3 className="font-display text-lg font-bold text-[var(--text)]">
                Container fit check
              </h3>
              <p className="text-sm text-[var(--dim)]">
                কনটেইনার ধারণক্ষমতা — against typical capacity for{" "}
                {containerCount || "?"} × {containerType} (editable in
                Settings).
              </p>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-base text-[var(--text)]">
                {fit.lines.map((l) => (
                  <li key={l}>
                    <span className="font-bold">
                      {l.startsWith("Over")
                        ? "✗ "
                        : l.startsWith("Fits")
                          ? "✓ "
                          : "⚠ "}
                    </span>
                    {l}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

            <section className={`rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] ${stepCls(4)} md:order-3`}>
              <h3 className="font-display text-lg font-bold text-[var(--text)]">
                {stepBadge(4)}
                Detail check
              </h3>
              <p className="text-sm text-[var(--dim)]">
                বিস্তারিত যাচাই — from the uploaded packing list file
                {detailResult ? "" : " (saved with this check)"}.
              </p>
              {changeNotes.length > 0 ? (
                <div
                  className="mt-3 rounded-xl border px-3 py-2"
                  style={{
                    borderColor: "var(--accent)",
                    backgroundColor: "var(--accent-tint)",
                  }}
                >
                  <p className="text-base font-bold text-[var(--text)]">
                    Filled / changed by the upload
                  </p>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-[var(--text)]">
                    {changeNotes.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {layoutNotice ? (
                <div
                  className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2"
                  style={{
                    borderColor: "var(--border)",
                    backgroundColor: "var(--surface-alt)",
                  }}
                  role="status"
                >
                  <p className="min-w-0 flex-1 text-base font-semibold text-[var(--text)]">
                    Layout saved: {layoutNotice.factory} — sheet{" "}
                    {layoutNotice.sheet}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      deleteLayoutMutation.mutate(layoutNotice.factory);
                      setLayoutNotice(null);
                    }}
                    className="min-h-[44px] rounded-[10px] px-3 py-2 text-sm font-bold text-[var(--danger)]"
                    aria-label={`Forget the saved layout for ${layoutNotice.factory}`}
                  >
                    Undo / Forget
                  </button>
                  <button
                    type="button"
                    onClick={() => setLayoutNotice(null)}
                    className="btn-secondary min-h-[44px] rounded-[10px] px-3 py-2 text-sm font-semibold"
                  >
                    Keep
                  </button>
                </div>
              ) : null}
              {activeMulti ? (
                <>
                  <p className="mt-3 text-base text-[var(--text)]">
                    Styles checked:{" "}
                    <span className="font-bold">
                      {activeMulti.styles.map((s) => s.styleName).join(", ")}
                    </span>{" "}
                    ({activeMulti.styles.length} of{" "}
                    {activeMulti.styles.length + activeMulti.unreadableSheets.length}{" "}
                    style sheets)
                  </p>
                  <pre className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[var(--text)]">
                    {activeMulti.summaryText}
                  </pre>
                </>
              ) : detailResult ? (
                <>
                <p className="mt-3 text-base text-[var(--text)]">
                  Sheet read:{" "}
                  <span className="font-bold">{detailResult.sheetName}</span>
                </p>
                {detailResult.multiSheetNote ? (
                  <p
                    className="mt-2 rounded-xl border px-3 py-2 text-base font-bold text-[var(--text)]"
                    style={{
                      borderColor: "var(--warn-border)",
                      backgroundColor: "var(--warn-bg)",
                    }}
                    role="alert"
                  >
                    ⚠ {detailResult.multiSheetNote}
                  </p>
                ) : null}
                <ul className="mt-2 space-y-2 text-base text-[var(--text)]">
                  {detailResult.lines.map((l) => (
                    <li key={l.label} className="flex items-start gap-2.5">
                      <span
                        aria-hidden="true"
                        className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[13px] font-extrabold"
                        style={{
                          backgroundColor: l.ok
                            ? "var(--ok-bg)"
                            : "var(--warn-bg)",
                          color: l.ok ? "var(--ok)" : "var(--warn-ink)",
                        }}
                      >
                        {l.ok ? "✓" : "⚠"}
                      </span>
                      <span>
                        <span className="font-bold">
                          {l.ok ? "✓ Pass" : "⚠ Problem"} — {l.label}:
                        </span>{" "}
                        {l.text}
                      </span>
                    </li>
                  ))}
                  {detailResult.docErrors.map((e) => (
                    <li key={e} className="flex items-start gap-2.5">
                      <span
                        aria-hidden="true"
                        className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[13px] font-extrabold"
                        style={{
                          backgroundColor: "var(--neg-bg)",
                          color: "var(--danger)",
                        }}
                      >
                        ✗
                      </span>
                      <span>
                        <span className="font-bold">✗ Document error:</span> {e}
                      </span>
                    </li>
                  ))}
                  {detailResult.docCheckNote ? (
                    <li className="flex items-start gap-2.5">
                      <span
                        aria-hidden="true"
                        className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[13px] font-extrabold"
                        style={{
                          backgroundColor: "var(--warn-bg)",
                          color: "var(--warn-ink)",
                        }}
                      >
                        ⚠
                      </span>
                      <span>
                        <span className="font-bold">
                          ⚠ Document check incomplete:
                        </span>{" "}
                        {detailResult.docCheckNote} The file was not
                        confirmed clean.
                      </span>
                    </li>
                  ) : null}
                </ul>
                </>
              ) : savedDetailSummary ? (
                <pre className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[var(--text)]">
                  {savedDetailSummary}
                </pre>
              ) : (
                <p className="mt-2 text-base text-[var(--dim)]">
                  No packing list file has been checked yet. Upload the
                  factory Excel file (.xls/.xlsx) with the Final figures and
                  confirm it — the detail rows, carton ranges, size totals,
                  CBM and document errors will appear here.
                </p>
              )}
            </section>
          </div>

          <div className="flex min-w-0 flex-col gap-4 md:contents">

          {/* Version 4: per-style results (multi-style checks, partial
              shipments, per-style booking differences, version compare) */}
          {styleCalcs.length > 0 || versionCompare.length > 0 || airWarningText ? (
            <section className={`rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] ${stepCls(5)} md:order-2`}>
              <h2 className="font-display text-lg font-bold text-[var(--text)]">
                Per-style results
              </h2>
              {styleCalcs.length > 0 ? (
                <div className="mt-3 flex flex-col gap-3">
                  {styleCalcs.map((r) => (
                    <div
                      key={r.sheetName}
                      className="rounded-xl border border-[var(--border)] px-3 py-2"
                    >
                      <p className="text-base font-extrabold text-[var(--text)]">
                        {r.styleName}
                        {r.balance != null && r.balance < 0 ? (
                          <span className="ml-2 text-sm font-bold text-[var(--danger)]">
                            Excess +{fmtVal(Math.abs(r.balance), 0)} pcs — buyer approval required
                          </span>
                        ) : r.balance != null && r.balance > 0 ? (
                          <span className="ml-2 text-sm font-bold text-[var(--warn-ink)]">
                            Short shipment — buyer confirmation required, balance remaining {fmtVal(r.balance, 0)} pcs
                          </span>
                        ) : r.balance === 0 ? (
                          <span className="ml-2 text-sm font-bold" style={{ color: "var(--ok)" }}>
                            Exact
                          </span>
                        ) : null}
                      </p>
                      <p className="num mt-0.5 text-sm text-[var(--text)]">
                        Order {fmtVal(r.orderQty, 0)} · Previous {fmtVal(r.previousQty, 0)} ·
                        This shipment {fmtVal(r.thisShip, 0)}
                        {r.airQty > 0 ? ` (sea ${fmtVal(r.seaQty, 0)} + air ${fmtVal(r.airQty, 0)})` : ""} ·
                        Cumulative {fmtVal(r.cumulative, 0)} · Balance {fmtVal(r.balance, 0)} ·
                        {r.pct == null ? "—" : fmtPct(r.pct)}
                      </p>
                      {r.problems.map((p) => (
                        <p key={p} className="mt-0.5 text-sm font-semibold text-[var(--warn-ink)]">
                          ⚠ {p}
                        </p>
                      ))}
                    </div>
                  ))}
                  <p className="num text-base font-extrabold text-[var(--text)]">
                    TOTAL: Order {fmtVal(styleCalcs.reduce((a, r) => a + (r.orderQty ?? 0), 0), 0)} ·
                    Previous {fmtVal(styleCalcs.reduce((a, r) => a + r.previousQty, 0), 0)} ·
                    This shipment {fmtVal(styleCalcs.reduce((a, r) => a + (r.thisShip ?? 0), 0), 0)} ·
                    Cumulative {fmtVal(styleCalcs.reduce((a, r) => a + (r.cumulative ?? 0), 0), 0)} ·
                    Balance {fmtVal(styleCalcs.reduce((a, r) => a + (r.balance ?? 0), 0), 0)}
                  </p>
                </div>
              ) : null}
              {styleDiffText ? (
                <div className="mt-3">
                  <p className="text-base font-extrabold text-[var(--text)]">
                    Per-style differences (booking workbook → final workbook)
                  </p>
                  <pre className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-[var(--text)]">
                    {styleDiffText}
                  </pre>
                </div>
              ) : null}
              {airWarningText ? (
                <p
                  className="mt-3 rounded-xl border px-3 py-2 text-base font-semibold text-[var(--text)]"
                  style={{ borderColor: "var(--warn-border)", backgroundColor: "var(--warn-bg)" }}
                  role="alert"
                >
                  ⚠ {airWarningText}
                </p>
              ) : null}
              {volumetric != null && airTotal > 0 ? (
                <p className="mt-2 text-sm text-[var(--dim)]">
                  Air volumetric weight: {fmtVal(volumetric.kg, 2)} kg (CBM × {volumetricFactor} kg).
                </p>
              ) : null}
              {versionCompare.length > 0 ? (
                <div className="mt-3">
                  <p className="text-base font-extrabold text-[var(--text)]">
                    Changed since last version
                  </p>
                  <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-[var(--text)]">
                    {versionCompare.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </section>
          ) : null}

          {/* Comparison table */}
          <section className={`overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow)] ${stepCls(5)} md:order-2`}>
            <h2 className="font-display px-4 pt-4 text-lg font-bold text-[var(--text)]">
              Comparison
            </h2>
            {/* Phone: stacked rows (label, Dummy → Final, difference chip) */}
            <div className="md:hidden">
              {analysis.rows.map((row) => (
                <div
                  key={row.def.key}
                  className="border-b border-[var(--hairline)] px-4 py-3 last:border-b-0"
                >
                  <p className="text-base font-semibold text-[var(--text)]">
                    {row.def.label}
                    {row.def.unit ? (
                      <span className="text-sm font-normal text-[var(--muted)]">
                        {" "}
                        ({row.def.unit})
                      </span>
                    ) : null}
                  </p>
                  <p className="num mt-0.5 text-base text-[var(--dim)]">
                    Dummy {fmtVal(row.dummy, row.def.decimals)} →{" "}
                    <span className="font-bold text-[var(--text)]">
                      Final {fmtVal(row.final, row.def.decimals)}
                    </span>
                  </p>
                  {row.diff == null ? (
                    <span className="mt-1 inline-block rounded-full bg-[var(--surface-alt)] px-2.5 py-1 text-sm font-bold text-[var(--dim)]">
                      —
                    </span>
                  ) : (
                    <span
                      className="mt-1 inline-block rounded-full px-2.5 py-1 text-sm font-bold"
                      style={{
                        color: row.changed ? "var(--neg-ink)" : "var(--ok)",
                        backgroundColor: row.changed
                          ? "var(--neg-bg)"
                          : "var(--ok-bg)",
                      }}
                    >
                      {fmtDiff(row.diff, row.def.decimals)} ·{" "}
                      {row.changed ? "≠ Changed" : "✓ Match"}
                    </span>
                  )}
                </div>
              ))}
              {analysis.excessPcs != null && analysis.excessPct != null ? (
                <div className="px-4 py-3">
                  <p className="text-base font-semibold text-[var(--text)]">
                    Excess over order
                    <span className="block text-sm font-normal text-[var(--muted)]">
                      order qty {fmtVal(analysis.orderQtyNum, 0)} pcs · final{" "}
                      {fmtVal(
                        analysis.rows.find((r) => r.def.key === "shipQty")
                          ?.final ?? null,
                        0,
                      )}{" "}
                      pcs
                    </span>
                  </p>
                  <span
                    className="mt-1 inline-block rounded-full px-2.5 py-1 text-sm font-bold"
                    style={{
                      color:
                        analysis.excessPcs > 0
                          ? "var(--warn-ink)"
                          : "var(--ok)",
                      backgroundColor:
                        analysis.excessPcs > 0
                          ? "var(--warn-bg)"
                          : "var(--ok-bg)",
                    }}
                  >
                    {fmtDiff(analysis.excessPcs, 0)} pcs ·{" "}
                    {fmtPct(analysis.excessPct)}
                    {analysis.excessPcs > 0
                      ? " · Excess"
                      : analysis.excessPcs < 0
                        ? " · Under order"
                        : " · Exact"}
                  </span>
                </div>
              ) : null}
            </div>
            <div className="hidden overflow-x-auto md:block">
            <table className="mt-2 w-full min-w-[20rem] border-collapse text-left">
              <thead>
                <tr className="border-y border-[var(--hairline)] text-xs uppercase tracking-wide text-[var(--muted)]">
                  <th scope="col" className="px-4 py-2.5 font-semibold">Figure</th>
                  <th scope="col" className="px-2 py-2.5 text-right font-semibold">Dummy</th>
                  <th scope="col" className="px-2 py-2.5 text-right font-semibold">Final</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-semibold">Difference</th>
                </tr>
              </thead>
              <tbody>
                {analysis.rows.map((row) => (
                  <tr
                    key={row.def.key}
                    className="border-b border-[var(--hairline)] last:border-b-0 hover:bg-[var(--surface-alt)]"
                  >
                    <th scope="row" className="px-4 py-3 text-base font-semibold text-[var(--text)]">
                      {row.def.label}
                      {row.def.unit ? (
                        <span className="block text-xs font-normal text-[var(--muted)]">
                          {row.def.unit}
                        </span>
                      ) : null}
                    </th>
                    <td className="num px-2 py-3 text-right text-base text-[var(--dim)]">
                      {fmtVal(row.dummy, row.def.decimals)}
                    </td>
                    <td
                      className="num px-2 py-3 text-right text-base font-semibold"
                      style={{
                        color: row.changed ? "var(--neg-ink)" : "var(--text)",
                      }}
                    >
                      {fmtVal(row.final, row.def.decimals)}
                    </td>
                    <td className="num px-4 py-3 text-right">
                      {row.diff == null ? (
                        <span className="text-base font-bold text-[var(--dim)]">—</span>
                      ) : (
                        <>
                          <span
                            className="inline-block rounded-full px-2.5 py-1 text-sm font-bold"
                            style={{
                              color: row.changed ? "var(--neg-ink)" : "var(--ok)",
                              backgroundColor: row.changed
                                ? "var(--neg-bg)"
                                : "var(--ok-bg)",
                            }}
                          >
                            {fmtDiff(row.diff, row.def.decimals)}
                          </span>
                          <span
                            className="block text-xs font-bold"
                            style={{
                              color: row.changed ? "var(--neg-ink)" : "var(--ok)",
                            }}
                          >
                            {row.changed ? "≠ Changed" : "✓ Match"}
                          </span>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {analysis.excessPcs != null && analysis.excessPct != null ? (
                  <tr className="border-b border-[var(--hairline)] last:border-b-0 hover:bg-[var(--surface-alt)]">
                    <th scope="row" className="px-4 py-3 text-base font-semibold text-[var(--text)]">
                      Excess over order
                      <span className="block text-xs font-normal text-[var(--muted)]">
                        pcs · order qty {fmtVal(analysis.orderQtyNum, 0)} pcs
                      </span>
                    </th>
                    <td className="num px-2 py-3 text-right text-base text-[var(--dim)]">
                      —
                    </td>
                    <td className="num px-2 py-3 text-right text-base font-semibold text-[var(--text)]">
                      {fmtVal(
                        analysis.rows.find((r) => r.def.key === "shipQty")
                          ?.final ?? null,
                        0,
                      )}
                    </td>
                    <td className="num px-4 py-3 text-right">
                      <span
                        className="inline-block rounded-full px-2.5 py-1 text-sm font-bold"
                        style={{
                          color:
                            analysis.excessPcs > 0
                              ? "var(--warn-ink)"
                              : "var(--ok)",
                          backgroundColor:
                            analysis.excessPcs > 0
                              ? "var(--warn-bg)"
                              : "var(--ok-bg)",
                        }}
                      >
                        {fmtDiff(analysis.excessPcs, 0)} pcs
                      </span>
                      <span
                        className="block text-xs font-bold"
                        style={{
                          color:
                            analysis.excessPcs > 0
                              ? "var(--warn-ink)"
                              : "var(--ok)",
                        }}
                      >
                        {fmtPct(analysis.excessPct)}
                        {analysis.excessPcs > 0
                          ? " · Excess"
                          : analysis.excessPcs < 0
                            ? " · Under order"
                            : " · Exact"}
                      </span>
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
            </div>
            <p className="px-4 py-3 text-sm text-[var(--dim)]">
              Difference = Final − Dummy.{" "}
              <span className="font-semibold text-[var(--text)]">{excessLine}</span>{" "}
              (order qty {fmtVal(analysis.orderQtyNum, 0)} pcs).
            </p>
          </section>

          {/* Sanity checks */}
          <section className={`overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow)] ${stepCls(5)} md:order-4`}>
            <h2 className="font-display px-4 pt-4 text-lg font-bold text-[var(--text)]">
              Sanity checks
            </h2>
            <p className="px-4 text-sm text-[var(--dim)]">
              যাচাই — ratios that should stay almost the same between dummy and
              final. A big jump usually means a typing mistake.
            </p>
            {/* Phone: simple stacked rows */}
            <div className="md:hidden">
              {analysis.sanity.map((s) => (
                <div
                  key={s.key}
                  className="border-b border-[var(--hairline)] px-4 py-3 last:border-b-0"
                  style={{
                    backgroundColor: s.suspicious ? "var(--warn-bg)" : undefined,
                  }}
                >
                  <p className="text-base font-semibold text-[var(--text)]">
                    {s.label}
                    <span className="text-sm font-normal text-[var(--muted)]">
                      {" "}
                      ({s.unit})
                    </span>
                  </p>
                  <p className="num mt-0.5 text-base text-[var(--dim)]">
                    {s.dummy == null ? "—" : s.dummy.toFixed(3)} →{" "}
                    <span className="font-bold text-[var(--text)]">
                      {s.final == null ? "—" : s.final.toFixed(3)}
                    </span>
                    {s.changePct != null ? (
                      <span className="font-bold text-[var(--text)]">
                        {" "}
                        · {fmtPct(s.changePct)}
                      </span>
                    ) : null}
                  </p>
                  {s.suspicious ? (
                    <p
                      className="mt-0.5 text-sm font-bold"
                      style={{ color: "var(--warn-ink)" }}
                    >
                      Possible typing mistake — please re-check.
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
            <div className="hidden overflow-x-auto md:block">
            <table className="mt-2 w-full min-w-[20rem] border-collapse text-left">
              <thead>
                <tr className="border-y border-[var(--hairline)] text-xs uppercase tracking-wide text-[var(--muted)]">
                  <th scope="col" className="px-4 py-2.5 font-semibold">Check</th>
                  <th scope="col" className="px-2 py-2.5 text-right font-semibold">Dummy</th>
                  <th scope="col" className="px-2 py-2.5 text-right font-semibold">Final</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-semibold">Change</th>
                </tr>
              </thead>
              <tbody>
                {analysis.sanity.map((s) => (
                  <tr
                    key={s.key}
                    className="border-b border-[var(--hairline)] last:border-b-0 hover:bg-[var(--surface-alt)]"
                    style={{
                      backgroundColor: s.suspicious ? "var(--warn-bg)" : undefined,
                    }}
                  >
                    <th scope="row" className="px-4 py-3 text-base font-semibold text-[var(--text)]">
                      {s.label}
                      <span className="block text-xs font-normal text-[var(--dim)]">
                        {s.unit}
                      </span>
                    </th>
                    <td className="num px-2 py-3 text-right text-base text-[var(--text)]">
                      {s.dummy == null ? "—" : s.dummy.toFixed(3)}
                    </td>
                    <td className="num px-2 py-3 text-right text-base text-[var(--text)]">
                      {s.final == null ? "—" : s.final.toFixed(3)}
                    </td>
                    <td className="num px-4 py-3 text-right text-base font-bold text-[var(--text)]">
                      {s.changePct == null ? "—" : fmtPct(s.changePct)}
                      {s.suspicious ? (
                        <span
                          className="block text-xs font-bold"
                          style={{ color: "var(--warn-ink)" }}
                        >
                          Possible typing mistake
                        </span>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          </section>

          {/* Warnings */}
          {analysis.issues.length > 0 || detailWarnings.length > 0 ? (
            <section
              className={`rounded-[var(--radius)] border p-4 shadow-[var(--shadow)] ${stepCls(5)} md:order-5`}
              style={{
                borderColor: "var(--warn-border)",
                backgroundColor: "var(--warn-bg)",
              }}
              aria-live="polite"
            >
              <h2 className="font-display text-lg font-bold" style={{ color: "var(--warn-ink)" }}>
                ⚠ Warnings
              </h2>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-base text-[var(--text)]">
                {analysis.issues.map((issue) => (
                  <li key={issue.text}>{issue.text}</li>
                ))}
                {detailWarnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </section>
          ) : (
            <section
              className={`rounded-[var(--radius)] border p-4 ${stepCls(5)} md:order-5`}
              style={{ borderColor: "var(--ok-border)", backgroundColor: "var(--ok-bg)" }}
            >
              <p className="text-base font-semibold" style={{ color: "var(--ok)" }}>
                ✓ No warnings. All figures match and nothing is missing.
              </p>
            </section>
          )}
          </div>
          </div>

          {/* Save / export */}
          <div className={stepCls(6)}>
          <h2 className="font-display mt-6 text-xl font-bold text-[var(--text)]">
            {stepBadge(6)}
            Drafts &amp; report
          </h2>
          <p className="text-sm text-[var(--dim)]">খসড়া ও রিপোর্ট</p>
          <div className="no-print mt-3 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="btn-primary min-h-[52px] w-full rounded-[10px] px-5 py-3 text-lg font-bold disabled:opacity-60 sm:w-auto sm:flex-1"
            >
              {saving ? "Saving…" : "Save this check"}
              <span className="block text-xs font-semibold">এই চেকটি সেভ করুন</span>
            </button>
            <button
              type="button"
              onClick={() => void downloadPdf()}
              className="btn-secondary min-h-[52px] w-full rounded-[10px] px-4 py-3 text-base font-semibold sm:w-auto"
            >
              Download PDF report
            </button>
            <button
              type="button"
              onClick={downloadReport}
              className="btn-secondary min-h-[52px] w-full rounded-[10px] px-4 py-3 text-base font-semibold sm:w-auto"
            >
              Download report (.txt)
            </button>
            <button
              type="button"
              onClick={() => void copyText(reportText, "report")}
              className="btn-secondary min-h-[52px] w-full rounded-[10px] px-4 py-3 text-base font-semibold sm:w-auto"
            >
              {copied === "report" ? "Copied" : "Copy report"}
            </button>
            <button
              type="button"
              onClick={() => void copyText(whatsappText, "whatsapp")}
              className="btn-secondary min-h-[52px] w-full rounded-[10px] px-4 py-3 text-base font-semibold sm:w-auto"
            >
              {copied === "whatsapp" ? "Copied" : "Copy WhatsApp summary"}
            </button>
          </div>
          {saveMsg ? (
            <p className="mt-2 text-base font-semibold" style={{ color: "var(--ok)" }}>
              {saveMsg}
            </p>
          ) : null}
          {saveError ? (
            <p className="mt-2 text-base font-semibold" style={{ color: "var(--danger)" }}>
              {saveError}
            </p>
          ) : null}
          {loadedId != null ? (
            <p className="mt-1 text-sm text-[var(--dim)]">
              This check is saved in history (#{loadedId}).
            </p>
          ) : null}
          </div>
        </div>

        {/* Email drafts */}
        <section className={`no-print mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] ${stepCls(6)}`}>
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            Email drafts
          </h2>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            Ready to copy and paste into your email. Nothing is sent from this
            app — you review and send it yourself.
          </p>

          <h3 className="mt-4 text-base font-bold text-[var(--text)]">
            Draft A — to factory merchandiser (
            {effective.correctionPending
              ? "correction required"
              : effective.verdict === "amend"
                ? "amend booking"
                : effective.verdict === "hold"
                  ? "shipment on hold"
                  : "confirm figures"}
            )
          </h3>
          <label htmlFor="email-draft-a" className="sr-only">
            Email draft A text
          </label>
          <textarea
            id="email-draft-a"
            value={emailA}
            onChange={(e) => {
              setEmailA(e.target.value);
              setEmailAEdited(true);
            }}
            rows={14}
            className="mt-2 w-full rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-3.5 py-3 text-base leading-relaxed text-[var(--text)]"
          />
          <div className="mt-2 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => void copyText(emailA, "emailA")}
              className="btn-primary min-h-[52px] flex-1 rounded-[10px] px-5 py-3 text-lg font-bold"
            >
              {copied === "emailA" ? "Copied" : "Copy Draft A"}
            </button>
            {emailAEdited ? (
              <button
                type="button"
                onClick={() => setEmailAEdited(false)}
                className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
              >
                Reset draft
              </button>
            ) : null}
          </div>

        </section>

        <section className={`no-print mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] ${stepCls(6)}`}>
          <h3 className="text-base font-bold text-[var(--text)]">
            Draft B — to Payperwear, Prince / Arifur Rahman (booking approval)
          </h3>
          <label htmlFor="email-draft-b" className="sr-only">
            Email draft B text
          </label>
          <textarea
            id="email-draft-b"
            value={emailB}
            onChange={(e) => {
              setEmailB(e.target.value);
              setEmailBEdited(true);
            }}
            rows={14}
            className="mt-2 w-full rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-3.5 py-3 text-base leading-relaxed text-[var(--text)]"
          />
          <div className="mt-2 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => void copyText(emailB, "emailB")}
              className="btn-primary min-h-[52px] flex-1 rounded-[10px] px-5 py-3 text-lg font-bold"
            >
              {copied === "emailB" ? "Copied" : "Copy Draft B"}
            </button>
            {emailBEdited ? (
              <button
                type="button"
                onClick={() => setEmailBEdited(false)}
                className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
              >
                Reset draft
              </button>
            ) : null}
          </div>

          <div className="mt-5">
            <BiLabel
              htmlFor="signature"
              en="Your name / signature"
              bn="আপনার নাম / স্বাক্ষর"
            />
            <input
              {...FIELDS.saveSignature.signature}
              id="signature"
              type="text"
              value={signature}
              onChange={(e) => setSignature(e.target.value)}
              placeholder="Your name — printed under “Best regards” in both drafts"
              className="mt-1.5 min-h-[46px] w-full rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-3.5 py-3 text-base font-semibold text-[var(--text)]"
            />
          </div>
          <button
            type="button"
            onClick={() => signatureMutation.mutate(signature)}
            disabled={signatureMutation.isPending}
            className="btn-secondary mt-2 min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold disabled:opacity-60"
          >
            {signatureMutation.isPending ? "Saving…" : "Save signature"}
          </button>
          {signatureMsg ? (
            <p className="mt-2 text-sm text-[var(--dim)]">{signatureMsg}</p>
          ) : null}
        </section>

          </div>
        </div>


        </>
        ) : null}

        {/* History — its own view, opened from the header */}
        {view === "history" ? (
        <>
        <button
          type="button"
          onClick={() => setView("check")}
          className="btn-secondary no-print mt-5 min-h-11 rounded-[10px] px-4 py-2 text-base font-semibold"
        >
          ← Back to check
        </button>
        <section className="no-print mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)]">
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            My checks
          </h2>
          <p className="text-sm text-[var(--dim)]">পূর্বের চেকসমূহ</p>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            Past checks stay here after refresh. Tap one to open it again, and
            set its status as the shipment moves.
          </p>
          <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <div className="w-full sm:min-w-40 sm:flex-1">
              <label htmlFor="history-search" className="sr-only">
                Search history by PO or factory
              </label>
              <input
                id="history-search"
                type="search"
                value={historySearch}
                onChange={(e) => setHistorySearch(e.target.value)}
                placeholder="Search PO or factory…"
                className={textInputCls}
              />
            </div>
            <div className="w-full sm:w-auto">
              <label htmlFor="history-verdict-filter" className="sr-only">
                Filter history by verdict
              </label>
              <select
                id="history-verdict-filter"
                value={historyVerdict}
                onChange={(e) => setHistoryVerdict(e.target.value)}
                className={textInputCls}
              >
                <option value="all">All verdicts</option>
                <option value="ok">OK to proceed</option>
                <option value="tolerance">Within tolerance</option>
                <option value="amend">Amend booking</option>
                <option value="hold">Hold</option>
                <option value="incomplete">Incomplete</option>
              </select>
            </div>
            <div className="w-full sm:w-auto">
              <label htmlFor="history-group-filter" className="sr-only">
                Filter history by container group
              </label>
              <select
                id="history-group-filter"
                value={historyGroup}
                onChange={(e) => setHistoryGroup(e.target.value)}
                className={textInputCls}
              >
                <option value="all">All container groups</option>
                {historyGroups.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
                <option value="">No group</option>
              </select>
            </div>
            <button
              type="button"
              onClick={() => void exportHistoryExcel()}
              className="btn-secondary min-h-[52px] w-full rounded-[10px] px-4 py-3 text-base font-semibold sm:w-auto"
            >
              Export to Excel
            </button>
            <button
              type="button"
              onClick={() => void exportWeeklySummary()}
              className="btn-secondary min-h-[52px] w-full rounded-[10px] px-4 py-3 text-base font-semibold sm:w-auto"
            >
              Weekly summary (Excel)
            </button>
            <button
              type="button"
              onClick={() => void handleExportBackup()}
              className="btn-secondary min-h-[52px] w-full rounded-[10px] px-4 py-3 text-base font-semibold sm:w-auto"
            >
              Export backup
            </button>
            <label
              htmlFor="import-backup-file"
              className="btn-secondary inline-flex min-h-[52px] w-full cursor-pointer items-center justify-center rounded-[10px] px-4 py-3 text-base font-semibold sm:w-auto"
            >
              Import backup
            </label>
            <input
              id="import-backup-file"
              type="file"
              accept=".json,application/json"
              className="sr-only"
              aria-label="Choose a backup file to import"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleBackupFile(f);
                e.target.value = "";
              }}
            />
          </div>
          <p className="mt-2 text-sm text-[var(--dim)]">
            Last backup:{" "}
            {v4Settings.data?.lastBackup
              ? new Date(v4Settings.data.lastBackup).toLocaleString("en-GB")
              : "never"}
          </p>
          {backupMsg ? (
            <p className="mt-1 text-sm font-semibold text-[var(--text)]">{backupMsg}</p>
          ) : null}
          {exportMsg ? (
            <p className="mt-2 text-sm text-[var(--dim)]">{exportMsg}</p>
          ) : null}
          {groupTotals ? (
            <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-2">
              <p className="text-base font-extrabold text-[var(--text)]">
                Group “{historyGroup}” — {groupTotals.count} check(s)
              </p>
              <p className="num mt-0.5 text-sm text-[var(--text)]">
                Totals: {fmtVal(groupTotals.pcs, 0)} pcs · {fmtVal(groupTotals.cartons, 0)} cartons ·
                CBM {fmtVal(groupTotals.cbm, 2)} · Net {fmtVal(groupTotals.net, 2)} kg ·
                Gross {fmtVal(groupTotals.gross, 2)} kg
              </p>
              <div className="mt-2 flex flex-wrap items-end gap-2">
                <div>
                  <label htmlFor="group-fit-type" className="text-xs font-semibold text-[var(--dim)]">
                    Container type
                  </label>
                  <select
                    id="group-fit-type"
                    value={groupFitType}
                    onChange={(e) => setGroupFitType(e.target.value)}
                    className={textInputCls}
                  >
                    {CONTAINER_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label htmlFor="group-fit-count" className="text-xs font-semibold text-[var(--dim)]">
                    Containers
                  </label>
                  <input
                    id="group-fit-count"
                    type="number"
                    inputMode="numeric"
                    step="1"
                    min={0}
                    value={groupFitCount}
                    onChange={(e) => setGroupFitCount(e.target.value)}
                    className={inputCls}
                  />
                </div>
              </div>
              {groupFit && groupFit.lines.length > 0 ? (
                <ul className="mt-2 space-y-1 text-sm text-[var(--text)]">
                  {groupFit.lines.map((l) => (
                    <li key={l}>Container fit (group total): {l}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {history.isPending ? (
            <p className="mt-3 text-base text-[var(--dim)]">Loading history…</p>
          ) : history.error ? (
            <p className="mt-3 text-base" style={{ color: "var(--danger)" }}>
              Could not load history. Please reload the page.
            </p>
          ) : (history.data?.checks.length ?? 0) === 0 ? (
            <div className="mt-3 flex flex-col items-start gap-2 py-2">
              <span
                aria-hidden="true"
                className="flex h-10 w-10 items-center justify-center rounded-[10px] text-[var(--accent)]"
                style={{ backgroundColor: "var(--accent-tint)" }}
              >
                <ClipboardList size={19} />
              </span>
              <p className="text-[15px] font-semibold text-[var(--text)]">
                No saved checks yet
              </p>
              <p className="max-w-md text-sm text-[var(--dim)]">
                Saved checks will appear here. Finish a check and tap “Save
                this check” to keep it.
              </p>
              <button
                type="button"
                onClick={handleNew}
                className="btn-teal mt-1 flex min-h-[44px] items-center gap-2 rounded-[10px] px-4 py-2 text-sm font-bold"
              >
                <Plus size={17} aria-hidden="true" />
                New check
              </button>
            </div>
          ) : filteredHistory.length === 0 ? (
            <div className="mt-3 flex flex-col items-start gap-2 py-2">
              <span
                aria-hidden="true"
                className="flex h-10 w-10 items-center justify-center rounded-[10px] text-[var(--accent)]"
                style={{ backgroundColor: "var(--accent-tint)" }}
              >
                <SearchX size={19} />
              </span>
              <p className="text-[15px] font-semibold text-[var(--text)]">
                No saved checks match your search or filter
              </p>
              <p className="max-w-md text-sm text-[var(--dim)]">
                Try a different PO number or factory, or clear the filter to
                see every saved check.
              </p>
              <button
                type="button"
                onClick={() => {
                  setHistorySearch("");
                  setHistoryVerdict("all");
                  setHistoryGroup("all");
                }}
                className="btn-secondary mt-1 min-h-[44px] rounded-[10px] px-4 py-2 text-sm font-semibold"
              >
                Clear search and filter
              </button>
            </div>
          ) : (
            <ul className="mt-3 space-y-3">
              {filteredHistory.map((item: HistoryItem) => (
                <li
                  key={item.id}
                  className="rounded-[14px] border border-[var(--border)] bg-[var(--surface-alt)] p-3"
                >
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] text-[var(--accent)]"
                      style={{ backgroundColor: "var(--accent-tint)" }}
                    >
                      <FileText size={18} />
                    </span>
                    <button
                      type="button"
                      onClick={() => loadMutation.mutate(item.id)}
                      className="min-h-11 min-w-0 flex-1 rounded-lg px-2 py-1 text-left"
                      aria-label={`Open check for PO ${item.poNumber}`}
                    >
                      <span className="block text-base font-bold text-[var(--text)]">
                        PO {item.poNumber}
                        {item.factory ? (
                          <span className="font-normal text-[var(--dim)]">
                            {" "}· {item.factory}
                          </span>
                        ) : null}
                      </span>
                      <span className="block text-sm text-[var(--dim)]">
                        {new Date(item.createdAt).toLocaleString("en-GB", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                        {item.version > 1 ? ` · v${item.version}` : ""}
                        {item.cutOffDate
                          ? ` · Cut-off ${item.cutOffDate} (${cutOffInfo(item.cutOffDate).text})`
                          : ""}
                        {item.containerGroup ? ` · Group: ${item.containerGroup}` : ""}
                        {item.inspectionResult && item.inspectionResult !== "not_yet"
                          ? ` · Inspection: ${INSPECTION_OPTIONS.find((o) => o.value === item.inspectionResult)?.label ?? item.inspectionResult}${item.inspectionDate ? ` (${item.inspectionDate})` : ""}`
                          : ""}
                      </span>
                      {item.status === "handed_over" &&
                      item.inspectionResult !== "pass" ? (
                        <span
                          className="block text-sm font-bold"
                          style={{ color: "var(--danger)" }}
                        >
                          ⚠ Handed over but the inspection result is not Pass.
                        </span>
                      ) : null}
                    </button>
                    {verdictBadge(item)}
                    {item.status === "sent_factory" &&
                    workingDaysBetween(
                      item.statusChangedAt ?? item.createdAt,
                    ) > 2 ? (
                      <span
                        className="rounded-full px-2.5 py-1 text-xs font-bold"
                        style={{
                          color: "var(--warn-ink)",
                          backgroundColor: "var(--warn-bg)",
                          border: "1px solid var(--warn-border)",
                        }}
                      >
                        ⚠ Chase
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-2 flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2">
                    <label
                      htmlFor={`status-${item.id}`}
                      className="text-sm font-semibold text-[var(--dim)]"
                    >
                      Status
                    </label>
                    <select
                      id={`status-${item.id}`}
                      value={item.status}
                      onChange={(e) =>
                        statusMutation.mutate({
                          id: item.id,
                          status: e.target.value as CheckStatus,
                        })
                      }
                      className="min-h-[48px] w-full flex-1 rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-2 py-1 text-base font-semibold text-[var(--text)] sm:min-h-11 sm:text-sm"
                    >
                      {STATUS_OPTIONS.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                    {item.status === "sent_factory" &&
                    workingDaysBetween(
                      item.statusChangedAt ?? item.createdAt,
                    ) > 2 ? (
                      <button
                        type="button"
                        onClick={() => setChaseItem(item)}
                        aria-label={`Write a chase message for PO ${item.poNumber}`}
                        className="min-h-11 rounded-lg px-2 py-1 text-sm font-bold"
                        style={{ color: "var(--warn-ink)" }}
                      >
                        Chase
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => deleteMutation.mutate(item.id)}
                      aria-label={`Delete check for PO ${item.poNumber}`}
                      className="min-h-11 rounded-lg px-2 py-1 text-sm font-semibold text-[var(--danger)]"
                    >
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
        </>
        ) : null}

        {/* Settings — its own view, opened from the sidebar / nav */}
        {view === "settings" ? (
        <>
        <button
          type="button"
          onClick={() => setView("check")}
          className="btn-secondary no-print mt-5 min-h-11 rounded-[10px] px-4 py-2 text-base font-semibold"
        >
          ← Back to check
        </button>
        {/* Settings (Version 3) */}
        <section className={`no-print mt-6 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)]`}>
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            Settings
          </h2>
          <p className="text-sm text-[var(--dim)]">সেটিংস</p>

          <h3 className="mt-4 text-base font-bold text-[var(--text)]">
            Air volumetric weight factor
          </h3>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            Volumetric weight = CBM × this factor (kg per CBM, standard 167).
            When the volumetric weight is more than the gross weight, the
            result warns you — air freight is charged on the higher weight.
          </p>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="volumetric-factor" className="text-xs font-semibold text-[var(--dim)]">
                Factor (kg per CBM)
              </label>
              <input
                id="volumetric-factor"
                type="number"
                inputMode="decimal"
                step="any"
                min={1}
                value={volumetricDraft !== "" ? volumetricDraft : String(volumetricFactor)}
                onChange={(e) => setVolumetricDraft(e.target.value)}
                className={inputCls}
              />
            </div>
            <button
              type="button"
              onClick={() => {
                const n = parseNum(volumetricDraft !== "" ? volumetricDraft : String(volumetricFactor));
                if (n != null && n > 0) volumetricMutation.mutate(n);
              }}
              className="btn-primary min-h-[48px] rounded-[10px] px-4 py-2 text-base font-bold"
            >
              Save factor
            </button>
          </div>

          <h3 className="mt-5 text-base font-bold text-[var(--text)]">
            Factory layouts
          </h3>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            When you confirm an uploaded packing list, the app remembers where
            that factory's figures are in its files, so the next upload is
            read the same way. The confirm screen is still shown every time.
          </p>
          {layoutsQuery.isPending ? (
            <p className="mt-2 text-base text-[var(--dim)]">Loading layouts…</p>
          ) : (layoutsQuery.data?.layouts.length ?? 0) === 0 ? (
            <p className="mt-2 text-base text-[var(--dim)]">
              No factory layouts saved yet. They appear here after you confirm
              an uploaded packing list file.
            </p>
          ) : (
            <ul className="mt-2 divide-y divide-[var(--border)]">
              {(layoutsQuery.data?.layouts ?? []).map((l) => {
                let sheet = "";
                try {
                  sheet = (JSON.parse(l.layoutJson) as FactoryLayout).sheetName;
                } catch {
                  sheet = "";
                }
                return (
                  <li key={l.factory} className="flex items-center gap-2 py-2">
                    <span className="flex-1 text-base text-[var(--text)]">
                      <span className="font-bold">{l.factory}</span>
                      {sheet ? (
                        <span className="block text-sm text-[var(--dim)]">
                          Sheet “{sheet}” · saved{" "}
                          {new Date(l.updatedAt).toLocaleDateString("en-GB", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}
                        </span>
                      ) : null}
                    </span>
                    <button
                      type="button"
                      onClick={() => deleteLayoutMutation.mutate(l.factory)}
                      aria-label={`Delete saved layout for ${l.factory}`}
                      className="min-h-11 rounded-lg px-3 py-2 text-sm font-semibold text-[var(--danger)]"
                    >
                      Delete
                    </button>
                  </li>
                );
              })}
            </ul>
          )}

          <h3 className="mt-5 text-base font-bold text-[var(--text)]">
            Container capacities (typical)
          </h3>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            Used by the container fit check. These are typical values — change
            them if your forwarder uses different limits.
          </p>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {CONTAINER_TYPES.map((t) => {
              const cap = (capacityDraft ?? capacities)[t];
              return (
                <div
                  key={t}
                  className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-3"
                >
                  <p className="text-base font-bold text-[var(--text)]">{t}</p>
                  <label
                    htmlFor={`cap-cbm-${t}`}
                    className="mt-2 block text-sm font-semibold text-[var(--text)]"
                  >
                    Capacity (CBM)
                  </label>
                  <input
                    id={`cap-cbm-${t}`}
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min={0}
                    value={cap ? String(cap.cbm) : ""}
                    onChange={(e) => {
                      const v = parseNum(e.target.value);
                      setCapacityDraft((prev) => {
                        const base = prev ?? capacities;
                        const cur = base[t] ?? { cbm: 0, grossKg: 0 };
                        return {
                          ...base,
                          [t]: { ...cur, cbm: v ?? 0 },
                        };
                      });
                    }}
                    className={inputCls}
                  />
                  <label
                    htmlFor={`cap-kg-${t}`}
                    className="mt-2 block text-sm font-semibold text-[var(--text)]"
                  >
                    Max gross weight (kg)
                  </label>
                  <input
                    id={`cap-kg-${t}`}
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min={0}
                    value={cap ? String(cap.grossKg) : ""}
                    onChange={(e) => {
                      const v = parseNum(e.target.value);
                      setCapacityDraft((prev) => {
                        const base = prev ?? capacities;
                        const cur = base[t] ?? { cbm: 0, grossKg: 0 };
                        return {
                          ...base,
                          [t]: { ...cur, grossKg: v ?? 0 },
                        };
                      });
                    }}
                    className={inputCls}
                  />
                </div>
              );
            })}
          </div>
          <button
            type="button"
            disabled={capacityMutation.isPending}
            onClick={() =>
              capacityMutation.mutate(
                JSON.stringify(capacityDraft ?? capacities),
              )
            }
            className="btn-secondary mt-3 min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold disabled:opacity-60"
          >
            {capacityMutation.isPending ? "Saving…" : "Save capacities"}
          </button>
          {settingsMsg ? (
            <p className="mt-2 text-sm text-[var(--dim)]">{settingsMsg}</p>
          ) : null}
        </section>
        </>
        ) : null}

        {view === "check" ? (
        <>
        {/* How to use */}
        <section className={`no-print mt-6 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] ${stepCls(6)}`}>
          <h2 className="font-display text-lg font-bold text-[var(--text)]">How to use</h2>
          <ol className="mt-2 list-decimal space-y-1.5 pl-5 text-base text-[var(--text)]">
            <li>Pick the factory, type the PO number and order qty. Buyer is Payperwear by default.</li>
            <li>
              Type the dummy / booking figures and the final figures — or upload a
              CSV / Excel file, or paste figures from an email or WhatsApp message.
              Uploads and pastes always show a confirm screen first; nothing is
              filled without your OK. Uploading a factory packing list Excel
              file as the Final figures also runs the detail-row check (sums,
              carton ranges, sizes, CBM and document errors) before you confirm.
            </li>
            <li>
              Read the verdict box. Green means OK to proceed. “Incomplete” means a
              figure is blank, zero, or gross weight is less than net weight.
              Check the sanity checks for possible typing mistakes.
            </li>
            <li>
              Tap “Save this check” to keep it in history. If the same PO is
              already saved, you choose: update the existing check or save a new
              version. Both stay in history.
            </li>
            <li>
              Copy Draft A (factory) or Draft B (buyer), paste it into your email,
              check it, and send it yourself. This app never sends email. Or copy
              the short WhatsApp summary.
            </li>
            <li>
              Use “Download PDF report”, “Download report” or “Copy report” for your
              file. In history you can search, filter by verdict, set a status,
              and export everything to Excel.
            </li>
          </ol>
        </section>
        </>
        ) : null}
        <footer className="no-print mt-10 border-t border-[var(--hairline)] pt-4 pb-2 text-center">
          <p className="num text-xs text-[var(--muted)]">{BUILD_STAMP}</p>
        </footer>
      </main>
      </div>

      {/* Sticky phone wizard bar */}
      <div className="no-print fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border)] bg-[var(--surface)] px-3 pb-[env(safe-area-inset-bottom)] pt-2 shadow-[var(--shadow)] md:hidden">
        <div className="mx-auto flex max-w-3xl gap-2">
          {view !== "check" ? (
            <button
              type="button"
              onClick={() => setView("check")}
              className="btn-primary min-h-[52px] flex-1 rounded-[10px] px-3 py-2 text-base font-bold"
            >
              ← Back to check
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => goStep(wizardStep - 1)}
                disabled={wizardStep <= 1}
                className="btn-secondary min-h-[52px] flex-1 rounded-[10px] px-3 py-2 text-base font-semibold disabled:opacity-50"
              >
                ← Back
              </button>
              {wizardStep === 5 ? (
                <>
                  <button
                    type="button"
                    onClick={handleSave}
                    disabled={saving}
                    className="btn-primary min-h-[52px] flex-1 rounded-[10px] px-3 py-2 text-base font-bold disabled:opacity-60"
                  >
                    {saving ? "Saving…" : "Save check"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void downloadPdf()}
                    className="btn-secondary min-h-[52px] flex-1 rounded-[10px] px-3 py-2 text-base font-semibold"
                  >
                    Report (PDF)
                  </button>
                </>
              ) : null}
              {wizardStep < 6 ? (
                <button
                  type="button"
                  onClick={() => goStep(wizardStep + 1)}
                  className="btn-primary min-h-[52px] flex-1 rounded-[10px] px-3 py-2 text-base font-bold"
                >
                  Next →
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleSave}
                  disabled={saving}
                  className="btn-primary min-h-[52px] flex-1 rounded-[10px] px-3 py-2 text-base font-bold disabled:opacity-60"
                >
                  {saving ? "Saving…" : "Save check"}
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {pendingImport ? (
        <ImportConfirmDialog
          pending={pendingImport}
          onConfirm={confirmImport}
          onCancel={() => setPendingImport(null)}
        />
      ) : null}

      {pendingDetail ? (
        <DetailConfirmDialog
          result={pendingDetail.result}
          source={pendingDetail.source}
          typedOrderQty={orderQty}
          onConfirm={confirmDetail}
          onCancel={() => setPendingDetail(null)}
        />
      ) : null}

      {pendingMulti ? (
        <MultiConfirmDialog
          multi={pendingMulti.multi}
          target={pendingMulti.target}
          typedOrderQty={orderQty}
          onConfirm={(prevMap, orderChoice) =>
            void confirmMulti(prevMap, orderChoice)
          }
          onCancel={cancelPendingMulti}
        />
      ) : null}

      {invoiceDup ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="Invoice number already used under a different PO"
        >
          <div className="w-full max-w-md rounded-[var(--radius)] bg-[var(--surface)] p-5">
            <h2 className="font-display text-lg font-bold text-[var(--text)]">
              Invoice {invoiceNo.trim()} is already used
            </h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              This invoice number exists in History under a different PO.
              Open the existing check, or save this one anyway.
            </p>
            <div className="mt-4 flex flex-col gap-2">
              {invoiceDup.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => {
                    setInvoiceDup(null);
                    loadMutation.mutate(m.id);
                  }}
                  className="btn-primary min-h-[52px] rounded-[10px] px-4 py-3 text-left text-base font-bold"
                >
                  Open existing — PO {m.poNumber}
                  <span className="block text-xs font-semibold">
                    {m.factory || "—"} · saved{" "}
                    {new Date(m.createdAt).toLocaleString("en-GB", {
                      day: "numeric",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </button>
              ))}
              <button
                type="button"
                onClick={handleSaveAnywayAfterInvoiceDup}
                className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
              >
                Save anyway
              </button>
              <button
                type="button"
                onClick={() => setInvoiceDup(null)}
                className="min-h-12 rounded-lg px-4 py-3 text-base font-semibold text-[var(--dim)]"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {pendingBackupImport ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="Restore backup"
        >
          <div className="w-full max-w-md rounded-[var(--radius)] bg-[var(--surface)] p-5">
            <h2 className="font-display text-lg font-bold text-[var(--text)]">
              Restore this backup?
            </h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Backup exported{" "}
              {new Date(pendingBackupImport.exportedAt).toLocaleString("en-GB")}.
              It holds {pendingBackupImport.checkCount} check(s) and{" "}
              {pendingBackupImport.layoutCount} factory layout(s), plus the
              settings and signature. Checks already in History (same PO and
              save time) are skipped — nothing is deleted.
            </p>
            <div className="mt-4 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => void handleImportBackup()}
                className="btn-primary min-h-[52px] rounded-[10px] px-5 py-3 text-lg font-bold"
              >
                Restore backup
              </button>
              <button
                type="button"
                onClick={() => setPendingBackupImport(null)}
                className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {chaseItem ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label={`Chase message for PO ${chaseItem.poNumber}`}
        >
          <div className="w-full max-w-md rounded-[var(--radius)] bg-[var(--surface)] p-5 shadow-[var(--shadow)]">
            <h2 className="font-display text-lg font-bold text-[var(--text)]">
              Chase — PO {chaseItem.poNumber}
            </h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              This check has been “Sent to factory” for more than 2 working
              days. Copy this follow-up message and send it yourself — nothing
              is sent from this app.
            </p>
            <label htmlFor="chase-text" className="sr-only">
              Chase message text
            </label>
            <textarea
              id="chase-text"
              readOnly
              rows={7}
              value={chaseDraftFor(chaseItem)}
              className="mt-3 w-full rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-3.5 py-3 text-base leading-relaxed text-[var(--text)]"
            />
            <div className="mt-3 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => void copyText(chaseDraftFor(chaseItem), "chase")}
                className="btn-primary min-h-[52px] rounded-[10px] px-5 py-3 text-lg font-bold"
              >
                {copied === "chase" ? "Copied" : "Copy chase message"}
              </button>
              <button
                type="button"
                onClick={() => setChaseItem(null)}
                className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {dupChoices ? (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-label="This PO is already in history"
        >
          <div className="w-full max-w-md rounded-[var(--radius)] bg-[var(--surface)] p-5">
            <h2 className="font-display text-lg font-bold text-[var(--text)]">
              PO {poNumber.trim()} is already in History
            </h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Update the existing check with the figures on screen, or save as a
              new version? All history entries are kept either way.
            </p>
            <div className="mt-4 flex flex-col gap-2">
              {dupChoices.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => handleUpdateExisting(m.id)}
                  className="btn-primary min-h-[52px] rounded-[10px] px-4 py-3 text-left text-base font-bold"
                >
                  Update existing check
                  <span className="block text-xs font-semibold">
                    {m.factory || "—"} · saved{" "}
                    {new Date(m.createdAt).toLocaleString("en-GB", {
                      day: "numeric",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                    {m.version > 1 ? ` · now v${m.version}` : ""}
                  </span>
                </button>
              ))}
              <button
                type="button"
                onClick={handleSaveAsNew}
                className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
              >
                Save as new version
              </button>
              <button
                type="button"
                onClick={() => setDupChoices(null)}
                className="min-h-12 rounded-lg px-4 py-3 text-base font-semibold text-[var(--dim)]"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
