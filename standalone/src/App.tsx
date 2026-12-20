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
  LAYOUT_VERSION,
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
    aliases: ["netweight", "netwt", "netweightkg", "nweight", "totalnetweight", "nettweight", "nwt", "net", "nw", "nett"],
  },
  {
    key: "grossWeight",
    label: "Gross weight",
    bn: "গ্রস ওজন",
    unit: "kg",
    decimals: 2,
    dummyField: "dummyGrossWeight",
    finalField: "finalGrossWeight",
    aliases: ["grossweight", "grosswt", "grossweightkg", "gweight", "totalgrossweight", "gwt", "gross", "gw"],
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

// Clearly generic dummy sample, loaded only when the user taps
// "Load sample data" — the form itself opens blank (or with the
// user's own saved draft / Settings defaults). No real shipment
// data belongs in this constant.
const SAMPLE = {
  poNumber: "PO-0000",
  factory: "Example Factory",
  buyer: "Example Buyer",
  invoiceNo: "INV-0000",
  orderQty: "10,000",
  dummy: {
    shipQty: "10000",
    cartons: "200",
    cbm: "12.50",
    netWeight: "2500.00",
    grossWeight: "2750.00",
  } as FigureSet,
  final: {
    shipQty: "9980",
    cartons: "200",
    cbm: "12.48",
    netWeight: "2495.00",
    grossWeight: "2744.50",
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
const BUILD_STAMP = "Build 2026-12-16 · v5.2";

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

// Input display form: thousands commas (9,980) with the figure's own
// decimals — applied on blur, while editing stays raw.
function fmtInputCommas(n: number, decimals: number): string {
  return n.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

const MONTHS_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

// One date format everywhere: "5 Dec 2026" (inputs keep the native
// picker; every display converts through here).
function fmtDateDisplay(iso: string | null | undefined): string {
  if (!iso) return "—";
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m && m[1] && m[2] && m[3]) {
    const mon = MONTHS_SHORT[Number(m[2]) - 1] ?? m[2];
    return `${Number(m[3])} ${mon} ${m[1]}`;
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()] ?? ""} ${d.getFullYear()}`;
}

// "5 Dec 2026, 13:55" — for timestamps such as the last-backup line.
function fmtDateTimeDisplay(iso: string | null | undefined): string {
  if (!iso) return "never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()] ?? ""} ${d.getFullYear()}, ${hh}:${mm}`;
}

// Sanity values print with 2 decimals; per-piece weights (kg/piece)
// keep 3 decimals and are labelled by their row name.
function sanityDecimals(key: string): number {
  return key.includes("PerPiece") ? 3 : 2;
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
  // A single pasted line can carry several figures separated by " / "
  // ("Ship qty: 9,980 / Cartons: 200 / Net: 2,495.00 / Gross:
  // 2,744.50") — split those into segments first, so each segment is
  // read as its own "label: value" pair. Slashes without surrounding
  // spaces (dates, invoice numbers) are never split.
  const segments: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    for (const seg of line.split(/\s+\/\s+/)) {
      const s = seg.trim();
      if (s !== "") segments.push(s);
    }
  }
  for (const t of segments) {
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
  // One-line formats the line splitter cannot split, e.g.
  // "Ship 9,980 cartons: 200 CBM 12.48 NW 2495.00 GW 2744.50":
  // scan the whole text for any figure not already found, using the
  // long labels and the short abbreviations (NW / GW / N.Wt / G.Wt /
  // CTN / PCS). Long labels run first so "Net weight" wins over "NW".
  const NUM = "([\\d,]+(?:\\.\\d+)?)";
  const scans: { key: FigureKey | "orderQty"; re: RegExp }[] = [
    { key: "orderQty", re: new RegExp(`order\\s*(?:qty|quantity)\\s*[:=]?\\s*${NUM}`, "i") },
    { key: "netWeight", re: new RegExp(`net\\s*(?:weight|wt)\\.?\\s*[:=]?\\s*${NUM}`, "i") },
    { key: "grossWeight", re: new RegExp(`gross\\s*(?:weight|wt)\\.?\\s*[:=]?\\s*${NUM}`, "i") },
    // Bare labels, as factories often write them: "Net: 14,875.40",
    // "Nett: …", "Gross: 16,395.80". The colon is required so a bare
    // word in prose never becomes a figure.
    { key: "netWeight", re: new RegExp(`\\bnett?\\s*[:=]\\s*${NUM}`, "i") },
    { key: "grossWeight", re: new RegExp(`\\bgross\\s*[:=]\\s*${NUM}`, "i") },
    { key: "shipQty", re: new RegExp(`ship\\s*(?:qty|quantity)?\\s*[:=]?\\s*${NUM}`, "i") },
    { key: "cartons", re: new RegExp(`(?:cartons?|ctns?)\\s*[:=]?\\s*${NUM}`, "i") },
    { key: "cbm", re: new RegExp(`cbm\\s*[:=]?\\s*${NUM}`, "i") },
    { key: "netWeight", re: new RegExp(`\\bn\\.?\\s?wt\\.?\\s*[:=]?\\s*${NUM}`, "i") },
    { key: "grossWeight", re: new RegExp(`\\bg\\.?\\s?wt\\.?\\s*[:=]?\\s*${NUM}`, "i") },
    { key: "netWeight", re: new RegExp(`\\bnw\\s*[:=]\\s*${NUM}`, "i") },
    { key: "grossWeight", re: new RegExp(`\\bgw\\s*[:=]\\s*${NUM}`, "i") },
    { key: "netWeight", re: new RegExp(`\\bnw\\s+${NUM}`, "i") },
    { key: "grossWeight", re: new RegExp(`\\bgw\\s+${NUM}`, "i") },
  ];
  for (const { key, re } of scans) {
    if (key === "orderQty") {
      if (parsed.orderQty == null) {
        const m = text.match(re);
        if (m && m[1] && parseNum(m[1]) != null) {
          parsed.orderQty = m[1].replace(/,/g, "");
        }
      }
      continue;
    }
    if (parsed.figures[key] != null) continue;
    const m = text.match(re);
    if (m && m[1] && parseNum(m[1]) != null) {
      parsed.figures[key] = m[1].replace(/,/g, "");
    }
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

// Default typing-mistake sensitivity; the live value comes from
// Settings (Fix 31d, default 5%, range 1–50).
const SANITY_THRESHOLD_PCT = 5;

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
  thresholdPct: number = SANITY_THRESHOLD_PCT,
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
    suspicious: changePct != null && Math.abs(changePct) >= thresholdPct,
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
  // Typing-mistake sensitivity from Settings (Fix 31d).
  sanityThresholdPct: number = SANITY_THRESHOLD_PCT,
): Analysis {
  const issues: Issue[] = [];
  const incompleteReasons: string[] = [];
  const orderQtyNum = parseNum(orderQtyRaw);

  if (poNumber.trim() === "") incompleteReasons.push("PO number is blank.");
  if (factory.trim() === "") incompleteReasons.push("Factory is not selected.");
  if (orderQtyNum == null) {
    incompleteReasons.push("Order qty is blank.");
  } else if (orderQtyNum < 0) {
    incompleteReasons.push("Order qty is negative — enter 0 or more.");
  } else if (orderQtyNum === 0) {
    incompleteReasons.push("Order qty is zero — please type the real order qty.");
  }

  const rows: RowResult[] = FIELD_DEFS.map((def) => {
    const d = parseNum(dummy[def.key]);
    const f = parseNum(fin[def.key]);
    if (d == null) {
      incompleteReasons.push(`Booking ${def.label.toLowerCase()} is blank.`);
    } else if (d < 0) {
      incompleteReasons.push(`Booking ${def.label.toLowerCase()} is negative — enter 0 or more.`);
    } else if (d <= 0) {
      incompleteReasons.push(`Booking ${def.label.toLowerCase()} is zero — please check the figure.`);
    }
    if (f == null) {
      incompleteReasons.push(`Final ${def.label.toLowerCase()} is blank.`);
    } else if (f < 0) {
      incompleteReasons.push(`Final ${def.label.toLowerCase()} is negative — enter 0 or more.`);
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
      `Booking gross weight (${fmtVal(dGross, 2)} kg) is less than booking net weight (${fmtVal(dNet, 2)} kg) — that cannot be right.`,
    );
  }
  if (fNet != null && fGross != null && fGross < fNet) {
    incompleteReasons.push(
      `Final gross weight (${fmtVal(fGross, 2)} kg) is less than final net weight (${fmtVal(fNet, 2)} kg) — that cannot be right.`,
    );
  }
  // Fix 6 cross-checks: a zero quantity beside a positive carton count
  // is internally inconsistent — name both figures.
  const xDShip = parseNum(dummy.shipQty);
  const xDCart = parseNum(dummy.cartons);
  const xDCbm = parseNum(dummy.cbm);
  const xFShip = parseNum(fin.shipQty);
  const xFCart = parseNum(fin.cartons);
  const xFCbm = parseNum(fin.cbm);
  if (xDShip === 0 && xDCart != null && xDCart > 0) {
    incompleteReasons.push(
      `Booking ship qty is 0 but cartons is ${fmtVal(xDCart, 0)} — one of them looks wrong.`,
    );
  }
  if (xDCbm === 0 && xDCart != null && xDCart > 0) {
    incompleteReasons.push(
      `Booking CBM is 0 but cartons is ${fmtVal(xDCart, 0)} — one of them looks wrong.`,
    );
  }
  if (xFShip === 0 && xFCart != null && xFCart > 0) {
    incompleteReasons.push(
      `Final ship qty is 0 but cartons is ${fmtVal(xFCart, 0)} — one of them looks wrong.`,
    );
  }
  if (xFCbm === 0 && xFCart != null && xFCart > 0) {
    incompleteReasons.push(
      `Final CBM is 0 but cartons is ${fmtVal(xFCart, 0)} — one of them looks wrong.`,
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
    sanityRow("netPerPiece", "Net weight per piece", "kg", ratio(dNet, dShip), ratio(fNet, fShip), sanityThresholdPct),
    sanityRow("grossPerCarton", "Gross weight per carton", "kg", ratio(dGross, dCtn), ratio(fGross, fCtn), sanityThresholdPct),
    sanityRow("cbmPerCarton", "CBM per carton", "m³", ratio(dCbm, dCtn), ratio(fCbm, fCtn), sanityThresholdPct),
    sanityRow("pcsPerCarton", "Pieces per carton", "pcs", ratio(dShip, dCtn), ratio(fShip, fCtn), sanityThresholdPct),
  ];
  const sanityWarnings: string[] = [];
  for (const s of sanity) {
    if (s.suspicious && s.changePct != null) {
      const dec = sanityDecimals(s.key);
      const text = `Possible typing mistake: ${s.label.toLowerCase()} changed by ${fmtPct(s.changePct)} (booking ${s.dummy == null ? "—" : s.dummy.toFixed(dec)} ${s.unit} → final ${s.final == null ? "—" : s.final.toFixed(dec)} ${s.unit}). Please re-check the figures.`;
      sanityWarnings.push(text);
      issues.push({ text, blocking: false });
    }
  }
  // Absurd absolute values (Fix 6): ratios no real garment shipment
  // reaches — named warnings, shown in the one Warnings box.
  const fGrossPerCarton = ratio(fGross, fCtn);
  if (fGrossPerCarton != null && fGrossPerCarton > 500) {
    const text = `Gross weight per carton is ${fmtVal(fGrossPerCarton, 2)} kg — over 500 kg per carton is not realistic; please re-check the gross weight and cartons.`;
    sanityWarnings.push(text);
    issues.push({ text, blocking: false });
  }
  const fNetPerPiece = ratio(fNet, fShip);
  if (fNetPerPiece != null && fNetPerPiece > 5) {
    const text = `Net weight per piece is ${fNetPerPiece.toFixed(3)} kg — over 5 kg per piece is not realistic for garments; please re-check the net weight and ship qty.`;
    sanityWarnings.push(text);
    issues.push({ text, blocking: false });
  }
  if (fNetPerPiece != null && fNetPerPiece > 0 && fNetPerPiece < 0.01) {
    const text = `Net weight per piece is ${fNetPerPiece.toFixed(3)} kg — under 0.01 kg per piece is not realistic; please re-check the net weight and ship qty.`;
    sanityWarnings.push(text);
    issues.push({ text, blocking: false });
  }

  // ----- changed figures ----------------------------------------------------
  let anyChange = false;
  for (const row of rows) {
    if (row.changed && row.diff != null) {
      anyChange = true;
      const unit = row.def.unit ? ` ${row.def.unit}` : "";
      issues.push({
        text: `${row.def.label} changed: ${fmtVal(row.dummy, row.def.decimals)}${unit} (booking) → ${fmtVal(row.final, row.def.decimals)}${unit} (final), difference ${fmtDiff(row.diff, row.def.decimals)}${unit}.`,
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
      text: `Booking ship qty ${fmtVal(dShip, 0)} pcs was also more than order qty ${fmtVal(orderQtyNum, 0)} pcs (+${fmtVal(dShip - orderQtyNum, 0)} pcs).`,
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
      <span className="bn-label block text-xs font-normal text-[var(--muted)]">{bn}</span>
    </label>
  );
}

// Inline figure-input validation (Fix 6): letters are never silently
// cleared — they stay visible with a "Numbers only" message — and a
// negative value is rejected with "Enter 0 or more".
function figureInputError(raw: string): string | null {
  const t = raw.trim();
  if (t === "") return null;
  if (!/^-?[\d,]*\.?\d*$/.test(t) || parseNum(t) == null) {
    return "Numbers only";
  }
  const n = parseNum(t);
  if (n != null && n < 0) return "Enter 0 or more";
  return null;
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
                type="text"
                inputMode="decimal"
                placeholder="—"
                value={value}
                aria-invalid={figureInputError(value) != null}
                onChange={(e) => onChange(def.key, e.target.value)}
                onBlur={(e) => {
                  // On blur the value displays with thousands commas
                  // (9,980) and the figure's own decimals (12.48,
                  // never 60.569999…); editing stays raw.
                  const n = parseNum(e.target.value);
                  if (n != null && n >= 0) {
                    onChange(def.key, fmtInputCommas(n, def.decimals));
                  }
                }}
                className={`num mt-1.5 min-h-[48px] w-full rounded-[10px] border-[1.5px] px-3.5 py-2.5 text-base font-semibold text-[var(--text)] ${
                  value.trim() === "" || figureInputError(value) != null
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
              {figureInputError(value) != null ? (
                <p className="mt-1 text-xs font-semibold text-[var(--danger)]" role="alert">
                  {figureInputError(value)}
                </p>
              ) : hl ? (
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

// Dialog shell behaviour (Fix 21): Esc = Cancel, focus moves into the
// dialog when it opens and Tab stays trapped inside it; focus returns
// to the element that opened the dialog when it closes.
function useDialogShell(onCancel: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const prevFocus = document.activeElement as HTMLElement | null;
    const focusables = () =>
      Array.from(
        node.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => !el.hasAttribute("disabled"));
    const first = focusables()[0];
    if (first) first.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancelRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const els = focusables();
      if (els.length === 0) return;
      const firstEl = els[0];
      const lastEl = els[els.length - 1];
      if (e.shiftKey && document.activeElement === firstEl) {
        e.preventDefault();
        lastEl?.focus();
      } else if (!e.shiftKey && document.activeElement === lastEl) {
        e.preventDefault();
        firstEl?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prevFocus?.focus?.();
    };
  }, []);
  return ref;
}

// Small centred dialog used for confirms (delete, override, backup…).
function ModalShell({
  label,
  onCancel,
  children,
}: {
  label: string;
  onCancel: () => void;
  children: React.ReactNode;
}) {
  const ref = useDialogShell(onCancel);
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label={label}
    >
      <div
        ref={ref}
        className="max-h-[88vh] w-full overflow-y-auto rounded-[var(--radius)] bg-[var(--surface)] p-5 pb-8 shadow-[var(--shadow)] sm:max-w-md"
      >
        {children}
      </div>
    </div>
  );
}

// v5.1 Fix 6: the "Check these numbers" strip at the top of every
// upload confirm dialog — the five figures about to be filled, large
// enough to verify against the factory's own message in seconds,
// before the grouped detail below. Multi-style files also show the
// style count next to the heading (the Ship qty shown is the total).
function KeyNumbersStrip({
  shipQty,
  cartons,
  cbm,
  netWeight,
  grossWeight,
  styleCount,
  wide,
}: {
  shipQty: number | null;
  cartons: number | null;
  cbm: number | null;
  netWeight: number | null;
  grossWeight: number | null;
  styleCount?: number;
  // The multi-style dialog is wide enough for one row of five on
  // desktop; the narrower dialogs keep three columns so a value like
  // 14,875.40 is never truncated.
  wide?: boolean;
}) {
  const cells: { label: string; value: string }[] = [
    { label: "Ship qty", value: shipQty != null ? fmtVal(shipQty, 0) : "Not found" },
    { label: "Cartons", value: cartons != null ? fmtVal(cartons, 0) : "Not found" },
    { label: "CBM", value: cbm != null ? fmtVal(cbm, 2) : "Not found" },
    { label: "Net", value: netWeight != null ? fmtVal(netWeight, 2) : "Not found" },
    { label: "Gross", value: grossWeight != null ? fmtVal(grossWeight, 2) : "Not found" },
  ];
  return (
    <div
      className="mt-3 rounded-[var(--radius)] border px-3.5 py-3"
      style={{ borderColor: "var(--accent)", backgroundColor: "var(--accent-tint)" }}
      aria-label="Check these numbers"
    >
      <p className="flex flex-wrap items-baseline gap-x-2 text-base font-extrabold text-[var(--text)]">
        Check these numbers
        {styleCount != null && styleCount > 0 ? (
          <span className="text-sm font-bold text-[var(--accent)]">
            {styleCount} style{styleCount === 1 ? "" : "s"}
          </span>
        ) : null}
      </p>
      <div
        className={`mt-2 grid grid-cols-3 gap-x-3 gap-y-2 ${wide ? "sm:grid-cols-5" : ""}`}
      >
        {cells.map((c) => (
          <div key={c.label} className="min-w-0">
            <p className="text-xs font-bold uppercase tracking-wide text-[var(--dim)]">
              {c.label}
            </p>
            <p className="num truncate text-xl font-extrabold text-[var(--text)]" title={c.value}>
              {c.value}
            </p>
          </div>
        ))}
      </div>
    </div>
  );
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
  const shellRef = useDialogShell(onCancel);
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Confirm figures read from file"
    >
      <div
        ref={shellRef}
        className="flex h-full w-full flex-col bg-[var(--surface)] shadow-[var(--shadow)] sm:h-auto sm:max-h-[85vh] sm:max-w-md sm:rounded-[var(--radius)]"
      >
        <div className="flex-1 overflow-y-auto p-5 pb-8">
        <h2 className="font-display text-lg font-bold text-[var(--text)]">
          Check the figures before using them
        </h2>
        <p className="mt-1 text-sm text-[var(--dim)]">
          Read from {pending.source} for the{" "}
          {pending.target === "dummy" ? "Booking (dummy)" : "Final"} figures.
          Nothing was guessed — a figure is only filled when it was found.
          Please confirm each number is correct.
        </p>
        <KeyNumbersStrip
          shipQty={parseNum(parsed.figures.shipQty ?? "")}
          cartons={parseNum(parsed.figures.cartons ?? "")}
          cbm={parseNum(parsed.figures.cbm ?? "")}
          netWeight={parseNum(parsed.figures.netWeight ?? "")}
          grossWeight={parseNum(parsed.figures.grossWeight ?? "")}
        />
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
        </div>
        <div className="border-t border-[var(--border)] bg-[var(--surface)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
          <div className="flex flex-col gap-2">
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
  const shellRef = useDialogShell(onCancel);
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Detail check results"
    >
      <div
        ref={shellRef}
        className="flex h-full w-full flex-col bg-[var(--surface)] shadow-[var(--shadow)] sm:h-auto sm:max-h-[88vh] sm:max-w-lg sm:rounded-[var(--radius)]"
      >
        <div className="flex-1 overflow-y-auto p-5 pb-8">
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            Detail check — {source}
          </h2>
          {result.recognised ? (
            <KeyNumbersStrip
              shipQty={parseNum(result.figures.shipQty ?? "")}
              cartons={parseNum(result.figures.cartons ?? "")}
              cbm={parseNum(result.figures.cbm ?? "")}
              netWeight={parseNum(result.figures.netWeight ?? "")}
              grossWeight={parseNum(result.figures.grossWeight ?? "")}
            />
          ) : null}
          <details className="mt-1">
            <summary className="min-h-[44px] cursor-pointer py-2 text-sm font-semibold text-[var(--accent)]">
              Parser details
            </summary>
            <p className="num text-xs text-[var(--dim)]">
              {result.debug
                ? result.debug.text
                : "Parser: no detail table recognised in this file"}
            </p>
          </details>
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
  layoutNote,
  onReReadFresh,
  onConfirm,
  onCancel,
}: {
  multi: MultiStyleResult;
  target: "dummy" | "final";
  typedOrderQty: string;
  layoutNote?: string | null;
  onReReadFresh?: () => void;
  onConfirm: (
    prevMap: Record<string, string>,
    orderChoice: "typed" | "file",
  ) => void;
  onCancel: () => void;
}) {
  const shellRef = useDialogShell(onCancel);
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
      <div
        ref={shellRef}
        className="flex h-full w-full flex-col bg-[var(--surface)] shadow-[var(--shadow)] sm:h-auto sm:max-h-[88vh] sm:max-w-2xl sm:rounded-[var(--radius)]"
      >
        <div className="flex-1 overflow-y-auto p-5 pb-8">
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            {target === "final" ? "Final" : "Booking (dummy)"} packing list —{" "}
            {multi.styles.length} style{multi.styles.length === 1 ? "" : "s"} detected
            <span className="bn-label block text-sm font-normal text-[var(--muted)]">
              একাধিক স্টাইলের প্যাকিং লিস্ট
            </span>
          </h2>
          <KeyNumbersStrip
            shipQty={t.seaQty}
            cartons={t.cartons}
            cbm={t.cbm}
            netWeight={t.netWeight}
            grossWeight={t.grossWeight}
            styleCount={multi.styles.length}
            wide
          />
          <details className="mt-1">
            <summary className="min-h-[44px] cursor-pointer py-2 text-sm font-semibold text-[var(--accent)]">
              Parser details
            </summary>
            <p className="num text-xs text-[var(--dim)]">{multi.debugText}</p>
            {multi.styles.map((s) => (
              <p key={s.sheetName} className="num mt-0.5 text-xs text-[var(--dim)]">
                {s.styleName}: {s.result.debug ? s.result.debug.text : "Parser: no debug"}
              </p>
            ))}
          </details>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Every style sheet in the workbook was checked. Please read each
            style, then choose. Nothing is guessed.
          </p>
          {multi.styles.length > 1 ? (
            <nav aria-label="Jump to a style" className="mt-2 flex flex-wrap gap-1.5">
              {multi.styles.map((s) => (
                <a
                  key={s.sheetName}
                  href={`#style-sec-${s.sheetName.replace(/[^a-zA-Z0-9]+/g, "-")}`}
                  className="inline-flex min-h-[44px] items-center rounded-full border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-1.5 text-[13px] font-semibold text-[var(--accent)]"
                >
                  {s.styleName}
                </a>
              ))}
            </nav>
          ) : null}
          {multi.styles.length > 0 &&
          multi.styles.every((s) => s.result.lines.every((l) => l.ok)) &&
          multi.unreadableSheets.length === 0 ? (
            <p className="mt-2 text-base font-bold" style={{ color: "var(--ok)" }}>
              All styles pass ✓
            </p>
          ) : null}
          {layoutNote ? (
            <div
              className="mt-2 flex flex-wrap items-center gap-2 rounded-xl border px-3 py-2"
              style={{ borderColor: "var(--warn-border)", backgroundColor: "var(--warn-bg)" }}
              role="status"
            >
              <p className="min-w-0 flex-1 text-sm font-semibold text-[var(--text)]">
                {layoutNote}
              </p>
              {onReReadFresh ? (
                <button
                  type="button"
                  onClick={onReReadFresh}
                  className="btn-secondary min-h-[44px] rounded-[10px] px-3 py-2 text-sm font-semibold"
                >
                  Re-read fresh
                </button>
              ) : null}
            </div>
          ) : null}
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
                  id={`style-sec-${s.sheetName.replace(/[^a-zA-Z0-9]+/g, "-")}`}
                  className="scroll-mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
                  aria-label={`Style ${s.styleName}`}
                >
                  <h3 className="font-display text-base font-extrabold text-[var(--text)]">
                    {s.styleName}{" "}
                    <span className="text-sm font-semibold text-[var(--dim)]">
                      (sheet: {s.sheetName})
                    </span>
                  </h3>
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
              Shipment totals that will fill the {target === "final" ? "Final" : "Booking"} figures
            </p>
            {multi.styles.length > 1 ? (
              <p className="num mt-1 text-sm text-[var(--dim)]">
                Total = sum of styles above:{" "}
                {multi.styles
                  .map((s) => (s.seaQty != null ? fmtVal(s.seaQty, 0) : "—"))
                  .join(" + ")}{" "}
                = {fmtVal(t.seaQty, 0)} pcs · cartons{" "}
                {multi.styles
                  .map((s) => (s.cartons != null ? fmtVal(s.cartons, 0) : "—"))
                  .join(" + ")}{" "}
                = {fmtVal(t.cartons, 0)} · CBM{" "}
                {multi.styles
                  .map((s) => (s.cbm != null ? fmtVal(s.cbm, 2) : "—"))
                  .join(" + ")}{" "}
                = {fmtVal(t.cbm, 2)}
              </p>
            ) : null}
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

// Builds before v5.2 opened with a real shipment pre-filled and the
// draft autosave stored it on every visitor's device untouched. That
// exact draft is recognised by hash (the old values themselves are
// not kept in the code) and dropped, so returning visitors get the
// blank form. Any edit at all changes the hash and the draft — the
// user's own work — is kept exactly as before.
const LEGACY_SAMPLE_DRAFT_HASH = "3385e76e";

function isLegacySampleDraft(d: DraftState): boolean {
  const nums = (s: FigureSet): (number | null)[] => [
    parseNum(s.shipQty),
    parseNum(s.cartons),
    parseNum(s.cbm),
    parseNum(s.netWeight),
    parseNum(s.grossWeight),
  ];
  const canonical = [
    d.poNumber.trim(),
    d.factory.trim(),
    d.invoiceNo.trim(),
    parseNum(d.orderQty),
    ...nums(d.dummy),
    ...nums(d.fin),
  ].join("|");
  let h = 0x811c9dc5;
  for (let i = 0; i < canonical.length; i++) {
    h ^= canonical.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16) === LEGACY_SAMPLE_DRAFT_HASH;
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
    const draft: DraftState = {
      poNumber: str(p.poNumber),
      factory: str(p.factory),
      buyer: str(p.buyer),
      style: str(p.style),
      invoiceNo: str(p.invoiceNo),
      container: str(p.container),
      containerType: str(p.containerType),
      containerCount: str(p.containerCount),
      shipmentMode: str(p.shipmentMode) || "Sea",
      cutOffDate: str(p.cutOffDate),
      orderQty: (() => {
        const rawQty = str(p.orderQty);
        const n = parseNum(rawQty);
        return n != null && n >= 0 ? fmtInputCommas(n, 0) : rawQty;
      })(),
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
    return isLegacySampleDraft(draft) ? null : draft;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Version 5 preferences — one JSON value in the settings table (key
// "app_prefs"), so every value below survives reload and is included
// in the backup export automatically.
// ---------------------------------------------------------------------------

interface AppPrefs {
  designation: string;
  company: string;
  defaultBuyer: string;
  buyerContact: string;
  defaultFactory: string;
  defaultMode: string;
  defaultContainerType: string;
  defaultContainerCount: string;
  chaseDays: number;
  sanityThresholdPct: number;
  backupReminderDays: number;
  largeText: boolean;
  banglaLabels: boolean;
  pdfDrafts: boolean;
  pdfDetail: boolean;
  ccHints: Record<string, string>;
}

const DEFAULT_PREFS: AppPrefs = {
  designation: "",
  company: "",
  defaultBuyer: "",
  buyerContact: "",
  defaultFactory: "",
  defaultMode: "",
  defaultContainerType: "",
  defaultContainerCount: "",
  chaseDays: 2,
  sanityThresholdPct: 5,
  backupReminderDays: 7,
  largeText: false,
  banglaLabels: true,
  pdfDrafts: true,
  pdfDetail: true,
  ccHints: {},
};

function parsePrefs(raw: string): AppPrefs {
  try {
    const p = JSON.parse(raw || "{}") as Partial<AppPrefs>;
    if (!p || typeof p !== "object") return DEFAULT_PREFS;
    const str = (v: unknown): string => (typeof v === "string" ? v : "");
    const num = (v: unknown, fallback: number): number =>
      typeof v === "number" && Number.isFinite(v) ? v : fallback;
    const hints: Record<string, string> = {};
    if (p.ccHints && typeof p.ccHints === "object") {
      for (const [k, v] of Object.entries(p.ccHints)) {
        if (typeof v === "string") hints[k] = v;
      }
    }
    return {
      designation: str(p.designation),
      company: str(p.company),
      defaultBuyer: str(p.defaultBuyer),
      buyerContact: str(p.buyerContact),
      defaultFactory: str(p.defaultFactory),
      defaultMode: str(p.defaultMode),
      defaultContainerType: str(p.defaultContainerType),
      defaultContainerCount: str(p.defaultContainerCount),
      chaseDays: Math.max(0, Math.min(30, num(p.chaseDays, 2))),
      sanityThresholdPct: Math.max(
        1,
        Math.min(50, num(p.sanityThresholdPct, 5)),
      ),
      backupReminderDays: Math.max(0, Math.min(365, num(p.backupReminderDays, 7))),
      largeText: p.largeText === true,
      banglaLabels: p.banglaLabels !== false,
      pdfDrafts: p.pdfDrafts !== false,
      pdfDetail: p.pdfDetail !== false,
      ccHints: hints,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

interface StatusOverride {
  checkId: number;
  poNumber: string;
  result: string;
  at: string;
}

function parseOverrides(raw: string): StatusOverride[] {
  try {
    const p: unknown = JSON.parse(raw || "[]");
    if (!Array.isArray(p)) return [];
    return p.filter(
      (o): o is StatusOverride =>
        !!o &&
        typeof o === "object" &&
        typeof (o as StatusOverride).checkId === "number",
    );
  } catch {
    return [];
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
  // Fresh form opens blank; a saved draft (the user's own work) or
  // the Settings defaults applied below fill it. The generic sample
  // loads only from its button.
  const [poNumber, setPoNumber] = useState(draft?.poNumber ?? "");
  const [factory, setFactory] = useState(draft?.factory ?? "");
  const [buyer, setBuyer] = useState(draft?.buyer ?? "");
  const [style, setStyle] = useState(draft?.style ?? "");
  const [invoiceNo, setInvoiceNo] = useState(draft?.invoiceNo ?? "");
  const [container, setContainer] = useState(draft?.container ?? "");
  const [containerType, setContainerType] = useState(draft?.containerType ?? "");
  const [containerCount, setContainerCount] = useState(draft?.containerCount ?? "");
  const [shipmentMode, setShipmentMode] = useState(draft?.shipmentMode ?? "Sea");
  const [cutOffDate, setCutOffDate] = useState(draft?.cutOffDate ?? "");
  const [orderQty, setOrderQty] = useState(draft?.orderQty ?? "");
  const [tolerancePct, setTolerancePct] = useState(draft?.tolerancePct ?? "0");
  const [dummy, setDummy] = useState<FigureSet>(draft?.dummy ?? { ...EMPTY_SET });
  const [fin, setFin] = useState<FigureSet>(draft?.fin ?? { ...EMPTY_SET });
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
  // ----- Version 5 state ------------------------------------------------------
  const [moreOptionsOpen, setMoreOptionsOpen] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem("plc-more-options") === "1";
    } catch {
      return false;
    }
  });
  const [visitedSteps, setVisitedSteps] = useState<ReadonlySet<number>>(
    () => new Set([1]),
  );
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer.current != null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  };
  const [confirmState, setConfirmState] = useState<{
    title: string;
    body: string;
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);
  const [undoState, setUndoState] = useState<{
    label: string;
    undo: () => void;
  } | null>(null);
  const undoTimer = useRef<number | null>(null);
  const offerUndo = (label: string, undo: () => void) => {
    setUndoState({ label, undo });
    if (undoTimer.current != null) window.clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => setUndoState(null), 10000);
  };
  const [historyStatus, setHistoryStatus] = useState<string>("all");
  const [historyFrom, setHistoryFrom] = useState("");
  const [historyTo, setHistoryTo] = useState("");
  const [poError, setPoError] = useState<string | null>(null);
  const [chaseOpen, setChaseOpen] = useState(false);
  // Settings form drafts — synced from the saved values when they load
  // or change on the server; typing never fights the sync because the
  // saved values only change on Save.
  const [desigDraft, setDesigDraft] = useState("");
  const [companyDraft, setCompanyDraft] = useState("");
  const [defBuyerDraft, setDefBuyerDraft] = useState("");
  const [buyerContactDraft, setBuyerContactDraft] = useState("");
  const [defFactoryDraft, setDefFactoryDraft] = useState("");
  const [defModeDraft, setDefModeDraft] = useState("");
  const [defCTypeDraft, setDefCTypeDraft] = useState("");
  const [defCCountDraft, setDefCCountDraft] = useState("");
  const [chaseDaysDraft, setChaseDaysDraft] = useState("2");
  const [sanityDraft, setSanityDraft] = useState("5");
  const [backupDaysDraft, setBackupDaysDraft] = useState("7");
  const [ccRows, setCcRows] = useState<{ name: string; hint: string }[]>([]);
  const [tolRows, setTolRows] = useState<{ buyer: string; pct: string }[]>([]);
  const [newBuyerName, setNewBuyerName] = useState("");
  const [layoutRename, setLayoutRename] = useState<Record<string, string>>({});
  // The file behind the open multi-style dialog (for "Re-read fresh").
  const pendingMultiFile = useRef<File | null>(null);
  const [pendingMultiLayoutApplied, setPendingMultiLayoutApplied] =
    useState(false);

  const resultsRef = useRef<HTMLDivElement>(null);
  // v5.1 Fix 2: on desktop, when the verdict card has scrolled off the
  // top of the screen, a compact sticky verdict bar takes its place
  // under the top bar — so the verdict is always on screen while the
  // Copy Draft buttons are used. Driven by an IntersectionObserver on
  // the verdict card; the bar renders from the same live verdict
  // state, so it updates the moment a figure changes.
  const [verdictBarVisible, setVerdictBarVisible] = useState(false);
  useEffect(() => {
    if (view !== "check") {
      setVerdictBarVisible(false);
      return;
    }
    const el = document.getElementById("verdict-card");
    if (!el || typeof IntersectionObserver === "undefined") return;
    const obs = new IntersectionObserver(
      (entries) => {
        const e = entries[0];
        if (e) {
          // Only when the card has scrolled off the TOP — a card
          // still below the viewport (not reached yet) shows no bar.
          setVerdictBarVisible(
            !e.isIntersecting && e.boundingClientRect.top < 84,
          );
        }
      },
      // The card counts as off-screen once it has slid up under the
      // desktop top bar (the card itself sticks at top-[84px]).
      { rootMargin: "-84px 0px 0px 0px", threshold: 0 },
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [view]);

  const toleranceNum = useMemo(() => {
    const n = parseNum(tolerancePct);
    return n != null && n >= 0 ? n : 0;
  }, [tolerancePct]);

  // ----- Version 5 preferences (server settings) -----------------------------
  const allSettings = useQuery({
    queryKey: ["allSettings"],
    queryFn: () => api.getAllSettings({}),
  });
  const settingValue = (key: string): string =>
    allSettings.data?.entries.find((e) => e.key === key)?.value ?? "";
  const prefs = useMemo(
    () => parsePrefs(settingValue("app_prefs")),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allSettings.data],
  );
  const statusOverrides = useMemo(
    () => parseOverrides(settingValue("status_overrides")),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allSettings.data],
  );
  const saveSettingMutation = useMutation({
    mutationFn: (args: { key: string; value: string }) =>
      api.saveSetting(args),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["allSettings"] });
    },
    onError: (err) => {
      setSettingsMsg(
        err instanceof Error ? err.message : "Could not save the setting.",
      );
    },
  });
  const savePrefs = (patch: Partial<AppPrefs>, msg?: string) => {
    saveSettingMutation.mutate({
      key: "app_prefs",
      value: JSON.stringify({ ...prefs, ...patch }),
    });
    if (msg) setSettingsMsg(msg);
  };
  // Cut-off countdown (also drives the verdict escalation + Chase).
  const cutOff = useMemo(() => cutOffInfo(cutOffDate), [cutOffDate]);
  const chaseActive = cutOff.days != null && cutOff.days <= prefs.chaseDays;
  // Bangla labels toggle → <html data-bangla> (CSS hides .bn-label).
  useEffect(() => {
    document.documentElement.dataset.bangla = prefs.banglaLabels
      ? "on"
      : "off";
  }, [prefs.banglaLabels]);
  useEffect(() => {
    try {
      window.localStorage.setItem(
        "plc-more-options",
        moreOptionsOpen ? "1" : "0",
      );
    } catch {
      // ignore
    }
  }, [moreOptionsOpen]);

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
        prefs.sanityThresholdPct,
      ),
    [
      poNumber, factory, orderQty, toleranceNum, dummy, fin, stylesUnchecked,
      previousTotal, airTotal, prefs.sanityThresholdPct,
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
    // Fix 3: a passed booking cut-off escalates to Hold — a revised
    // booking plan is needed, not a simple amendment.
    if (cutOff.state === "passed") {
      holdReasons.push(
        "Booking cut-off has passed — confirm new booking plan with buyer/forwarder before handover",
      );
    }
    // Fix 5: an inspection that has not passed holds the shipment
    // regardless of the figures.
    if (inspectionResult === "fail" || inspectionResult === "re_inspection") {
      holdReasons.push("Inspection has not passed — do not hand over");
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
    if (base.verdict === "incomplete") {
      // Data-validity gate first (Fix 6): a blank, zero or gross < net
      // figure is "Incomplete" per the help text — it outranks even a
      // Hold driver, because no shipment judgement is possible until
      // the figures themselves are valid. (A genuine short shipment
      // with all figures valid still Holds via holdReasons below.)
      verdict = "incomplete";
    } else if (holdReasons.length > 0) {
      verdict = "hold";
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
        "All figures match the booking figures.",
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
    // Fix 4: one list, no repeats — the same line never appears twice
    // in the verdict card, the Warnings box, the drafts or the PDF.
    reasons = [...new Set(reasons)];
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
  }, [
    analysis, detailStatus, multiHoldReasons, multiAmendReasons, toleranceNum,
    cutOff, inspectionResult,
  ]);

  // Fix 6: while any typed figure is invalid (letters, a negative
  // value), the drafts are blocked — a draft must never carry a
  // negative or absurd figure.
  const figuresInvalid =
    FIELD_DEFS.some(
      (d) =>
        figureInputError(dummy[d.key]) != null ||
        figureInputError(fin[d.key]) != null,
    ) ||
    figureInputError(orderQty) != null ||
    figureInputError(previousQty) != null ||
    figureInputError(airQty) != null ||
    figureInputError(containerCount) != null ||
    figureInputError(tolerancePct) != null;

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
            "All figures match the booking figures.",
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
      // Fix 26: the error is announced and focus moves to the field.
      setSaveError("Please type the PO number before saving.");
      setPoError("PO number is required before saving.");
      setSaveMsg(null);
      document.getElementById("po-number")?.focus();
      return;
    }
    setPoError(null);
    setSaveError(null);
    setSaveMsg(null);
    // Keep this buyer's tolerance % saved alongside the check, so it is
    // restored next time even if the tolerance field was never blurred.
    // A blank buyer has no tolerance record to update.
    const buyerName = buyer.trim();
    if (buyerName) {
      buyerToleranceMutation.mutate({
        buyer: buyerName,
        tolerancePct: toleranceNum,
      });
    }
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
      cmp("Booking ship qty", loaded.dummyShipQty, prev.dummyShipQty, 0);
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
      setBuyer(c.buyer);
      setStyle(c.style);
      setInvoiceNo(c.invoiceNo);
      setContainer(c.container);
      setShipmentMode(c.shipmentMode || "Sea");
      setCutOffDate(c.cutOffDate);
      // v5.1 Fix 3: the buyer's SAVED tolerance % is the live source —
      // when one exists for this check's buyer it is what the field
      // shows on open (the two are kept in sync on every save, so this
      // only differs if the Settings editor changed it since); the
      // check's own stored % is the fallback.
      setTolerancePct(
        buyerTolerances[c.buyer.trim()] != null
          ? String(buyerTolerances[c.buyer.trim()])
          : String(c.tolerancePct),
      );
      setOrderQty(
        c.orderQty != null ? fmtInputCommas(c.orderQty, 0) : "",
      );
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

  // Sync the Settings form drafts from the saved values — but never
  // stomp a field the user has edited since the last sync: a field is
  // only overwritten while it still holds the previously synced value.
  // (Without this guard, saving one setting — e.g. toggling a checkbox —
  // would silently discard unsaved edits in every other field.)
  const syncedPrefsRef = useRef<AppPrefs | null>(null);
  useEffect(() => {
    const prev = syncedPrefsRef.current;
    syncedPrefsRef.current = prefs;
    const keep = <T,>(draft: T, prevVal: T, nextVal: T): T =>
      prev === null || draft === prevVal ? nextVal : draft;
    setDesigDraft((d) => keep(d, prev?.designation ?? "", prefs.designation));
    setCompanyDraft((d) => keep(d, prev?.company ?? "", prefs.company));
    setDefBuyerDraft((d) => keep(d, prev?.defaultBuyer ?? "", prefs.defaultBuyer));
    setBuyerContactDraft((d) =>
      keep(d, prev?.buyerContact ?? "", prefs.buyerContact),
    );
    setDefFactoryDraft((d) =>
      keep(d, prev?.defaultFactory ?? "", prefs.defaultFactory),
    );
    setDefModeDraft((d) => keep(d, prev?.defaultMode ?? "", prefs.defaultMode));
    setDefCTypeDraft((d) =>
      keep(d, prev?.defaultContainerType ?? "", prefs.defaultContainerType),
    );
    setDefCCountDraft((d) =>
      keep(d, prev?.defaultContainerCount ?? "", prefs.defaultContainerCount),
    );
    setChaseDaysDraft((d) =>
      keep(d, String(prev?.chaseDays ?? 2), String(prefs.chaseDays)),
    );
    setSanityDraft((d) =>
      keep(
        d,
        String(prev?.sanityThresholdPct ?? 5),
        String(prefs.sanityThresholdPct),
      ),
    );
    setBackupDaysDraft((d) =>
      keep(
        d,
        String(prev?.backupReminderDays ?? 7),
        String(prefs.backupReminderDays),
      ),
    );
    setCcRows((rows) => {
      const prevJson = JSON.stringify(prev?.ccHints ?? {});
      const rowsJson = JSON.stringify(Object.fromEntries(rows.map((r) => [r.name, r.hint])));
      return prev === null || rowsJson === prevJson
        ? Object.entries(prefs.ccHints).map(([name, hint]) => ({ name, hint }))
        : rows;
    });
  }, [prefs]);
  // A blank fresh form (no draft, nothing typed yet) opens with the
  // Settings defaults — default buyer (with its saved tolerance %)
  // and default factory — the same defaults New check applies. A
  // restored draft or anything already typed always wins, and this
  // runs only once, when the saved settings first arrive.
  const defaultsAppliedRef = useRef(false);
  useEffect(() => {
    if (defaultsAppliedRef.current || !allSettings.data) return;
    defaultsAppliedRef.current = true;
    if (poNumber.trim() !== "") return;
    if (buyer.trim() === "" && prefs.defaultBuyer.trim() !== "") {
      const b = prefs.defaultBuyer.trim();
      setBuyer(b);
      const saved = buyerTolerances[b];
      if (saved != null) setTolerancePct(String(saved));
    }
    if (factory.trim() === "" && prefs.defaultFactory.trim() !== "") {
      setFactory(prefs.defaultFactory.trim());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allSettings.data]);
  const syncedTolRef = useRef<Record<string, number> | null>(null);
  useEffect(() => {
    const prev = syncedTolRef.current;
    syncedTolRef.current = buyerTolerances;
    setTolRows((rows) => {
      const edited = rows.some(
        (r) =>
          prev !== null &&
          prev[r.buyer] != null &&
          r.pct !== String(prev[r.buyer]),
      );
      return prev === null || !edited
        ? Object.entries(buyerTolerances).map(([buyer, pct]) => ({
            buyer,
            pct: String(pct),
          }))
        : rows;
    });
  }, [buyerTolerances]);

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
  const detailWarnings = useMemo(
    () => detailResult?.warnings ?? [],
    [detailResult],
  );

  const diffTableText = useMemo(() => {    const lines = ["Figure | Booking | Final | Difference"];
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
      `Buyer: ${buyer.trim() || "—"}`,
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
    if (cutOffDate) lines.push(`Booking cut-off date: ${fmtDateDisplay(cutOffDate)}`);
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

  // Letterhead sign-off (Fix 31a): the saved name, then the
  // Designation and Company lines from Settings when they are filled.
  const signOff = useMemo(() => {
    const name = signatureName(signature);
    const lines = ["\nBest regards"];
    if (name) lines.push(name);
    if (prefs.designation.trim()) lines.push(prefs.designation.trim());
    if (prefs.company.trim()) lines.push(prefs.company.trim());
    return lines.join("\n");
  }, [signature, prefs.designation, prefs.company]);

  // Default Cc hint (Fix 31j): a copy-only line shown at the top of
  // both drafts, from Settings, matched by buyer first, then factory.
  const ccHintLine = useMemo(() => {
    const b = buyer.trim();
    const f = factory.trim();
    const hint =
      (b && prefs.ccHints[b]) || (f && prefs.ccHints[f]) || "";
    return hint.trim() ? `Cc: ${hint.trim()}` : null;
  }, [buyer, factory, prefs.ccHints]);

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

  // Draft B / chase greeting: the buyer contact named in Settings,
  // or a plain formal greeting when none is set.
  const buyerGreeting = `Dear ${prefs.buyerContact.trim() || "Sir"},`;

  const draftA = useMemo(() => {
    const po = poNumber.trim() || "—";
    const fac = factory.trim() || "—";
    // Fix 2: the transport wording follows the shipment mode — an air
    // shipment is never called a "sea-shipment booking".
    const isAir = shipmentMode === "Air";
    const transport = isAir
      ? "air shipment"
      : shipmentMode === "Sea-Air"
        ? "sea-air shipment"
        : "sea-shipment booking";
    const cc: string[] = ccHintLine ? [ccHintLine, ""] : [];
    const reasonsBlock: string[] = [
      `Verdict: ${VERDICT_LABELS[effective.verdict]}`,
      "Reasons:",
      ...effective.reasons.slice(0, 5).map((r) => `- ${r}`),
      ...(analysis.excessNote &&
      !effective.reasons.includes(analysis.excessNote)
        ? [`- ${analysis.excessNote}`]
        : []),
    ];
    // The heading always matches the body state: a correction request
    // when a correction is pending, an amendment request only when the
    // booking figures actually changed, a hold notice on Hold.
    if (effective.verdict === "ok" && !effective.correctionPending) {
      return [
        ...cc,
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
      // Fix 3: a passed cut-off needs a revised booking plan, not a
      // simple amendment.
      if (cutOff.state === "passed") {
        intro.push(
          "The booking cut-off has passed — please confirm a revised booking plan with the buyer/forwarder before handover.",
        );
      }
    } else if (analysis.anyChange) {
      intro.push(
        isAir
          ? `Please amend the air shipment for PO ${po} (${fac}${buyer.trim() ? `, buyer ${buyer.trim()}` : ""}). The booking was made with the booking (dummy) packing list figures, but the final packing list figures are different.`
          : `Please amend the ${transport} for PO ${po} (${fac}${buyer.trim() ? `, buyer ${buyer.trim()}` : ""}). The booking was made with the booking (dummy) packing list figures, but the final packing list figures are different.`,
      );
    }
    if (effective.correctionPending) {
      intro.push(
        "The packing list file also needs correction and must be resent before handover — the items to correct are listed below.",
      );
    }
    // Fix 1: under Hold or Incomplete (a failed inspection forces Hold,
    // so it is covered too) the draft must never promise that handover
    // will proceed — it ends with the correction request and the
    // on-hold sentence. The "Handover will proceed…" line appears only
    // on the OK draft above and on Amend drafts.
    const onHold =
      effective.verdict === "hold" || effective.verdict === "incomplete";
    return [
      ...cc,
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
      ...reasonsBlock,
      ...(shortLine ? ["", shortLine] : []),
      ...(activeCorrection ? ["", activeCorrection] : []),
      "",
      onHold
        ? "Handover is on hold until the corrected file is received and buyer approval is confirmed."
        : "Handover will proceed after buyer approval of the final figures.",
      signOff,
    ].join("\n");
  }, [analysis, effective, shortLine, poNumber, factory, buyer, headerLines, diffTableText, signOff, activeCorrection, styleTableText, styleDiffText, airWarningText, shipmentMode, cutOff, ccHintLine]);

  const draftB = useMemo(() => {
    const po = poNumber.trim() || "—";
    const fac = factory.trim() || "—";
    const cc: string[] = ccHintLine ? [ccHintLine, ""] : [];
    const reasonsBlock: string[] = [
      `Verdict: ${VERDICT_LABELS[effective.verdict]}`,
      "Reasons:",
      ...effective.reasons.slice(0, 5).map((r) => `- ${r}`),
      ...(analysis.excessNote &&
      !effective.reasons.includes(analysis.excessNote)
        ? [`- ${analysis.excessNote}`]
        : []),
    ];
    // Fix 1: under Hold, Draft B never requests booking approval — it
    // is a buyer notification of the hold, with the reasons.
    if (effective.verdict === "hold") {
      return [
        ...cc,
        `Subject: Shipment on hold – PO ${po} – ${fac}`,
        "",
        buyerGreeting,
        "",
        `This is to notify you that the shipment for PO ${po} (${fac}) is currently on hold. Please do not approve handover yet. The reasons are below.`,
        ...(cutOff.state === "passed"
          ? [
              "",
              "The booking cut-off has passed — a revised booking plan will be confirmed with the buyer/forwarder.",
            ]
          : []),
        "",
        ...headerLines,
        "",
        "Difference table (final vs booking):",
        diffTableText,
        ...(styleTableText ? ["", styleTableText] : []),
        ...(styleDiffText ? ["", styleDiffText] : []),
        ...(airWarningText ? ["", airWarningText] : []),
        "",
        ...reasonsBlock,
        ...(shortLine ? ["", shortLine] : []),
        "",
        "We will confirm as soon as the hold is cleared and the corrected file is received.",
        signOff,
      ].join("\n");
    }
    // While a factory correction is pending, approval is stated as
    // subject to the corrected file — never a plain "OK to proceed".
    const approvalLine = effective.correctionPending
      ? "Approval is subject to the factory's corrected file — please treat any approval as conditional until the corrected packing list is received and checked."
      : effective.verdict === "tolerance"
        ? "The excess over order is within our tolerance. Please confirm approval so the shipment can proceed."
        : "Please confirm approval of these final figures. Thank you.";
    return [
      ...cc,
      `Subject: Booking approval request – PO ${po} – ${fac}`,
      "",
      buyerGreeting,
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
      ...reasonsBlock,
      approvalLine,
      ...(shortLine ? ["", shortLine] : []),
      signOff,
    ].join("\n");
  }, [analysis, effective, shortLine, poNumber, factory, headerLines, diffTableText, signOff, styleTableText, styleDiffText, airWarningText, cutOff, ccHintLine, buyerGreeting]);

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
      ...(styleCalcs.length > 0
        ? [
            "Per-style:",
            ...styleCalcs.map(
              (r) =>
                `${r.styleName}: ship ${fmtVal(r.thisShip, 0)} pcs, balance ${fmtVal(r.balance, 0)} pcs`,
            ),
          ]
        : []),
    ].join("\n");
  }, [analysis, effective, poNumber, factory, excessLine, styleCalcs]);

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
    if (effective.verdict === "ok") {
      lines.push("- All figures match the booking figures.");
      lines.push("- Final ship qty is not more than the order qty.");
      lines.push("- Detail check passed and the document scan found no errors.");
    } else {
      // Fix 15: when the booking figures were intentionally left blank
      // (file-only check), the five "… is blank" lines collapse into
      // one honest line.
      const dummyAllBlank = FIELD_DEFS.every((d) => dummy[d.key].trim() === "");
      for (const r of effective.reasons) {
        if (dummyAllBlank && /^Booking .* is blank/.test(r)) continue;
        lines.push(`- ${r}`);
      }
      if (dummyAllBlank) {
        lines.push("- Dummy figures not provided — summary comparison skipped");
      }
    }
    const warnSeen = new Set(lines);
    const extraWarnings = analysis.issues
      .filter((i) => !i.blocking)
      .map((i) => i.text)
      .filter((t) => !warnSeen.has(`- ${t}`));
    if (extraWarnings.length > 0) {
      lines.push("", "WARNINGS:");
      for (const t of extraWarnings) lines.push(`- ${t}`);
    }
    lines.push("", "SANITY CHECKS (Booking → Final):");
    for (const s of analysis.sanity) {
      const dec = sanityDecimals(s.key);
      lines.push(
        `- ${s.label}: ${s.dummy == null ? "—" : s.dummy.toFixed(dec)} ${s.unit} → ${s.final == null ? "—" : s.final.toFixed(dec)} ${s.unit}${s.changePct != null ? ` (${fmtPct(s.changePct)})` : ""}${s.suspicious ? " — POSSIBLE TYPING MISTAKE" : ""}`,
      );
    }
    if (fit.lines.length > 0 && shipmentMode !== "Air") {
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
    if (shipmentMode === "Air" || airTotal > 0 || airWarningText) {
      lines.push("", "AIR FREIGHT:");
      if (volumetric != null) {
        lines.push(
          `- Volumetric weight: ${fmtVal(volumetric.kg, 2)} kg (CBM × ${volumetricFactor} kg per CBM); gross weight ${fmtVal(volumetric.gross, 2)} kg.`,
        );
      }
      if (airWarningText) lines.push(`- ${airWarningText}`);
    }
    return lines.join("\n");
  }, [analysis, effective, headerLines, diffTableText, fit, detailResult, savedDetailSummary, styleTableText, styleDiffText, airWarningText, shipmentMode, volumetric, volumetricFactor, airTotal, dummy]);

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
      // Fix 31a: the PDF header carries the Settings letterhead.
      const letterhead = [
        signatureName(signature),
        prefs.designation.trim(),
        prefs.company.trim(),
      ].filter((l) => l !== "");
      for (const l of letterhead) line(l, 11, true, 0.5);
      if (letterhead.length > 0) y += 2;
      line(
        `Checked: ${fmtDateTimeDisplay(new Date().toISOString())}`,
        10,
        false,
        3,
      );
      for (const h of headerLines) line(h, 11, false, 0.5);
      y += 3;
      line("Comparison (Booking vs Final)", 12, true, 1);
      for (const t of diffTableText.split("\n")) tableLine(t);
      y += 3;
      line(`VERDICT: ${verdictHeading}`, 13, true, 1);
      for (const r of pdfReasons) line(`- ${r}`, 10.5, false, 0.5);
      const notes = analysis.issues.filter((i) => !i.blocking);
      if (notes.length > 0) {
        y += 2;
        line("Warnings", 12, true, 1);
        for (const n of notes) line(`- ${n.text}`, 10.5, false, 0.5);
      }
      y += 2;
      line("Sanity checks (Booking -> Final)", 12, true, 1);
      for (const s of analysis.sanity) {
        const dec = sanityDecimals(s.key);
        tableLine(
          `${s.label}: ${s.dummy == null ? "—" : s.dummy.toFixed(dec)} ${s.unit} -> ${s.final == null ? "—" : s.final.toFixed(dec)} ${s.unit}${s.changePct != null ? ` (${fmtPct(s.changePct)})` : ""}${s.suspicious ? " — POSSIBLE TYPING MISTAKE" : ""}`,
        );
      }
      // Fix 15 + 31i: Container / Air section; sea container fit is
      // hidden in Air mode, air freight gets its own lines.
      if (shipmentMode !== "Air" && fit.lines.length > 0) {
        y += 2;
        line("Container fit (typical capacity)", 12, true, 1);
        for (const l of fit.lines) line(`- ${l}`, 10.5, false, 0.5);
      }
      if (shipmentMode === "Air" || airTotal > 0 || airWarningText) {
        y += 2;
        line("Air freight", 12, true, 1);
        if (volumetric != null) {
          line(
            `- Volumetric weight: ${fmtVal(volumetric.kg, 2)} kg (CBM x ${volumetricFactor} kg per CBM); gross weight ${fmtVal(volumetric.gross, 2)} kg.`,
            10.5,
            false,
            0.5,
          );
        }
        if (airWarningText) line(`- ${airWarningText}`, 10.5, false, 0.5);
      }
      const detailText = activeSummaryText;
      if (detailText && prefs.pdfDetail) {
        y += 2;
        line("Detail check (packing list file)", 12, true, 1);
        for (const l of detailText.split("\n")) line(`- ${l}`, 10.5, false, 0.5);
      }
      if (styleTableText) {
        y += 2;
        line("Per-style results", 12, true, 1);
        for (const l of styleTableText.split("\n")) tableLine(l);
      }
      if (styleDiffText) {
        y += 2;
        line("Per-style differences (booking vs final workbook)", 12, true, 1);
        for (const l of styleDiffText.split("\n")) line(`- ${l}`, 10.5, false, 0.5);
      }
      // Fix 31i: the email drafts are part of the PDF unless switched
      // off in Settings.
      if (prefs.pdfDrafts) {
        y += 3;
        line("Draft A — to factory merchandiser", 12, true, 1);
        for (const l of draftA.split("\n")) line(l, 10, false, 0.3);
        y += 2;
        line(
          `Draft B — to buyer${buyer.trim() ? ` (${buyer.trim()})` : ""}`,
          12,
          true,
          1,
        );
        for (const l of draftB.split("\n")) line(l, 10, false, 0.3);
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
          pendingMultiFile.current = file;
          setPendingMultiLayoutApplied(
            savedLayoutForFactory != null &&
              savedLayoutForFactory.version >= LAYOUT_VERSION,
          );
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
            ? fmtInputCommas(Math.round(fileOrderNum), 0)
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
      // verdict, then move to the next file in the queue. v5.1 Fix 4:
      // the saved entry is computed from THIS file alone — its PO and
      // order qty come from the file, and no Booking figures are
      // borrowed from the check that happens to be open.
      const firstPo = multi.styles[0]?.result.poNumber ?? null;
      const batchPo = (firstPo ?? "").trim();
      const batchFin: FigureSet = totalsSet;
      const batchAnalysis = analyze(
        batchPo,
        factory,
        t.orderQty != null ? String(t.orderQty) : "",
        toleranceNum,
        EMPTY_SET,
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
        note = "No PO number found in the file — not saved.";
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
            orderQty: t.orderQty ?? batchAnalysis.orderQtyNum,
            dummyShipQty: null,
            dummyCartons: null,
            dummyCbm: null,
            dummyNetWeight: null,
            dummyGrossWeight: null,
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
        const fileOrderStr = fmtInputCommas(Math.round(t.orderQty), 0);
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
        dummy: `Booking figures filled from the booking workbook (${multi.styles.length} style${multi.styles.length === 1 ? "" : "s"} checked). Please check the numbers above.`,
      }));
    }
    setPendingMulti(null);
  };

  // Fix 8: re-read the open dialog's file with no saved layout, so the
  // user can compare a fresh parse against the layout-applied one.
  const reReadFreshMulti = async () => {
    const file = pendingMultiFile.current;
    if (!file || !pendingMulti) return;
    try {
      const current = {
        finalCartons: parseNum(fin.cartons),
        finalShipQty: parseNum(fin.shipQty),
        finalCbm: parseNum(fin.cbm),
        invoiceNo: invoiceNo || null,
        poNumber: poNumber || null,
      };
      const multi = await readMultiStyleFile(file, current, null);
      if (multi.styles.length > 0) {
        setPendingMulti({ ...pendingMulti, multi });
        setPendingMultiLayoutApplied(false);
        showToast("Re-read fresh — no saved layout used.");
      }
    } catch {
      showToast("Could not re-read the file fresh.");
    }
  };

  const runBatchFile = async (file: File, index: number, list: File[]) => {
    try {
      // v5.1 Fix 4: batch starts from a CLEAN state for every file —
      // the open check's typed figures, PO and invoice number are NOT
      // passed to the parser (a typed PO from another check used to
      // filter out every sheet of the batch file as a "leftover",
      // making good files report "Not recognised"), and no saved
      // layout from the open check's factory is applied either. Each
      // file is read on its own terms, exactly like a fresh upload.
      const multi = await readMultiStyleFile(
        file,
        {
          finalCartons: null,
          finalShipQty: null,
          finalCbm: null,
          invoiceNo: null,
          poNumber: null,
        },
        null,
      );
      if (multi.styles.length === 0) {
        setBatchResults((rs) => [
          ...rs,
          {
            name: `file "${file.name}"`,
            verdict: "Not recognised",
            id: null,
            note:
              multi.unreadableSheets.length > 0
                ? `These sheets look like packing lists but could not be read: ${multi.unreadableSheets.join(", ")} — not saved.`
                : "No packing-list style sheets recognised in this file — not saved.",
          },
        ]);
        const nextFile = list[index + 1];
        if (nextFile) void runBatchFile(nextFile, index + 1, list);
        else setBatchQueue([]);
        return;
      }
      pendingMultiFile.current = file;
      setPendingMultiLayoutApplied(false);
      setPendingMulti({
        multi,
        source: `file "${file.name}"`,
        target: "final",
        batchIndex: index,
      });
    } catch (err) {
      setBatchResults((rs) => [
        ...rs,
        {
          name: `file "${file.name}"`,
          verdict: "Could not read",
          id: null,
          note: `The file could not be read (${err instanceof Error ? err.message : "unknown error"}) — not saved.`,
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
    // Fix 21: cancelling a confirm never touches the typed figures —
    // and never saves a factory layout (layouts save on confirm only).
    showToast("Cancelled — your typed figures are unchanged");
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
        "Could not find figures in the pasted text. Use one line per figure, like “Ship qty: 9,980”, or one line like “Ship 9,980 cartons: 200 CBM 12.48 NW 2495.00 GW 2744.50”.",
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
      setOrderQty(
        (() => {
          const n = parseNum(parsed.orderQty);
          return n != null ? fmtInputCommas(n, 0) : parsed.orderQty;
        })(),
      );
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
    // Fix 31b: a new check opens with the Settings defaults (factory,
    // buyer, shipment mode, container type + count) — all still
    // editable, and blank when no default is saved.
    setFactory(prefs.defaultFactory.trim());
    const newBuyer = prefs.defaultBuyer.trim();
    setBuyer(newBuyer);
    setStyle("");
    setInvoiceNo("");
    setContainer("");
    setContainerType(prefs.defaultContainerType);
    setContainerCount(prefs.defaultContainerCount);
    setShipmentMode(prefs.defaultMode || "Sea");
    setCutOffDate("");
    setOrderQty("");
    // v5.1 Fix 3: the new check's tolerance starts at the default
    // buyer's SAVED tolerance % — not 0 — so a buyer with a saved
    // tolerance never has to be re-picked for the % to apply.
    setTolerancePct(
      buyerTolerances[newBuyer] != null
        ? String(buyerTolerances[newBuyer])
        : "0",
    );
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
    setBuyer(SAMPLE.buyer);
    setInvoiceNo(SAMPLE.invoiceNo);
    setOrderQty(SAMPLE.orderQty);
    // v5.1 Fix 3: loading the sample must not leave a stale tolerance
    // behind — the field shows the sample buyer's SAVED tolerance %
    // immediately, without the buyer being re-picked.
    setTolerancePct(
      buyerTolerances[SAMPLE.buyer] != null
        ? String(buyerTolerances[SAMPLE.buyer])
        : "0",
    );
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
      if (historyStatus !== "all" && c.status !== historyStatus) return false;
      if (historyGroup !== "all" && (c.containerGroup || "") !== historyGroup) {
        return false;
      }
      const createdDay = c.createdAt.slice(0, 10);
      if (historyFrom && createdDay < historyFrom) return false;
      if (historyTo && createdDay > historyTo) return false;
      if (q && !c.poNumber.toLowerCase().includes(q) && !c.factory.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [
    history.data, historySearch, historyVerdict, historyGroup,
    historyStatus, historyFrom, historyTo,
  ]);

  const historyGroups = useMemo(() => {
    const set = new Set<string>();
    for (const c of history.data?.checks ?? []) {
      if (c.containerGroup) set.add(c.containerGroup);
    }
    return [...set].sort();
  }, [history.data]);

  // Group view totals + container fit on the group total. Fix 10:
  // totals always cover the WHOLE group; the filtered count is shown
  // alongside when search/filters narrow the list.
  const groupTotals = useMemo(() => {
    if (historyGroup === "all") return null;
    const rows = (history.data?.checks ?? []).filter(
      (c) => (c.containerGroup || "") === historyGroup,
    );
    const sum = (pick: (c: HistoryItem) => number | null) =>
      rows.reduce((a, c) => a + (pick(c) ?? 0), 0);
    return {
      count: rows.length,
      filteredCount: filteredHistory.length,
      pcs: sum((c) => c.finalShipQty),
      cartons: sum((c) => c.finalCartons),
      cbm: Math.round(sum((c) => c.finalCbm) * 100) / 100,
      net: Math.round(sum((c) => c.finalNetWeight) * 100) / 100,
      gross: Math.round(sum((c) => c.finalGrossWeight) * 100) / 100,
    };
  }, [historyGroup, history.data, filteredHistory]);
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
        Date: fmtDateTimeDisplay(c.createdAt),
        Verdict: VERDICT_LABELS[c.verdict],
        Status: STATUS_OPTIONS.find((s) => s.value === c.status)?.label ?? c.status,
        Version: c.version,
        Order: c.orderQty ?? "",
        Ship: c.finalShipQty ?? "",
        Cartons: c.finalCartons ?? "",
        CBM: c.finalCbm ?? "",
        Net: c.finalNetWeight ?? "",
        Gross: c.finalGrossWeight ?? "",
        "Excess/Balance":
          c.orderQty != null && c.finalShipQty != null
            ? c.finalShipQty - c.orderQty
            : "",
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

  // Fix 5: handing over while the inspection has not passed needs an
  // explicit confirmation, and the override is recorded.
  const handleStatusChange = (item: HistoryItem, next: CheckStatus) => {
    if (next === "handed_over" && item.inspectionResult !== "pass") {
      const label =
        INSPECTION_OPTIONS.find((o) => o.value === item.inspectionResult)
          ?.label ?? item.inspectionResult;
      setConfirmState({
        title: "Hand over anyway?",
        body: `Inspection result is ${label}. Mark handed over anyway?`,
        confirmLabel: "Mark handed over anyway",
        onConfirm: () => {
          statusMutation.mutate({ id: item.id, status: next });
          saveSettingMutation.mutate({
            key: "status_overrides",
            value: JSON.stringify([
              ...statusOverrides,
              {
                checkId: item.id,
                poNumber: item.poNumber,
                result: label,
                at: new Date().toISOString(),
              },
            ]),
          });
        },
      });
      return;
    }
    statusMutation.mutate({ id: item.id, status: next });
  };

  // Fix 11: History delete asks first, then offers a 10-second Undo
  // (the check is re-saved from a snapshot taken before deleting).
  const handleDeleteCheck = (item: HistoryItem) => {
    setConfirmState({
      title: `Delete check for PO ${item.poNumber}?`,
      body: "The saved check will be removed from My checks. You can undo for 10 seconds after deleting.",
      confirmLabel: "Delete check",
      onConfirm: () => {
        void (async () => {
          let snapshot: SavedCheck = null;
          try {
            const res = await api.getCheck({ id: item.id });
            snapshot = res.check;
          } catch {
            snapshot = null;
          }
          deleteMutation.mutate(item.id);
          if (snapshot) {
            const s = snapshot;
            offerUndo(`Check for PO ${item.poNumber} deleted`, () => {
              void api
                .saveCheck({
                  poNumber: s.poNumber,
                  factory: s.factory,
                  buyer: s.buyer,
                  style: s.style,
                  invoiceNo: s.invoiceNo,
                  container: s.container,
                  shipmentMode: s.shipmentMode,
                  cutOffDate: s.cutOffDate,
                  tolerancePct: s.tolerancePct,
                  orderQty: s.orderQty,
                  dummyShipQty: s.dummyShipQty,
                  dummyCartons: s.dummyCartons,
                  dummyCbm: s.dummyCbm,
                  dummyNetWeight: s.dummyNetWeight,
                  dummyGrossWeight: s.dummyGrossWeight,
                  finalShipQty: s.finalShipQty,
                  finalCartons: s.finalCartons,
                  finalCbm: s.finalCbm,
                  finalNetWeight: s.finalNetWeight,
                  finalGrossWeight: s.finalGrossWeight,
                  verdict: s.verdict,
                  reasons: s.reasons,
                  detailSummary: s.detailSummary,
                  containerType: s.containerType,
                  containerCount: s.containerCount,
                  previousQty: s.previousQty,
                  airQty: s.airQty,
                  containerGroup: s.containerGroup,
                  inspectionDate: s.inspectionDate,
                  inspectionResult: s.inspectionResult,
                  styleBreakdown: s.styleBreakdown,
                })
                .then(() =>
                  queryClient.invalidateQueries({ queryKey: ["checks"] }),
                )
                .catch(() => undefined);
            });
          }
        })();
      },
    });
  };

  // Fix 12: a History card needs a chase when its booking cut-off is
  // within the Settings chase window (or passed) and it is not handed
  // over — or when it has sat "Sent to factory" for over 2 working days.
  const itemNeedsChase = (item: HistoryItem): boolean => {
    if (item.status === "handed_over") return false;
    const cut = cutOffInfo(item.cutOffDate);
    if (cut.days != null && cut.days <= prefs.chaseDays) return true;
    return (
      item.status === "sent_factory" &&
      workingDaysBetween(item.statusChangedAt ?? item.createdAt) > 2
    );
  };

  // Fix 11: container-capacity validation — every value must be
  // more than 0; implausible orderings (40ft > 40HQ, 20ft > 40ft)
  // warn but do not block.
  const capacityMessages = (() => {
    const caps = capacityDraft ?? capacities;
    const msgs: string[] = [];
    for (const t of CONTAINER_TYPES) {
      const c = caps[t];
      if (!c || !(c.cbm > 0) || !(c.grossKg > 0)) {
        msgs.push(
          `${t}: capacity (CBM) and max gross weight must each be more than 0.`,
        );
      }
    }
    if (
      caps["40ft"] &&
      caps["40HQ"] &&
      caps["40ft"].cbm > caps["40HQ"].cbm
    ) {
      msgs.push(
        "Warning: 40ft CBM capacity is larger than 40HQ — a 40HQ normally holds more. Please check.",
      );
    }
    if (caps["20ft"] && caps["40ft"] && caps["20ft"].cbm > caps["40ft"].cbm) {
      msgs.push("Warning: 20ft CBM capacity is larger than 40ft. Please check.");
    }
    return msgs;
  })();
  const capacityInvalid = capacityMessages.some((m) =>
    m.includes("must each be more than 0"),
  );

  const chaseDraftFor = (item: HistoryItem): string => {
    const name = signatureName(signature);
    const sign = name ? `\nBest regards\n${name}` : "\nBest regards";
    return [
      `Hello, a gentle follow-up on PO ${item.poNumber}${item.factory ? ` (${item.factory})` : ""}.`,
      item.cutOffDate
        ? `Booking cut-off: ${fmtDateDisplay(item.cutOffDate)}.`
        : "Booking cut-off: not set.",
      `Open items: verdict ${VERDICT_LABELS[item.verdict]}, status ${statusLabel(item.status)} — still waiting for the booking amendment / corrected file and the buyer approval.`,
      "Please confirm the booking amendment to the final figures and the buyer approval, so the shipment can proceed to handover. Thank you.",
      sign,
    ].join("\n");
  };

  // Fix 4: ONE warnings system. Every active warning — document,
  // detail, short shipment, excess, container/air, cut-off, sanity,
  // inspection, blanks — is listed once, in this priority order.
  const allWarnings = useMemo(() => {
    const list: { rank: number; text: string }[] = [];
    const seen = new Set<string>();
    const add = (rank: number, text: string | null | undefined) => {
      if (!text || seen.has(text)) return;
      seen.add(text);
      list.push({ rank, text });
    };
    for (const e of detailStatus.docErrors) add(0, `Document error: ${e}`);
    if (detailStatus.docIncomplete) {
      add(
        0,
        `Document check incomplete: ${detailStatus.docIncomplete} The file was not confirmed clean.`,
      );
    }
    for (const p of detailStatus.problems) {
      add(0, `Detail check problem — ${p}`);
    }
    for (const w of detailWarnings) add(0, w);
    if (effective.detailNotRunWarning) add(0, effective.detailNotRunWarning);
    if (shortLine) add(1, shortLine);
    for (const r of effective.reasons) {
      if (r.startsWith("Short shipment")) add(1, r);
    }
    if (analysis.excessNote) add(2, analysis.excessNote);
    if (fit.status === "over") {
      for (const l of fit.lines) add(3, l);
    }
    if (airWarningText) add(3, airWarningText);
    if (cutOff.state === "passed") {
      add(
        4,
        "Booking cut-off has passed — confirm new booking plan with buyer/forwarder before handover",
      );
    } else if (
      cutOff.days != null &&
      cutOff.days <= prefs.chaseDays &&
      cutOff.state !== "none"
    ) {
      add(
        4,
        `${cutOff.text} — booking cut-off ${fmtDateDisplay(cutOffDate)}: chase the booking confirmation.`,
      );
    }
    for (const w of analysis.sanityWarnings) add(5, w);
    for (const i of analysis.issues) {
      if (!i.blocking) add(5, i.text);
    }
    if (inspectionResult === "fail" || inspectionResult === "re_inspection") {
      add(6, "Inspection has not passed — do not hand over");
    }
    for (const r of analysis.incompleteReasons) add(6, r);
    return list
      .sort((a, b) => a.rank - b.rank)
      .map((w) => w.text);
  }, [
    detailStatus, detailWarnings, shortLine, effective, analysis, fit,
    airWarningText, cutOff, cutOffDate, prefs.chaseDays, inspectionResult,
  ]);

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
        // Neutral grey-blue — deliberately distinct from Amend amber.
        return {
          border: "var(--inc-border)",
          bg: "var(--inc-bg)",
          ink: "var(--inc)",
          tile: "var(--inc)",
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
  const warningCount = allWarnings.length;
  const vs =
    effective.verdict === "ok" && warningCount > 0
      ? verdictStyle("tolerance")
      : verdictStyle(effective.verdict);
  const factoryIsListed = FACTORIES.includes(factory);

  const displayReasons = effective.reasons;

  // Verdict-card bullets: the detail-not-run warning already shows as
  // its own callout in the card, so it is not repeated as a bullet; the
  // card shows at most 5 bullets in total (excess note included).
  const cardBullets = [
    ...(effective.detailNotRunWarning
      ? displayReasons.filter((r) => r !== effective.detailNotRunWarning)
      : displayReasons),
    ...(analysis.excessNote &&
    !displayReasons.includes(analysis.excessNote) &&
    analysis.excessNote !== effective.detailNotRunWarning
      ? [analysis.excessNote]
      : []),
  ].slice(0, 5);

  // Fix 15 (PDF/report): a file-only check (booking figures left blank
  // on purpose) shows one line instead of five "… is blank" lines.
  const dummyAllBlank = FIELD_DEFS.every((d) => dummy[d.key].trim() === "");
  const pdfReasons = dummyAllBlank
    ? [
        ...displayReasons.filter((r) => !/^Booking .* is blank/.test(r)),
        "Dummy figures not provided — summary comparison skipped",
      ]
    : displayReasons;

  // Fix 12: copy-only chase drafts for the check on screen — factory
  // (confirm the booking amendment / corrected file) and buyer
  // (confirm approval), each with PO, cut-off date and open items.
  const currentChaseDrafts = {
    factory: [
      `Subject: Chase — booking confirmation needed – PO ${poNumber.trim() || "—"} – ${factory.trim() || "—"}`,
      "",
      "Dear Merchandiser,",
      "",
      `A gentle follow-up on PO ${poNumber.trim() || "—"}. The booking cut-off is ${cutOffDate ? fmtDateDisplay(cutOffDate) : "not set"} and the shipment is not yet cleared for handover.`,
      "",
      "Open items:",
      ...displayReasons.slice(0, 5).map((r) => `- ${r}`),
      "",
      "Please confirm the booking amendment to the final figures (and send the corrected packing list file if one was requested) so the shipment can proceed. Thank you.",
      signOff,
    ].join("\n"),
    buyer: [
      `Subject: Chase — approval needed – PO ${poNumber.trim() || "—"} – ${factory.trim() || "—"}`,
      "",
      buyerGreeting,
      "",
      `A gentle follow-up on PO ${poNumber.trim() || "—"}. The booking cut-off is ${cutOffDate ? fmtDateDisplay(cutOffDate) : "not set"}.`,
      "",
      "Open items:",
      ...displayReasons.slice(0, 5).map((r) => `- ${r}`),
      "",
      "Please confirm approval of the final figures so the shipment can proceed to handover. Thank you.",
      signOff,
    ].join("\n"),
  };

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
    // Fix 24: a step earns its green tick only once it has been
    // visited AND its required fields are complete.
    setVisitedSteps((s) => new Set(s).add(next));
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
  // Fix 14: repeated saves of one PO merge into a single card — the
  // latest version, with the count of saved versions for that PO.
  const recentChecks = (() => {
    const seen = new Map<string, { item: HistoryItem; count: number }>();
    for (const c of allChecks) {
      const e = seen.get(c.poNumber);
      if (e) e.count++;
      else seen.set(c.poNumber, { item: c, count: 1 });
    }
    return [...seen.values()].slice(0, 5);
  })();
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
    <div
      className="min-h-screen bg-[var(--bg)] md:flex"
      style={prefs.largeText ? { zoom: 1.15 } : undefined}
    >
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
                Buyer · {buyer.trim() || "not set"}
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
                  : "Booking (dummy) figures vs the final packing list"}
            </p>
          </div>
          <span
            className="inline-flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[13px] font-semibold text-[var(--text)]"
            aria-label={`Buyer: ${buyer.trim() || "not set"}`}
          >
            <span
              aria-hidden="true"
              className="h-2 w-2 shrink-0 rounded-full"
              style={{ backgroundColor: "var(--teal)" }}
            />
            {buyer.trim() || "Buyer not set"}
          </span>
          {view === "check" ? (
            <>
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
            </>
          ) : (
            <span
              className="text-[13px] font-medium text-[var(--dim)]"
              title="Save and PDF are available in the Checker"
            >
              Save + PDF live in the Checker
            </span>
          )}
        </div>
      </div>
      {/* v5.1 Fix 2: compact sticky verdict bar (desktop only). It
          appears when the verdict card has scrolled off the top of
          the screen and stays visible while the Copy Draft buttons
          are on screen; it renders from the live verdict state, so it
          updates as figures change. On phones the Step 5 verdict-first
          layout already keeps the verdict on screen. */}
      {view === "check" && verdictBarVisible ? (
        <div
          className="no-print fixed right-0 top-[66px] z-30 hidden md:block"
          style={{ left: 248 }}
        >
          <div className="mx-auto w-full max-w-6xl px-6">
            <div
              className="flex items-center gap-2.5 rounded-[10px] border px-3 py-2 shadow-[var(--shadow)]"
              style={{ borderColor: vs.border, backgroundColor: vs.bg }}
              role="status"
              aria-label={`Verdict: ${verdictHeading}`}
            >
              <span
                aria-hidden="true"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-sm font-extrabold text-white"
                style={{ backgroundColor: vs.tile }}
              >
                {effective.verdict === "ok"
                  ? "✓"
                  : effective.verdict === "hold"
                    ? "✗"
                    : effective.verdict === "incomplete"
                      ? "…"
                      : "⚠"}
              </span>
              <p className="flex min-w-0 items-baseline gap-2 text-[15px] text-[var(--text)]">
                <span className="shrink-0 font-extrabold">{verdictHeading}</span>
                {(cardBullets[0] ?? excessLine) ? (
                  <span className="num min-w-0 truncate font-medium text-[var(--dim)]">
                    · {cardBullets[0] ?? excessLine}
                  </span>
                ) : null}
              </p>
            </div>
          </div>
        </div>
      ) : null}
      <main className="mx-auto w-full max-w-3xl flex-1 px-3 pb-28 sm:px-4 md:max-w-6xl md:px-6 md:pb-10">
        {view === "check" ? (
        <>
        {/* Dashboard — welcome, real saved-check statistics, recent checks.
            On phones it belongs to step 1 of the wizard; on desktop it
            always heads the checker. */}
        <div className={`no-print mt-3 sm:mt-5 ${stepCls(1)}`}>
          {/* v5.1 Fix 8: on phones this header is one compact row, so
              the Step 1 form starts inside the first screen. */}
          <div className="flex items-center justify-between gap-3 sm:items-end">
            <div className="min-w-0">
              <h2 className="font-display text-xl font-bold text-[var(--text)] sm:text-2xl">
                Check a shipment
              </h2>
              <p className="mt-1 hidden max-w-2xl text-[15px] text-[var(--dim)] sm:block">
                Type the booking (dummy) figures and the final packing list
                figures — or upload the factory file. The check runs as you
                type, and your typing is autosaved on this device.
              </p>
            </div>
            <button
              type="button"
              onClick={handleNew}
              className="btn-teal flex min-h-[44px] shrink-0 items-center justify-center gap-2 rounded-[10px] px-3.5 py-2 text-sm font-bold sm:min-h-[48px] sm:px-4 sm:py-2.5 sm:text-[15px]"
            >
              <Plus size={18} aria-hidden="true" />
              New check
            </button>
          </div>

          <div className="mt-3 grid grid-cols-5 gap-2 sm:mt-4 sm:gap-3">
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
                className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-[var(--shadow)] sm:p-3.5"
              >
                <span
                  aria-hidden="true"
                  className="hidden h-8 w-8 items-center justify-center rounded-lg sm:flex"
                  style={{ backgroundColor: tint, color: ink }}
                >
                  <Icon size={17} />
                </span>
                <p className="num text-base font-bold leading-none text-[var(--text)] sm:mt-2.5 sm:text-[22px]">
                  {history.isPending ? "—" : value}
                </p>
                <p className="mt-1 text-[11px] font-medium leading-tight text-[var(--dim)] sm:text-[13px]">
                  {label}
                </p>
              </div>
            ))}
          </div>

          <section
            aria-label="Recent checks"
            className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3 shadow-[var(--shadow)] sm:mt-4 sm:p-5"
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
                {recentChecks.map(({ item, count }, idx) => (
                  <li key={item.id} className={idx > 0 ? "hidden md:block" : ""}>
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
                          {count > 1
                            ? ` · ${count} saved versions`
                            : item.version > 1
                              ? ` · v${item.version}`
                              : ""}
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
        <div className="no-print mt-3 md:hidden">
          <div className="flex items-center justify-between gap-3">
            <p className="truncate text-sm font-semibold text-[var(--accent)]">
              Step {wizardStep} of 6 — {WIZARD_STEPS[wizardStep - 1]?.en}
              <span className="hidden min-[420px]:inline">
                {" "}· {WIZARD_STEPS[wizardStep - 1]?.bn}
              </span>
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
              // Fix 24: the green tick needs complete fields AND a
              // visit; filled-but-unvisited shows a plain filled dot.
              const ticked = done && visitedSteps.has(n);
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
                        width: current ? 26 : ticked ? 20 : 14,
                        height: current ? 26 : ticked ? 20 : 14,
                        backgroundColor: ticked
                          ? "var(--ok)"
                          : current || done
                            ? "var(--accent)"
                            : "var(--surface)",
                        border: current || done
                          ? "none"
                          : "2px solid var(--border)",
                        color: "#ffffff",
                      }}
                    >
                      {current ? n : ticked ? "✓" : ""}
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
        <section className={`rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4 shadow-[var(--shadow)] sm:p-5 ${stepCls(1)}`}>
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            {stepBadge(1)}
            Order details
          </h2>
          <p className="text-sm text-[var(--dim)]">অর্ডারের তথ্য</p>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <BiLabel htmlFor="po-number" en="PO number" bn="পিও নম্বর" />
              <input
                {...FIELDS.saveCheck.poNumber}
                id="po-number"
                type="text"
                value={poNumber}
                aria-invalid={poError != null}
                onChange={(e) => {
                  setPoNumber(e.target.value);
                  if (poError) setPoError(null);
                }}
                placeholder="e.g. PO-0000"
                className={textInputCls}
              />
              {poError ? (
                <p className="mt-1 text-xs font-semibold text-[var(--danger)]" role="alert">
                  {poError}
                </p>
              ) : null}
            </div>
            <div>
              <BiLabel htmlFor="factory" en="Factory" bn="কারখানা" />
              <select
                id="factory"
                title={factory}
                value={
                  factory === ""
                    ? ""
                    : factoryIsListed && factory !== "Other"
                      ? factory
                      : "Other"
                }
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
                <option value="" disabled>
                  Select factory
                </option>
                {FACTORIES.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
              {factory === "Other" || (factory !== "" && !factoryIsListed) ? (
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
                placeholder="e.g. Example Buyer"
                className={textInputCls}
              />
            </div>
            <div>
              <BiLabel htmlFor="order-qty" en="Order qty (pcs)" bn="অর্ডার পরিমাণ (পিস)" />
              <input
                {...FIELDS.saveCheck.orderQty}
                id="order-qty"
                type="text"
                inputMode="decimal"
                value={orderQty}
                aria-invalid={figureInputError(orderQty) != null}
                onChange={(e) => {
                  setOrderQty(e.target.value);
                  setOrderHighlight(null);
                }}
                onBlur={(e) => {
                  const n = parseNum(e.target.value);
                  if (n != null && n >= 0) {
                    setOrderQty(fmtInputCommas(n, 0));
                  }
                }}
                placeholder="—"
                className={`${inputCls} ${
                  orderQty.trim() === "" || figureInputError(orderQty) != null
                    ? "border-[var(--danger)]"
                    : ""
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
              {figureInputError(orderQty) != null ? (
                <p className="mt-1 text-xs font-semibold text-[var(--danger)]" role="alert">
                  {figureInputError(orderQty)}
                </p>
              ) : orderHighlight ? (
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
              <BiLabel htmlFor="invoice-no" en="Invoice no. (optional)" bn="ইনভয়েস নম্বর" />
              <input
                {...FIELDS.saveCheck.invoiceNo}
                id="invoice-no"
                type="text"
                value={invoiceNo}
                title={invoiceNo}
                onChange={(e) => setInvoiceNo(e.target.value)}
                placeholder="Invoice number"
                className={textInputCls}
              />
            </div>
            <div>
              <BiLabel htmlFor="style" en="Style (optional)" bn="স্টাইল" />
              <input
                {...FIELDS.saveCheck.style}
                id="style"
                type="text"
                value={style}
                title={style}
                onChange={(e) => setStyle(e.target.value)}
                placeholder="Style name / number"
                className={textInputCls}
              />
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
          </div>
          <button
            type="button"
            onClick={() => setMoreOptionsOpen((o) => !o)}
            aria-expanded={moreOptionsOpen}
            className="btn-secondary mt-3 min-h-[48px] w-full rounded-[10px] px-4 py-2 text-base font-semibold md:hidden"
          >
            {moreOptionsOpen
              ? "Hide more options"
              : "More options — container, cut-off, tolerance, inspection"}
          </button>
          <div
            className={`${moreOptionsOpen ? "grid" : "hidden"} mt-3 grid-cols-1 gap-3 sm:grid-cols-2 md:grid`}
          >
            <div>
              <BiLabel htmlFor="container" en="Container (optional)" bn="কনটেইনার" />
              <input
                {...FIELDS.saveCheck.container}
                id="container"
                type="text"
                value={container}
                title={container}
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
              {chaseActive ? (
                <span
                  className="ml-2 inline-block rounded-full px-2.5 py-1 text-sm font-bold"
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
              <BiLabel htmlFor="air-qty" en="Air qty included in this shipment (pcs)" bn="এয়ার পরিমাণ (পিস)" />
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
                Counted in cumulative shipped; do not add if already inside
                ship qty. Filled from the file when it states an AIR QTY.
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
                <option value="dummy">Booking (dummy) figures</option>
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
            placeholder={"Ship qty: 9,980\nCartons: 200\nCBM: 12.48\nNet weight: 2,495.00\nGross weight: 2,744.50"}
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
            title="Booking (dummy) figures"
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
            <span className="bn-label block text-sm font-normal text-[var(--muted)]">একসাথে একাধিক ফাইল যাচাই</span>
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
            id="verdict-card"
            className={`rounded-[var(--radius)] border p-5 shadow-[var(--shadow)] ${stepCls(5)} md:sticky md:top-[84px] md:z-10 md:order-1`}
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
            {/* Fix 4: one short "because:" list — at most 5 distinct
                reasons, each shown once on the whole page. */}
            <p className="mt-3 text-sm font-bold uppercase tracking-wide text-[var(--dim)]">
              because:
            </p>
            <ul className="mt-1 list-disc space-y-1 pl-5 text-base text-[var(--text)]">
              {cardBullets.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            {chaseActive ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <span
                  className="inline-block rounded-full px-2.5 py-1 text-sm font-bold"
                  style={{
                    color: "var(--warn-ink)",
                    backgroundColor: "var(--warn-bg)",
                    border: "1px solid var(--warn-border)",
                  }}
                >
                  ⚠ Chase — cut-off {fmtDateDisplay(cutOffDate)}
                </span>
                <button
                  type="button"
                  onClick={() => setChaseOpen(true)}
                  className="btn-secondary min-h-[44px] rounded-[10px] px-3 py-2 text-sm font-semibold"
                >
                  Chase draft
                </button>
              </div>
            ) : null}
          </div>

          {fit.lines.length > 0 && shipmentMode !== "Air" ? (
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

          {/* Fix 2: air freight has its own section — volumetric weight
              never appears under Per-style results, and the sea
              container-fit block is hidden in Air mode. */}
          {shipmentMode === "Air" || shipmentMode === "Sea-Air" || airTotal > 0 ? (
            <section
              className={`rounded-[var(--radius)] border p-4 shadow-[var(--shadow)] ${stepCls(5)} md:order-6`}
              style={{
                borderColor: airWarningText ? "var(--warn-border)" : "var(--border)",
                backgroundColor: airWarningText ? "var(--warn-bg)" : "var(--surface)",
              }}
              aria-label="Air freight"
            >
              <h3 className="font-display text-lg font-bold text-[var(--text)]">
                Air freight
                <span className="bn-label block text-sm font-normal text-[var(--muted)]">
                  এয়ার ফ্রেইট
                </span>
              </h3>
              {volumetric != null ? (
                <p className="num mt-1 text-base text-[var(--text)]">
                  Volumetric weight: {fmtVal(volumetric.kg, 2)} kg (CBM ×{" "}
                  {volumetricFactor} kg per CBM) · Gross weight{" "}
                  {fmtVal(volumetric.gross, 2)} kg
                </p>
              ) : (
                <p className="mt-1 text-sm text-[var(--dim)]">
                  Type the final CBM to compute the volumetric weight.
                </p>
              )}
              {airTotal > 0 ? (
                <p className="mt-1 text-sm text-[var(--text)]">
                  Air qty included in this shipment: {fmtVal(airTotal, 0)} pcs
                  — counted in the cumulative shipped qty.
                </p>
              ) : null}
              {airWarningText ? (
                <p className="mt-2 text-base font-semibold text-[var(--text)]" role="alert">
                  ⚠ {airWarningText}
                </p>
              ) : null}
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
                {/* Fix 20: grouped by check group — problem groups
                    open, passing groups collapsed to one line each. */}
                <div className="mt-2 space-y-2">
                  {DETAIL_GROUPS.map((g) => ({
                    title: g.title,
                    lines: detailResult.lines.filter((l) =>
                      g.labels.includes(l.label),
                    ),
                  }))
                    .concat([
                      {
                        title: "Other checks",
                        lines: detailResult.lines.filter(
                          (l) =>
                            !DETAIL_GROUPS.some((g) =>
                              g.labels.includes(l.label),
                            ),
                        ),
                      },
                    ])
                    .filter((g) => g.lines.length > 0)
                    .map((g) => {
                      const problems = g.lines.filter((l) => !l.ok).length;
                      return (
                        <details
                          key={g.title}
                          open={problems > 0}
                          className="rounded-xl border border-[var(--border)] px-3 py-2"
                        >
                          <summary className="min-h-[44px] cursor-pointer py-2 text-base font-bold text-[var(--text)]">
                            {g.title} —{" "}
                            {problems > 0
                              ? `${problems} problem${problems > 1 ? "s" : ""}`
                              : "all pass ✓"}
                          </summary>
                          <ul className="space-y-2 pb-1 text-base text-[var(--text)]">
                            {g.lines.map((l) => (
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
                          </ul>
                        </details>
                      );
                    })}
                </div>
                <ul className="mt-2 space-y-2 text-base text-[var(--text)]">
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
          {styleCalcs.length > 0 || versionCompare.length > 0 ? (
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
            {/* Phone: stacked rows (label, Booking → Final, difference chip) */}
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
                    Booking {fmtVal(row.dummy, row.def.decimals)} →{" "}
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
                  <th scope="col" className="px-2 py-2.5 text-right font-semibold">Booking</th>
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
              Difference = Final − Booking.{" "}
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
                    {s.dummy == null ? "—" : s.dummy.toFixed(sanityDecimals(s.key))} →{" "}
                    <span className="font-bold text-[var(--text)]">
                      {s.final == null ? "—" : s.final.toFixed(sanityDecimals(s.key))}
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
                  <th scope="col" className="px-2 py-2.5 text-right font-semibold">Booking</th>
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
                      {s.dummy == null ? "—" : s.dummy.toFixed(sanityDecimals(s.key))}
                    </td>
                    <td className="num px-2 py-3 text-right text-base text-[var(--text)]">
                      {s.final == null ? "—" : s.final.toFixed(sanityDecimals(s.key))}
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

          {/* Warnings — Fix 4: the ONE warnings box. Every active
              warning appears here once, in priority order; the
              "✓ No warnings" line may appear only on a green OK. */}
          {allWarnings.length > 0 ? (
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
                <span className="bn-label block text-sm font-normal text-[var(--muted)]">
                  সতর্কতা
                </span>
              </h2>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-base text-[var(--text)]">
                {allWarnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </section>
          ) : effective.verdict === "ok" ? (
            <section
              className={`rounded-[var(--radius)] border p-4 ${stepCls(5)} md:order-5`}
              style={{ borderColor: "var(--ok-border)", backgroundColor: "var(--ok-bg)" }}
            >
              <p className="text-base font-semibold" style={{ color: "var(--ok)" }}>
                ✓ No warnings. All figures match and nothing is missing.
              </p>
            </section>
          ) : null}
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
              className="btn-secondary min-h-[52px] w-full rounded-[10px] px-5 py-3 text-lg font-bold disabled:opacity-60 sm:w-auto sm:flex-1"
            >
              {saving ? "Saving…" : "Save this check"}
              <span className="bn-label block text-xs font-semibold">এই চেকটি সেভ করুন</span>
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
              disabled={figuresInvalid}
              className="btn-secondary min-h-[52px] w-full rounded-[10px] px-4 py-3 text-base font-semibold disabled:opacity-60 sm:w-auto"
            >
              {copied === "whatsapp" ? "Copied" : "Copy WhatsApp summary"}
            </button>
          </div>
          {/* Fix 13: the WhatsApp summary is previewed on screen
              (read-only) before it is copied. */}
          <div className="no-print mt-3">
            <label
              htmlFor="whatsapp-preview"
              className="text-sm font-semibold text-[var(--text)]"
            >
              WhatsApp summary preview
            </label>
            <textarea
              id="whatsapp-preview"
              readOnly
              rows={Math.min(10, whatsappText.split("\n").length + 1)}
              value={whatsappText}
              className="mt-1.5 w-full rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--surface-alt)] px-3.5 py-3 text-base leading-relaxed text-[var(--text)]"
            />
          </div>
          {figuresInvalid ? (
            <p
              className="no-print mt-3 rounded-[10px] border px-3.5 py-3 text-base font-bold"
              style={{
                borderColor: "var(--danger-border)",
                backgroundColor: "var(--danger-bg)",
                color: "var(--danger)",
              }}
              role="alert"
            >
              A figure above is invalid (negative or not a number). Fix it
              before copying a draft — drafts are blocked while figures are
              invalid.
            </p>
          ) : null}
          <div aria-live="polite">
            {saveMsg ? (
              <p className="mt-2 text-base font-semibold" style={{ color: "var(--ok)" }}>
                {saveMsg}
              </p>
            ) : null}
            {saveError ? (
              <p className="mt-2 text-base font-semibold" style={{ color: "var(--danger)" }} role="alert">
                {saveError}
              </p>
            ) : null}
          </div>
          {loadedId != null ? (
            <p className="mt-1 text-sm text-[var(--dim)]">
              This check is saved in My checks.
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
          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-3">
            <button
              type="button"
              onClick={() => void copyText(emailA, "emailA")}
              disabled={figuresInvalid}
              className="btn-primary min-h-[52px] flex-1 rounded-[10px] px-5 py-3 text-lg font-bold disabled:opacity-60"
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
            Draft B — to buyer{buyer.trim() ? ` (${buyer.trim()})` : ""} (booking
            approval)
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
          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-3">
            <button
              type="button"
              onClick={() => void copyText(emailB, "emailB")}
              disabled={figuresInvalid}
              className="btn-secondary min-h-[52px] flex-1 rounded-[10px] px-5 py-3 text-lg font-bold disabled:opacity-60"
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
          {/* v5.1 Fix 7: device note — History lives in this browser,
              so moving to another device means carrying a backup. */}
          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] px-3.5 py-3">
            <p className="min-w-0 flex-1 text-sm font-semibold text-[var(--text)]">
              History is saved in this browser. To use it on another device,
              Export backup here and Import backup there.
            </p>
            <button
              type="button"
              onClick={() => void handleExportBackup()}
              className="btn-secondary min-h-[44px] shrink-0 rounded-[10px] px-4 py-2 text-sm font-bold"
            >
              Export backup
            </button>
          </div>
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
              <label htmlFor="history-status-filter" className="sr-only">
                Filter history by status
              </label>
              <select
                id="history-status-filter"
                value={historyStatus}
                onChange={(e) => setHistoryStatus(e.target.value)}
                className={textInputCls}
              >
                <option value="all">All statuses</option>
                {STATUS_OPTIONS.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="w-full sm:w-auto">
              <label htmlFor="history-from" className="text-xs font-semibold text-[var(--dim)]">
                From date
              </label>
              <input
                id="history-from"
                type="date"
                value={historyFrom}
                onChange={(e) => setHistoryFrom(e.target.value)}
                className={textInputCls}
              />
            </div>
            <div className="w-full sm:w-auto">
              <label htmlFor="history-to" className="text-xs font-semibold text-[var(--dim)]">
                To date
              </label>
              <input
                id="history-to"
                type="date"
                value={historyTo}
                onChange={(e) => setHistoryTo(e.target.value)}
                className={textInputCls}
              />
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
              Export shown checks ({filteredHistory.length})
            </button>
            <button
              type="button"
              onClick={() => void exportWeeklySummary()}
              className="btn-secondary min-h-[52px] w-full rounded-[10px] px-4 py-3 text-base font-semibold sm:w-auto"
            >
              Weekly summary (last 7 days, all)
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
              ? fmtDateTimeDisplay(v4Settings.data.lastBackup)
              : "never"}{" "}
            · Storage used: approx{" "}
            {(
              JSON.stringify(history.data?.checks ?? []).length / 1024
            ).toFixed(1)}{" "}
            KB (saved checks)
          </p>
          {prefs.backupReminderDays > 0 &&
          (!v4Settings.data?.lastBackup ||
            Date.now() - new Date(v4Settings.data.lastBackup).getTime() >
              prefs.backupReminderDays * 24 * 60 * 60 * 1000) ? (
            <p
              className="mt-2 rounded-[10px] border px-3.5 py-2.5 text-sm font-bold"
              style={{
                borderColor: "var(--warn-border)",
                backgroundColor: "var(--warn-bg)",
                color: "var(--warn-ink)",
              }}
              role="status"
            >
              ⚠ Backup reminder: your last backup is more than{" "}
              {prefs.backupReminderDays} day
              {prefs.backupReminderDays === 1 ? "" : "s"} old. Tap “Export
              backup” above to download a fresh one.
            </p>
          ) : null}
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
              {groupTotals.filteredCount !== groupTotals.count ? (
                <p className="mt-0.5 text-sm font-semibold text-[var(--warn-ink)]">
                  Showing {groupTotals.filteredCount} of {groupTotals.count}{" "}
                  checks in group (filtered)
                </p>
              ) : null}
              <p className="num mt-0.5 text-sm text-[var(--text)]">
                Group total (whole group): {fmtVal(groupTotals.pcs, 0)} pcs · {fmtVal(groupTotals.cartons, 0)} cartons ·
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
              {groupTotals.count > 0 && groupFit && groupFit.lines.length > 0 ? (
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
              {/* v5.1 Fix 7: an empty History on a new device must not
                  look broken — the same device note, with Import backup
                  up front so a backup from the old device restores it. */}
              <p className="max-w-md text-sm font-semibold text-[var(--text)]">
                History is saved in this browser. To use it on another
                device, Export backup here and Import backup there.
              </p>
              <label
                htmlFor="import-backup-file-empty"
                className="btn-primary inline-flex min-h-[48px] cursor-pointer items-center justify-center rounded-[10px] px-4 py-2.5 text-base font-bold"
              >
                Import backup
              </label>
              <input
                id="import-backup-file-empty"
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
                  setHistoryStatus("all");
                  setHistoryFrom("");
                  setHistoryTo("");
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
                          ? ` · Cut-off ${fmtDateDisplay(item.cutOffDate)} (${cutOffInfo(item.cutOffDate).text})`
                          : ""}
                        {item.containerGroup ? ` · Group: ${item.containerGroup}` : ""}
                        {item.inspectionResult && item.inspectionResult !== "not_yet"
                          ? ` · Inspection: ${INSPECTION_OPTIONS.find((o) => o.value === item.inspectionResult)?.label ?? item.inspectionResult}${item.inspectionDate ? ` (${fmtDateDisplay(item.inspectionDate)})` : ""}`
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
                      {(() => {
                        const ov = statusOverrides.find(
                          (o) => o.checkId === item.id,
                        );
                        return ov ? (
                          <span className="block text-sm font-semibold text-[var(--dim)]">
                            Handed over by override (inspection: {ov.result})
                            on {fmtDateDisplay(ov.at)}.
                          </span>
                        ) : null;
                      })()}
                    </button>
                    {verdictBadge(item)}
                    {itemNeedsChase(item) ? (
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
                        handleStatusChange(
                          item,
                          e.target.value as CheckStatus,
                        )
                      }
                      className="min-h-[48px] w-full flex-1 rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-2 py-1 text-base font-semibold text-[var(--text)] sm:min-h-11 sm:text-sm"
                    >
                      {STATUS_OPTIONS.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                    {itemNeedsChase(item) ? (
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
                      onClick={() => handleDeleteCheck(item)}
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
          <p className="bn-label text-sm text-[var(--dim)]">সেটিংস</p>

          {/* Fix 31a: report letterhead. The Name field is the same
              value as the Step 6 signature; Designation and Company
              print under it in the drafts and in the PDF header. */}
          <h3 className="mt-4 text-base font-bold text-[var(--text)]">
            Your details (report letterhead)
            <span className="bn-label block text-sm font-normal text-[var(--muted)]">আপনার তথ্য</span>
          </h3>
          <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="set-name" className="text-xs font-semibold text-[var(--dim)]">
                Your name (signature)
              </label>
              <input
                id="set-name"
                type="text"
                {...FIELDS.saveSignature.signature}
                value={signature}
                onChange={(e) => setSignature(e.target.value)}
                placeholder="Your name"
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="set-designation" className="text-xs font-semibold text-[var(--dim)]">
                Designation
              </label>
              <input
                id="set-designation"
                type="text"
                value={desigDraft}
                onChange={(e) => setDesigDraft(e.target.value)}
                placeholder="e.g. QA Officer"
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="set-company" className="text-xs font-semibold text-[var(--dim)]">
                Company
              </label>
              <input
                id="set-company"
                type="text"
                value={companyDraft}
                onChange={(e) => setCompanyDraft(e.target.value)}
                placeholder="Company name"
                className={inputCls}
              />
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              signatureMutation.mutate(signature);
              savePrefs(
                { designation: desigDraft, company: companyDraft },
                "Letterhead saved — the name, designation and company now appear in the drafts and the PDF header.",
              );
            }}
            className="btn-secondary mt-2 min-h-[48px] rounded-[10px] px-4 py-2 text-base font-semibold"
          >
            Save your details
          </button>

          {/* Fix 31b: defaults applied to every New check. */}
          <h3 className="mt-5 text-base font-bold text-[var(--text)]">
            Defaults for new checks
            <span className="bn-label block text-sm font-normal text-[var(--muted)]">নতুন চেকের ডিফল্ট</span>
          </h3>
          <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <label htmlFor="set-def-buyer" className="text-xs font-semibold text-[var(--dim)]">
                Default buyer
              </label>
              <input
                id="set-def-buyer"
                type="text"
                value={defBuyerDraft}
                onChange={(e) => setDefBuyerDraft(e.target.value)}
                placeholder="e.g. Example Buyer"
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="set-buyer-contact" className="text-xs font-semibold text-[var(--dim)]">
                Buyer contact name (Draft B greeting)
              </label>
              <input
                id="set-buyer-contact"
                type="text"
                value={buyerContactDraft}
                onChange={(e) => setBuyerContactDraft(e.target.value)}
                placeholder="e.g. Buyer contact"
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="set-def-factory" className="text-xs font-semibold text-[var(--dim)]">
                Default factory
              </label>
              <input
                id="set-def-factory"
                type="text"
                value={defFactoryDraft}
                onChange={(e) => setDefFactoryDraft(e.target.value)}
                placeholder="e.g. Example Factory"
                className={inputCls}
              />
            </div>
            <div>
              <label htmlFor="set-def-mode" className="text-xs font-semibold text-[var(--dim)]">
                Default shipment mode
              </label>
              <select
                id="set-def-mode"
                value={defModeDraft}
                onChange={(e) => setDefModeDraft(e.target.value)}
                className={inputCls}
              >
                <option value="">Sea (app default)</option>
                <option value="Sea">Sea</option>
                <option value="Air">Air</option>
                <option value="Sea-Air">Sea-Air</option>
              </select>
            </div>
            <div>
              <label htmlFor="set-def-ctype" className="text-xs font-semibold text-[var(--dim)]">
                Default container type
              </label>
              <select
                id="set-def-ctype"
                value={defCTypeDraft}
                onChange={(e) => setDefCTypeDraft(e.target.value)}
                className={inputCls}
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
              <label htmlFor="set-def-ccount" className="text-xs font-semibold text-[var(--dim)]">
                Default number of containers
              </label>
              <input
                id="set-def-ccount"
                type="text"
                inputMode="decimal"
                value={defCCountDraft}
                onChange={(e) => setDefCCountDraft(e.target.value)}
                placeholder="e.g. 1"
                className={inputCls}
              />
            </div>
          </div>
          <button
            type="button"
            onClick={() =>
              savePrefs(
                {
                  defaultBuyer: defBuyerDraft,
                  buyerContact: buyerContactDraft,
                  defaultFactory: defFactoryDraft,
                  defaultMode: defModeDraft,
                  defaultContainerType: defCTypeDraft,
                  defaultContainerCount: defCCountDraft,
                },
                "Defaults saved — every New check opens with them.",
              )
            }
            className="btn-secondary mt-2 min-h-[48px] rounded-[10px] px-4 py-2 text-base font-semibold"
          >
            Save defaults
          </button>

          {/* Fix 31c/d/f: chase timing, sanity sensitivity, backup care. */}
          <h3 className="mt-5 text-base font-bold text-[var(--text)]">
            Checking &amp; reminders
            <span className="bn-label block text-sm font-normal text-[var(--muted)]">যাচাই ও অনুস্মারক</span>
          </h3>
          <div className="mt-2 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label htmlFor="set-chase-days" className="text-xs font-semibold text-[var(--dim)]">
                Warn before cut-off (days)
              </label>
              <input
                id="set-chase-days"
                type="text"
                inputMode="decimal"
                value={chaseDaysDraft}
                onChange={(e) => setChaseDaysDraft(e.target.value)}
                className={inputCls}
              />
              <p className="mt-1 text-xs text-[var(--dim)]">
                The Chase badge and chase draft appear when the booking
                cut-off is this many days away (or passed). Default 2.
              </p>
            </div>
            <div>
              <label htmlFor="set-sanity" className="text-xs font-semibold text-[var(--dim)]">
                Typing-mistake warning threshold %
              </label>
              <input
                id="set-sanity"
                type="text"
                inputMode="decimal"
                value={sanityDraft}
                onChange={(e) => setSanityDraft(e.target.value)}
                className={inputCls}
              />
              <p className="mt-1 text-xs text-[var(--dim)]">
                A sanity ratio (kg per piece, kg per carton…) changing by
                at least this % warns as a possible typing mistake.
                Default 5, range 1–50.
              </p>
            </div>
            <div>
              <label htmlFor="set-backup-days" className="text-xs font-semibold text-[var(--dim)]">
                Remind me to export backup every (days)
              </label>
              <input
                id="set-backup-days"
                type="text"
                inputMode="decimal"
                value={backupDaysDraft}
                onChange={(e) => setBackupDaysDraft(e.target.value)}
                className={inputCls}
              />
              <p className="mt-1 text-xs text-[var(--dim)]">
                My checks shows a reminder banner when the last backup is
                older than this. 0 = off. Default 7.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              const chase = parseNum(chaseDaysDraft);
              const sanity = parseNum(sanityDraft);
              const backup = parseNum(backupDaysDraft);
              savePrefs(
                {
                  chaseDays: chase != null ? Math.max(0, Math.min(30, chase)) : prefs.chaseDays,
                  sanityThresholdPct: sanity != null ? Math.max(1, Math.min(50, sanity)) : prefs.sanityThresholdPct,
                  backupReminderDays: backup != null ? Math.max(0, Math.min(365, backup)) : prefs.backupReminderDays,
                },
                "Checking settings saved.",
              );
            }}
            className="btn-secondary mt-2 min-h-[48px] rounded-[10px] px-4 py-2 text-base font-semibold"
          >
            Save checking settings
          </button>

          {/* Fix 11: buyer tolerances editor. */}
          <h3 className="mt-5 text-base font-bold text-[var(--text)]">
            Buyer tolerances
            <span className="bn-label block text-sm font-normal text-[var(--muted)]">ক্রেতার সহনসীমা</span>
          </h3>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            The order-excess tolerance % saved per buyer. Picking a buyer
            in a check restores its %.
          </p>
          <div className="mt-2 space-y-2">
            {tolRows.map((row, i) => (
              <div key={row.buyer} className="flex flex-wrap items-end gap-2">
                <span className="min-w-32 flex-1 text-base font-semibold text-[var(--text)]">
                  {row.buyer}
                </span>
                <label className="sr-only" htmlFor={`tol-${i}`}>
                  Tolerance % for {row.buyer}
                </label>
                <span className="block w-28 shrink-0">
                  <input
                    id={`tol-${i}`}
                    type="text"
                    inputMode="decimal"
                    value={row.pct}
                    onChange={(e) =>
                      setTolRows((rs) =>
                        rs.map((r, j) => (j === i ? { ...r, pct: e.target.value } : r)),
                      )
                    }
                    className={inputCls}
                  />
                </span>
                <span className="pb-3 text-sm text-[var(--dim)]">%</span>
                <button
                  type="button"
                  onClick={() => {
                    const n = parseNum(row.pct);
                    if (n != null && n >= 0) {
                      buyerToleranceMutation.mutate({
                        buyer: row.buyer,
                        tolerancePct: n,
                      });
                      setSettingsMsg(`Tolerance for ${row.buyer} saved: ${n}%.`);
                    }
                  }}
                  className="btn-secondary min-h-[48px] rounded-[10px] px-3 py-2 text-sm font-semibold"
                >
                  Save
                </button>
              </div>
            ))}
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-32 flex-1">
                <label htmlFor="tol-new-buyer" className="text-xs font-semibold text-[var(--dim)]">
                  Add a buyer
                </label>
                <input
                  id="tol-new-buyer"
                  type="text"
                  value={newBuyerName}
                  onChange={(e) => setNewBuyerName(e.target.value)}
                  placeholder="Buyer name"
                  className={inputCls}
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  const name = newBuyerName.trim();
                  if (name && !tolRows.some((r) => r.buyer === name)) {
                    setTolRows((rs) => [...rs, { buyer: name, pct: "0" }]);
                    setNewBuyerName("");
                  }
                }}
                className="btn-secondary min-h-[48px] rounded-[10px] px-3 py-2 text-sm font-semibold"
              >
                Add buyer
              </button>
            </div>
          </div>

          {/* Fix 31j: default Cc hints per buyer / factory. */}
          <h3 className="mt-5 text-base font-bold text-[var(--text)]">
            Default Cc hints
            <span className="bn-label block text-sm font-normal text-[var(--muted)]">সিসি পরামর্শ</span>
          </h3>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            A copy-only “Cc:” line shown at the top of Draft A and Draft B
            when the buyer (or factory) matches, e.g. “Buyer contact”.
          </p>
          <div className="mt-2 space-y-2">
            {ccRows.map((row, i) => (
              <div key={i} className="flex flex-wrap items-end gap-2">
                <div className="min-w-32 flex-1">
                  <label className="sr-only" htmlFor={`cc-name-${i}`}>
                    Buyer or factory name
                  </label>
                  <input
                    id={`cc-name-${i}`}
                    type="text"
                    value={row.name}
                    onChange={(e) =>
                      setCcRows((rs) =>
                        rs.map((r, j) => (j === i ? { ...r, name: e.target.value } : r)),
                      )
                    }
                    placeholder="Buyer or factory"
                    className={inputCls}
                  />
                </div>
                <div className="min-w-40 flex-[2]">
                  <label className="sr-only" htmlFor={`cc-hint-${i}`}>
                    Cc hint text
                  </label>
                  <input
                    id={`cc-hint-${i}`}
                    type="text"
                    value={row.hint}
                    onChange={(e) =>
                      setCcRows((rs) =>
                        rs.map((r, j) => (j === i ? { ...r, hint: e.target.value } : r)),
                      )
                    }
                    placeholder="Cc text, e.g. Buyer contact"
                    className={inputCls}
                  />
                </div>
                <button
                  type="button"
                  onClick={() =>
                    setCcRows((rs) => rs.filter((_, j) => j !== i))
                  }
                  aria-label={`Remove Cc hint for ${row.name || "this row"}`}
                  className="min-h-[48px] rounded-lg px-3 py-2 text-sm font-semibold text-[var(--danger)]"
                >
                  Remove
                </button>
              </div>
            ))}
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setCcRows((rs) => [...rs, { name: "", hint: "" }])}
                className="btn-secondary min-h-[48px] rounded-[10px] px-3 py-2 text-sm font-semibold"
              >
                Add a Cc hint
              </button>
              <button
                type="button"
                onClick={() =>
                  savePrefs(
                    {
                      ccHints: Object.fromEntries(
                        ccRows
                          .filter((r) => r.name.trim() !== "")
                          .map((r) => [r.name.trim(), r.hint]),
                      ),
                    },
                    "Cc hints saved.",
                  )
                }
                className="btn-secondary min-h-[48px] rounded-[10px] px-3 py-2 text-sm font-semibold"
              >
                Save Cc hints
              </button>
            </div>
          </div>

          {/* Fix 31g/h/i: display + PDF options (saved immediately). */}
          <h3 className="mt-5 text-base font-bold text-[var(--text)]">
            Display &amp; PDF
            <span className="bn-label block text-sm font-normal text-[var(--muted)]">প্রদর্শন ও পিডিএফ</span>
          </h3>
          <div className="mt-2 space-y-2">
            <label className="flex min-h-[48px] items-center gap-3 text-base font-semibold text-[var(--text)]">
              <input
                type="checkbox"
                checked={prefs.largeText}
                onChange={(e) => savePrefs({ largeText: e.target.checked })}
                className="h-5 w-5"
              />
              Large text (about 15% bigger, everywhere)
            </label>
            <label className="flex min-h-[48px] items-center gap-3 text-base font-semibold text-[var(--text)]">
              <input
                type="checkbox"
                checked={prefs.banglaLabels}
                onChange={(e) => savePrefs({ banglaLabels: e.target.checked })}
                className="h-5 w-5"
              />
              Bangla labels (off = English only)
            </label>
            <label className="flex min-h-[48px] items-center gap-3 text-base font-semibold text-[var(--text)]">
              <input
                type="checkbox"
                checked={prefs.pdfDrafts}
                onChange={(e) => savePrefs({ pdfDrafts: e.target.checked })}
                className="h-5 w-5"
              />
              Include drafts in PDF
            </label>
            <label className="flex min-h-[48px] items-center gap-3 text-base font-semibold text-[var(--text)]">
              <input
                type="checkbox"
                checked={prefs.pdfDetail}
                onChange={(e) => savePrefs({ pdfDetail: e.target.checked })}
                className="h-5 w-5"
              />
              Include detail-check lines in PDF
            </label>
          </div>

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
            <span className="bn-label block text-sm font-normal text-[var(--muted)]">কারখানার লেআউট</span>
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
                let lay: FactoryLayout | null = null;
                try {
                  lay = JSON.parse(l.layoutJson) as FactoryLayout;
                } catch {
                  lay = null;
                }
                const stale = (lay?.version ?? 0) < LAYOUT_VERSION;
                return (
                  <li key={l.factory} className="py-3">
                    <p className="text-base text-[var(--text)]">
                      <span className="font-bold">{l.factory}</span>
                      {stale ? (
                        <span
                          className="ml-2 rounded-full px-2 py-0.5 text-xs font-bold"
                          style={{
                            color: "var(--warn-ink)",
                            backgroundColor: "var(--warn-bg)",
                            border: "1px solid var(--warn-border)",
                          }}
                        >
                          Old parser — will re-read on next upload
                        </span>
                      ) : null}
                    </p>
                    <p className="mt-0.5 text-sm text-[var(--dim)]">
                      {lay
                        ? `Sheet “${lay.sheetName}” · header row ${lay.headerRow + 1} · ${Object.keys(lay.sizeCols).length} size columns · parser v${lay.version} · saved ${fmtDateDisplay(l.updatedAt)}`
                        : `Saved ${fmtDateDisplay(l.updatedAt)}`}
                    </p>
                    <div className="mt-2 flex flex-wrap items-end gap-2">
                      <div>
                        <label
                          htmlFor={`rename-${l.factory}`}
                          className="text-xs font-semibold text-[var(--dim)]"
                        >
                          Rename factory
                        </label>
                        <input
                          id={`rename-${l.factory}`}
                          type="text"
                          {...FIELDS.saveFactoryLayout.factory}
                          value={layoutRename[l.factory] ?? l.factory}
                          onChange={(e) =>
                            setLayoutRename((m) => ({
                              ...m,
                              [l.factory]: e.target.value,
                            }))
                          }
                          className={inputCls}
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          const next = (layoutRename[l.factory] ?? "").trim();
                          if (next && next !== l.factory) {
                            layoutMutation.mutate({
                              factory: next,
                              layoutJson: l.layoutJson,
                            });
                            deleteLayoutMutation.mutate(l.factory);
                            setSettingsMsg(
                              `Layout renamed from ${l.factory} to ${next}.`,
                            );
                          }
                        }}
                        className="btn-secondary min-h-[48px] rounded-[10px] px-3 py-2 text-sm font-semibold"
                      >
                        Rename
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (lay) {
                            layoutMutation.mutate({
                              factory: l.factory,
                              layoutJson: JSON.stringify({
                                ...lay,
                                version: 0,
                              }),
                            });
                            setSettingsMsg(
                              `${l.factory}: layout marked old — it will be re-detected fresh on the next upload.`,
                            );
                          }
                        }}
                        className="btn-secondary min-h-[48px] rounded-[10px] px-3 py-2 text-sm font-semibold"
                      >
                        Re-read fresh
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmState({
                            title: `Delete layout for ${l.factory}?`,
                            body: "The saved layout will be removed. The next upload for this factory is detected fresh. You can undo for 10 seconds.",
                            confirmLabel: "Delete layout",
                            onConfirm: () => {
                              deleteLayoutMutation.mutate(l.factory);
                              offerUndo(`Layout for ${l.factory} deleted`, () =>
                                layoutMutation.mutate({
                                  factory: l.factory,
                                  layoutJson: l.layoutJson,
                                }),
                              );
                            },
                          })
                        }
                        aria-label={`Delete saved layout for ${l.factory}`}
                        className="min-h-[48px] rounded-lg px-3 py-2 text-sm font-semibold text-[var(--danger)]"
                      >
                        Delete
                      </button>
                    </div>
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
          {capacityMessages.length > 0 ? (
            <ul className="mt-3 space-y-1" aria-live="polite">
              {capacityMessages.map((m) => (
                <li
                  key={m}
                  className="text-sm font-semibold"
                  style={{
                    color: m.startsWith("Warning")
                      ? "var(--warn-ink)"
                      : "var(--danger)",
                  }}
                >
                  {m.startsWith("Warning") ? "⚠ " : "✗ "}
                  {m}
                </li>
              ))}
            </ul>
          ) : null}
          <button
            type="button"
            disabled={capacityMutation.isPending || capacityInvalid}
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
            <li>Pick the factory, type the PO number and order qty. A default factory and buyer can be saved in Settings.</li>
            <li>
              Type the booking (dummy) figures and the final figures — or upload a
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
              {wizardStep > 1 ? (
                <button
                  type="button"
                  onClick={() => goStep(wizardStep - 1)}
                  className="btn-secondary min-h-[52px] flex-1 rounded-[10px] px-3 py-2 text-base font-semibold"
                >
                  ← Back
                </button>
              ) : null}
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
          onCancel={() => {
            setPendingImport(null);
            showToast("Cancelled — your typed figures are unchanged");
          }}
        />
      ) : null}

      {pendingDetail ? (
        <DetailConfirmDialog
          result={pendingDetail.result}
          source={pendingDetail.source}
          typedOrderQty={orderQty}
          onConfirm={confirmDetail}
          onCancel={() => {
            setPendingDetail(null);
            showToast("Cancelled — your typed figures are unchanged");
          }}
        />
      ) : null}

      {pendingMulti ? (
        <MultiConfirmDialog
          multi={pendingMulti.multi}
          target={pendingMulti.target}
          typedOrderQty={orderQty}
          layoutNote={
            pendingMultiLayoutApplied
              ? "Saved layout applied — figures may differ from a fresh read."
              : null
          }
          onReReadFresh={() => void reReadFreshMulti()}
          onConfirm={(prevMap, orderChoice) =>
            void confirmMulti(prevMap, orderChoice)
          }
          onCancel={cancelPendingMulti}
        />
      ) : null}

      {invoiceDup ? (
        <ModalShell
          label="Invoice number already used under a different PO"
          onCancel={() => setInvoiceDup(null)}
        >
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
        </ModalShell>
      ) : null}

      {pendingBackupImport ? (
        <ModalShell
          label="Restore backup"
          onCancel={() => setPendingBackupImport(null)}
        >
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
        </ModalShell>
      ) : null}

      {chaseItem ? (
        <ModalShell
          label={`Chase message for PO ${chaseItem.poNumber}`}
          onCancel={() => setChaseItem(null)}
        >
            <h2 className="font-display text-lg font-bold text-[var(--text)]">
              Chase — PO {chaseItem.poNumber}
            </h2>
            <p className="mt-1 text-sm text-[var(--dim)]">
              This check still needs chasing — its booking cut-off is close
              or has passed, or it has been waiting at “Sent to factory” for
              more than 2 working days. Copy this follow-up message and
              send it yourself — nothing is sent from this app.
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
        </ModalShell>
      ) : null}

      {dupChoices ? (
        <ModalShell
          label="This PO is already in history"
          onCancel={() => setDupChoices(null)}
        >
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
        </ModalShell>
      ) : null}

      {confirmState ? (
        <ModalShell
          label={confirmState.title}
          onCancel={() => setConfirmState(null)}
        >
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            {confirmState.title}
          </h2>
          <p className="mt-1 text-sm text-[var(--dim)]">{confirmState.body}</p>
          <div className="mt-4 flex flex-col gap-2">
            <button
              type="button"
              onClick={() => {
                const fn = confirmState.onConfirm;
                setConfirmState(null);
                fn();
              }}
              className="btn-primary min-h-[52px] rounded-[10px] px-5 py-3 text-lg font-bold"
            >
              {confirmState.confirmLabel}
            </button>
            <button
              type="button"
              onClick={() => setConfirmState(null)}
              className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
            >
              Cancel
            </button>
          </div>
        </ModalShell>
      ) : null}

      {chaseOpen ? (
        <ModalShell
          label={`Chase drafts for PO ${poNumber.trim()}`}
          onCancel={() => setChaseOpen(false)}
        >
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            Chase — PO {poNumber.trim() || "—"}
          </h2>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Copy-only drafts — nothing is sent from this app. Booking
            cut-off: {cutOffDate ? fmtDateDisplay(cutOffDate) : "not set"}.
          </p>
          <h3 className="mt-3 text-base font-bold text-[var(--text)]">
            To factory — confirm booking amendment / corrected file
          </h3>
          <label htmlFor="chase-factory-text" className="sr-only">
            Chase draft to the factory
          </label>
          <textarea
            id="chase-factory-text"
            readOnly
            rows={9}
            value={currentChaseDrafts.factory}
            className="mt-1.5 w-full rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-3.5 py-3 text-base leading-relaxed text-[var(--text)]"
          />
          <button
            type="button"
            onClick={() => void copyText(currentChaseDrafts.factory, "chaseFactory")}
            className="btn-primary mt-2 min-h-[52px] w-full rounded-[10px] px-5 py-3 text-lg font-bold"
          >
            {copied === "chaseFactory" ? "Copied" : "Copy factory chase draft"}
          </button>
          <h3 className="mt-4 text-base font-bold text-[var(--text)]">
            To buyer — confirm approval
          </h3>
          <label htmlFor="chase-buyer-text" className="sr-only">
            Chase draft to the buyer
          </label>
          <textarea
            id="chase-buyer-text"
            readOnly
            rows={9}
            value={currentChaseDrafts.buyer}
            className="mt-1.5 w-full rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-3.5 py-3 text-base leading-relaxed text-[var(--text)]"
          />
          <button
            type="button"
            onClick={() => void copyText(currentChaseDrafts.buyer, "chaseBuyer")}
            className="btn-secondary mt-2 min-h-[52px] w-full rounded-[10px] px-5 py-3 text-lg font-bold"
          >
            {copied === "chaseBuyer" ? "Copied" : "Copy buyer chase draft"}
          </button>
          <button
            type="button"
            onClick={() => setChaseOpen(false)}
            className="btn-secondary mt-2 min-h-[52px] w-full rounded-[10px] px-4 py-3 text-base font-semibold"
          >
            Close
          </button>
        </ModalShell>
      ) : null}

      {toast ? (
        <div
          className="no-print fixed inset-x-0 bottom-24 z-[60] flex justify-center px-4 md:bottom-6"
          role="status"
        >
          <p className="rounded-full bg-[var(--text)] px-4 py-2.5 text-sm font-semibold text-[var(--bg)] shadow-[var(--shadow)]">
            {toast}
          </p>
        </div>
      ) : null}

      {undoState ? (
        <div
          className="no-print fixed inset-x-0 bottom-40 z-[60] flex justify-center px-4 md:bottom-20"
          role="status"
        >
          <div className="flex items-center gap-3 rounded-full bg-[var(--text)] py-1.5 pl-4 pr-1.5 text-[var(--bg)] shadow-[var(--shadow)]">
            <p className="text-sm font-semibold">{undoState.label}</p>
            <button
              type="button"
              onClick={() => {
                const fn = undoState.undo;
                setUndoState(null);
                fn();
              }}
              className="min-h-[44px] rounded-full bg-[var(--bg)] px-4 py-2 text-sm font-bold text-[var(--text)]"
            >
              Undo
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
