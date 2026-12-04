import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import {
  CONTAINER_TYPES,
  containerFit,
  cutOffInfo,
  parseCapacities,
  readDetailFile,
  workingDaysBetween,
  type ContainerCapacity,
  type ContainerTypeKey,
  type DetailResult,
  type FactoryLayout,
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
type CheckStatus =
  | "checked"
  | "sent_factory"
  | "buyer_approved"
  | "booking_amended"
  | "handed_over";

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
  { value: "handed_over", label: "Handed over" },
];

const VERDICT_LABELS: Record<Verdict, string> = {
  ok: "OK to proceed",
  tolerance: "Within tolerance – confirm buyer approval",
  amend: "Amend booking before handover",
  hold: "Hold – excess over order",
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

  // ----- excess over order --------------------------------------------------
  let excessPcs: number | null = null;
  let excessPct: number | null = null;
  if (fShip != null && orderQtyNum != null && orderQtyNum > 0) {
    excessPcs = fShip - orderQtyNum;
    excessPct = Math.round((excessPcs / orderQtyNum) * 10000) / 100;
  }
  const overOrder = excessPcs != null && excessPcs > 0;
  const withinTolerance =
    overOrder && excessPct != null && excessPct <= tolerancePct;

  if (overOrder && excessPcs != null && excessPct != null) {
    issues.push({
      text: `Final ship qty ${fmtVal(fShip, 0)} pcs is more than order qty ${fmtVal(orderQtyNum, 0)} pcs: excess +${fmtVal(excessPcs, 0)} pcs (${fmtPct(excessPct)}).`,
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
                className={`num mt-1.5 min-h-[46px] w-full rounded-[10px] border-[1.5px] bg-[var(--input-bg)] px-3.5 py-2.5 text-base font-semibold text-[var(--text)] ${
                  value.trim() === ""
                    ? "border-[var(--danger)]"
                    : "border-[var(--input-border)]"
                }`}
              />
              {value.trim() === "" ? (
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
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Confirm figures read from file"
    >
      <div className="max-h-[85vh] w-full max-w-md overflow-y-auto rounded-[var(--radius)] bg-[var(--surface)] p-5">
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

function DetailConfirmDialog({
  result,
  source,
  onConfirm,
  onCancel,
}: {
  result: DetailResult;
  source: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 p-4 sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-label="Detail check results"
    >
      <div className="max-h-[88vh] w-full max-w-lg overflow-y-auto rounded-[var(--radius)] bg-[var(--surface)] p-5 shadow-[var(--shadow)]">
        <h2 className="font-display text-lg font-bold text-[var(--text)]">
          Detail check — {source}
        </h2>
        {!result.recognised ? (
          <>
            <p className="mt-2 text-base text-[var(--text)]">
              This file layout was not recognised — no figures were guessed.
            </p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Please type the final figures by hand, or use a file with a
              colour / carton-number detail table.
            </p>
            <button
              type="button"
              onClick={onCancel}
              className="btn-primary mt-4 min-h-[52px] w-full rounded-[10px] px-5 py-3 text-lg font-bold"
            >
              OK — keep my typed figures
            </button>
          </>
        ) : (
          <>
            <p className="mt-1 text-sm text-[var(--dim)]">
              The detail rows inside the file were checked before anything is
              used. Please read each line, then choose.
            </p>
            <ul className="mt-3 space-y-2">
              {result.lines.map((l) => (
                <li
                  key={l.label}
                  className="rounded-xl border px-3 py-2"
                  style={{
                    borderColor: l.ok ? "var(--ok-border)" : "var(--warn-border)",
                    backgroundColor: l.ok ? "var(--ok-bg)" : "var(--warn-bg)",
                  }}
                >
                  <span className="text-base font-bold text-[var(--text)]">
                    {l.ok ? "✓ Pass" : "⚠ Problem"} — {l.label}
                  </span>
                  <span className="block text-sm text-[var(--text)]">{l.text}</span>
                </li>
              ))}
            </ul>
            {result.docErrors.length > 0 ? (
              <div
                className="mt-3 rounded-xl border px-3 py-2"
                style={{
                  borderColor: "var(--danger-border)",
                  backgroundColor: "var(--danger-bg)",
                }}
              >
                <p className="text-base font-bold text-[var(--text)]">
                  ✗ Document errors in the file
                </p>
                <ul className="mt-1 list-disc space-y-1 pl-5 text-sm text-[var(--text)]">
                  {result.docErrors.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {result.docCheckNote ? (
              <p
                className="mt-3 rounded-xl border px-3 py-2 text-base font-semibold text-[var(--text)]"
                style={{
                  borderColor: "var(--warn-border)",
                  backgroundColor: "var(--warn-bg)",
                }}
              >
                ⚠ Document check incomplete: {result.docCheckNote} The file
                was not confirmed clean.
              </p>
            ) : null}
            {result.docErrors.length === 0 && !result.docCheckNote ? (
              <p className="mt-3 text-base font-semibold" style={{ color: "var(--ok)" }}>
                ✓ No document errors found (no #REF!, no blank header fields,
                invoice numbers match).
              </p>
            ) : null}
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
          </>
        )}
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
  const [invoiceNo, setInvoiceNo] = useState(draft?.invoiceNo ?? "");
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
  const [view, setView] = useState<"check" | "history">("check");
  const [wizardStep, setWizardStep] = useState(1);
  const [maxStep, setMaxStep] = useState(1);
  const [pendingDetail, setPendingDetail] = useState<{
    result: DetailResult;
    source: string;
  } | null>(null);
  const [pendingLayout, setPendingLayout] = useState<FactoryLayout | null>(null);
  const [detailResult, setDetailResult] = useState<DetailResult | null>(null);
  const [savedDetailSummary, setSavedDetailSummary] = useState("");
  const [chaseItem, setChaseItem] = useState<HistoryItem | null>(null);
  const [capacityDraft, setCapacityDraft] = useState<
    Record<ContainerTypeKey, ContainerCapacity> | null
  >(null);
  const [settingsMsg, setSettingsMsg] = useState<string | null>(null);

  const resultsRef = useRef<HTMLDivElement>(null);

  const toleranceNum = useMemo(() => {
    const n = parseNum(tolerancePct);
    return n != null && n >= 0 ? n : 0;
  }, [tolerancePct]);

  const analysis = useMemo(
    () => analyze(poNumber, factory, orderQty, toleranceNum, dummy, fin),
    [poNumber, factory, orderQty, toleranceNum, dummy, fin],
  );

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
      };
      window.localStorage.setItem(DRAFT_KEY, JSON.stringify(state));
    } catch {
      // Storage full or blocked — the check still works without autosave.
    }
  }, [
    poNumber, factory, buyer, style, invoiceNo, container, containerType,
    containerCount, shipmentMode, cutOffDate, orderQty, tolerancePct, dummy,
    fin,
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
    verdict: analysis.verdict,
    reasons:
      analysis.verdict === "ok"
        ? [
            "All figures match the dummy / booking figures.",
            "Final ship qty is not more than the order qty.",
          ]
        : analysis.reasons,
    detailSummary: detailResult?.summaryText ?? savedDetailSummary,
    containerType,
    containerCount: parseNum(containerCount),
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

  const saving =
    findMutation.isPending || saveMutation.isPending || updateMutation.isPending;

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
        shipQty: numToStr(c.dummyShipQty),
        cartons: numToStr(c.dummyCartons),
        cbm: numToStr(c.dummyCbm),
        netWeight: numToStr(c.dummyNetWeight),
        grossWeight: numToStr(c.dummyGrossWeight),
      });
      setFin({
        shipQty: numToStr(c.finalShipQty),
        cartons: numToStr(c.finalCartons),
        cbm: numToStr(c.finalCbm),
        netWeight: numToStr(c.finalNetWeight),
        grossWeight: numToStr(c.finalGrossWeight),
      });
      setLoadedId(c.id);
      setDetailResult(null);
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

  // Save a pending factory layout as soon as a factory name is present.
  useEffect(() => {
    if (!pendingLayout) return;
    const f = factory.trim();
    if (f === "") return;
    layoutMutation.mutate({
      factory: f,
      layoutJson: JSON.stringify(pendingLayout),
    });
    setPendingLayout(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingLayout, factory]);

  // ----- shared text blocks ---------------------------------------------------
  const excessLine = useMemo(() => {
    if (analysis.excessPcs == null || analysis.excessPct == null) {
      return "Excess over order: — (order qty or final ship qty missing)";
    }
    if (analysis.excessPcs > 0) {
      return `Excess over order: +${fmtVal(analysis.excessPcs, 0)} pcs (${fmtPct(analysis.excessPct)})`;
    }
    if (analysis.excessPcs < 0) {
      return `Under order by ${fmtVal(Math.abs(analysis.excessPcs), 0)} pcs (${fmtPct(analysis.excessPct)})`;
    }
    return "Ship qty is exactly the order qty (no excess)";
  }, [analysis]);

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
    lines.push(`Order qty: ${fmtVal(analysis.orderQtyNum, 0)} pcs`);
    lines.push(excessLine);
    return lines;
  }, [poNumber, factory, buyer, style, invoiceNo, container, containerType, containerCount, shipmentMode, cutOffDate, analysis, excessLine]);

  const signOff = useMemo(() => {
    const name = signatureName(signature);
    return name ? `\nBest regards\n${name}` : "\nBest regards";
  }, [signature]);

  // ----- email drafts -----------------------------------------------------------
  const draftA = useMemo(() => {
    const po = poNumber.trim() || "—";
    const fac = factory.trim() || "—";
    if (analysis.verdict === "ok") {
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
        "",
        "Thank you.",
        "",
        "Handover will proceed after buyer approval of the final figures.",
        ...(detailResult?.correctionParagraph
          ? ["", detailResult.correctionParagraph]
          : []),
        signOff,
      ].join("\n");
    }
    return [
      `Subject: Booking amendment request – PO ${po} – ${fac}`,
      "",
      "Dear Merchandiser,",
      "",
      `Please amend the sea-shipment booking for PO ${po} (${fac}, buyer ${buyer.trim() || "Payperwear"}). The booking was made with the dummy packing list figures, but the final packing list figures are different.`,
      "",
      ...headerLines,
      "",
      "Difference table (final vs booking):",
      diffTableText,
      "",
      `Verdict: ${VERDICT_LABELS[analysis.verdict]}`,
      "",
      "Please amend the booking to the final figures and confirm the amended booking before handover. Thank you.",
      "",
      "Handover will proceed after buyer approval of the final figures.",
      ...(detailResult?.correctionParagraph
        ? ["", detailResult.correctionParagraph]
        : []),
      signOff,
    ].join("\n");
  }, [analysis, poNumber, factory, buyer, headerLines, diffTableText, signOff, detailResult]);

  const draftB = useMemo(() => {
    const po = poNumber.trim() || "—";
    const fac = factory.trim() || "—";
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
      "",
      `Verdict: ${VERDICT_LABELS[analysis.verdict]}`,
      analysis.verdict === "hold"
        ? "The final ship qty is over the order qty. Please confirm your approval covers the final figures, including the excess, before handover."
        : analysis.verdict === "tolerance"
          ? "The excess over order is within our tolerance. Please confirm approval so the shipment can proceed."
          : "Please confirm approval of these final figures. Thank you.",
      signOff,
    ].join("\n");
  }, [analysis, poNumber, factory, headerLines, diffTableText, signOff]);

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
      `Verdict: ${VERDICT_LABELS[analysis.verdict]}`,
      diffs ? `Changes: ${diffs}` : "Changes: none – all figures match",
      excessLine,
    ].join("\n");
  }, [analysis, poNumber, factory, excessLine]);

  const reportText = useMemo(() => {
    const lines: string[] = [
      "PACKING LIST CHECK REPORT",
      `Date: ${new Date().toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}`,
      ...headerLines,
      "",
      diffTableText,
      "",
      `VERDICT: ${VERDICT_LABELS[analysis.verdict].toUpperCase()}`,
    ];
    if (analysis.verdict === "ok") {
      lines.push("- All figures match the dummy / booking figures.");
      lines.push("- Final ship qty is not more than the order qty.");
    } else {
      for (const r of analysis.reasons) lines.push(`- ${r}`);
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
    const detailText = detailResult?.summaryText ?? savedDetailSummary;
    if (detailText) {
      lines.push("", "DETAIL CHECK (packing list file):");
      for (const l of detailText.split("\n")) lines.push(`- ${l}`);
    }
    return lines.join("\n");
  }, [analysis, headerLines, diffTableText, fit, detailResult, savedDetailSummary]);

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
      const detailText = detailResult?.summaryText ?? savedDetailSummary;
      if (detailText) {
        y += 2;
        line("Detail check (packing list file)", 12, true, 1);
        for (const l of detailText.split("\n")) line(`- ${l}`, 10.5, false, 0.5);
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
    // A factory packing-list Excel file uploaded as the Final figures gets
    // the full detail-row check in addition to the summary figures.
    if (target === "final" && (lower.endsWith(".xls") || lower.endsWith(".xlsx"))) {
      try {
        const result = await readDetailFile(
          file,
          {
            finalCartons: parseNum(fin.cartons),
            finalShipQty: parseNum(fin.shipQty),
            finalCbm: parseNum(fin.cbm),
            invoiceNo: invoiceNo || null,
          },
          savedLayoutForFactory,
        );
        setPendingDetail({ result, source: `file "${file.name}"` });
      } catch {
        setUploadMsgs((m) => ({
          ...m,
          final: "Could not read this file. Please try a .csv, .xlsx or .xls file.",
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

  const confirmDetail = () => {
    if (!pendingDetail) return;
    const { result } = pendingDetail;
    if (result.recognised) {
      setFin((prev) => ({
        shipQty: result.figures.shipQty ?? prev.shipQty,
        cartons: result.figures.cartons ?? prev.cartons,
        cbm: result.figures.cbm ?? prev.cbm,
        netWeight: result.figures.netWeight ?? prev.netWeight,
        grossWeight: result.figures.grossWeight ?? prev.grossWeight,
      }));
      if (result.orderQty) setOrderQty(result.orderQty);
      if (result.poNumber) setPoNumber(result.poNumber);
      setDetailResult(result);
      setSavedDetailSummary("");
      // Remember this factory's layout for next time (the confirm screen
      // is still shown on every upload). The layout stays pending until a
      // factory name is present — the effect below saves it then — and the
      // message tells the user that, so nothing is silently skipped.
      let layoutNote = "";
      if (result.layout) {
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
    if (target === "dummy") {
      setDummy((prev) => ({ ...prev, ...parsed.figures }));
    } else {
      setFin((prev) => ({ ...prev, ...parsed.figures }));
    }
    if (parsed.orderQty) setOrderQty(parsed.orderQty);
    if (parsed.poNumber) setPoNumber(parsed.poNumber);
    if (parsed.factory) setFactory(parsed.factory);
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
    setDetailResult(null);
    setSavedDetailSummary("");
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
    setOrderQty(SAMPLE.orderQty);
    setDummy(SAMPLE.dummy);
    setFin(SAMPLE.final);
    setLoadedId(null);
    setEmailAEdited(false);
    setEmailBEdited(false);
    setSaveMsg(null);
    setSaveError(null);
  };

  const filteredHistory = useMemo(() => {
    const all = history.data?.checks ?? [];
    const q = historySearch.trim().toLowerCase();
    return all.filter((c) => {
      if (historyVerdict !== "all" && c.verdict !== historyVerdict) return false;
      if (q && !c.poNumber.toLowerCase().includes(q) && !c.factory.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [history.data, historySearch, historyVerdict]);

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
  const vs = verdictStyle(analysis.verdict);
  const factoryIsListed = FACTORIES.includes(factory);

  const baseReasons =
    analysis.verdict === "ok"
      ? [
          "All figures match the dummy / booking figures.",
          "Final ship qty is not more than the order qty.",
        ]
      : analysis.reasons.length > 0
        ? analysis.reasons
        : analysis.issues.map((i) => i.text);
  // A Hold card always says why it is on hold. When the packing-list
  // detail check has not been run yet, that is stated on the card itself;
  // the detail check never feeds the verdict, so skipping it can never
  // make the verdict less strict — running it can only fill figures,
  // which are then judged by the same rules.
  const displayReasons =
    analysis.verdict === "hold" &&
    detailResult == null &&
    savedDetailSummary === ""
      ? [...baseReasons, "Hold — detail check not run yet."]
      : baseReasons;

  const verdictHeading =
    analysis.verdict === "hold"
      ? "Hold – excess over order, buyer approval must cover final figures"
      : VERDICT_LABELS[analysis.verdict];

  const inputCls =
    "num mt-1.5 min-h-[46px] w-full rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-3.5 py-3 text-base font-semibold text-[var(--text)]";
  const textInputCls =
    "mt-1.5 min-h-[46px] w-full rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-3.5 py-3 text-base font-semibold text-[var(--text)]";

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
  return (
    <div className="min-h-screen bg-[var(--bg)]">
      <SafeAreaTopScrim backgroundColor="var(--surface)" />
      <header
        className="no-print sticky top-0 z-40 border-b border-[var(--border)] backdrop-blur-md"
        style={{ backgroundColor: "var(--header-bg)" }}
      >
        <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 md:max-w-6xl">
          <div className="order-1 flex min-w-0 items-center gap-3">
            <span
              aria-hidden="true"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[12px] text-[20px] font-extrabold text-white shadow-[var(--shadow-primary)]"
              style={{ backgroundImage: "var(--primary-gradient)" }}
            >
              ✓
            </span>
            <div className="min-w-0">
              <h1
                className="font-display truncate text-[19px] font-extrabold leading-tight sm:text-[22px]"
                style={{ color: "var(--header-text)" }}
              >
                Packing List Checker
              </h1>
              <p
                className="truncate text-[13px] font-medium"
                style={{ color: "var(--header-dim)" }}
              >
                PO {poNumber.trim() || "—"} • {factory.trim() || "No factory"}
              </p>
            </div>
          </div>
          <div className="order-3 flex w-full flex-wrap items-center justify-between gap-2.5 sm:order-2 sm:w-auto sm:justify-start">
            <span
              className="inline-flex min-h-9 items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[13px] font-semibold text-[var(--text)]"
              aria-label={`Buyer: ${buyer.trim() || "Payperwear"}`}
            >
              <span
                aria-hidden="true"
                className="h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: "#12b76a" }}
              />
              {buyer.trim() || "Payperwear"}
            </span>
            <span
              className="text-[13px] font-semibold"
              style={{ color: "var(--header-dim)" }}
            >
              থিম / Theme
            </span>
            <div
              role="radiogroup"
              aria-label="Theme"
              className="inline-flex overflow-hidden rounded-full border border-[var(--border)] bg-[var(--surface-alt)] p-1"
            >
              {(
                [
                  { v: "light", label: "Light" },
                  { v: "dark", label: "Dark" },
                  { v: "system", label: "System" },
                ] as { v: ThemeChoice; label: string }[]
              ).map((o) => (
                <button
                  key={o.v}
                  type="button"
                  role="radio"
                  aria-checked={theme === o.v}
                  onClick={() => setTheme(o.v)}
                  className="min-h-9 rounded-full px-3 py-1.5 text-[13px] font-semibold"
                  style={{
                    backgroundColor:
                      theme === o.v ? "var(--accent)" : "transparent",
                    color: theme === o.v ? "var(--accent-ink)" : "var(--dim)",
                  }}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
          <span
            aria-hidden="true"
            className="order-2 flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold text-[var(--accent)] sm:order-3"
            style={{ backgroundColor: "var(--accent-tint)" }}
          >
            {avatarInitial}
          </span>
          <div className="no-print order-4 flex w-full flex-wrap items-center gap-2">
            {view === "history" ? (
              <button
                type="button"
                onClick={() => setView("check")}
                className="btn-secondary min-h-10 rounded-[10px] px-3 py-2 text-sm font-semibold"
              >
                ← Back to check
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setView("history")}
                className="btn-secondary min-h-10 rounded-[10px] px-3 py-2 text-sm font-semibold"
              >
                History · ইতিহাস
              </button>
            )}
            <button
              type="button"
              onClick={handleNew}
              className="btn-secondary min-h-10 rounded-[10px] px-3 py-2 text-sm font-semibold"
            >
              New check
            </button>
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="btn-primary min-h-10 rounded-[10px] px-3 py-2 text-sm font-bold disabled:opacity-60"
            >
              {saving ? "Saving…" : "Save check"}
            </button>
            <button
              type="button"
              onClick={() => void downloadPdf()}
              className="btn-secondary min-h-10 rounded-[10px] px-3 py-2 text-sm font-semibold"
            >
              Download report (PDF)
            </button>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-3xl px-4 pb-28 md:max-w-6xl md:pb-10">
        {view === "check" ? (
        <>
        <p className="no-print mt-5 hidden max-w-2xl text-[15px] text-[var(--dim)] md:block">
          Type the dummy (booking) figures and the final packing list figures.
          The check runs as you type — no button to press. Your typing is
          autosaved on this device.
        </p>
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
          <ol className="mt-3 flex flex-wrap gap-1.5" aria-label="Steps">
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
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold disabled:opacity-50"
                    style={{
                      backgroundColor: done
                        ? "var(--ok-bg)"
                        : current
                          ? "var(--accent-tint)"
                          : "var(--surface)",
                      borderColor: done
                        ? "var(--ok-border)"
                        : current
                          ? "var(--accent)"
                          : "var(--border)",
                      color: done
                        ? "var(--ok)"
                        : current
                          ? "var(--accent)"
                          : "var(--dim)",
                    }}
                  >
                    <span aria-hidden="true">{done ? "✓" : n}</span>
                    {s.en}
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
                onChange={(e) => setOrderQty(e.target.value)}
                placeholder="—"
                className={`${inputCls} ${
                  orderQty.trim() === "" ? "border-[var(--danger)]" : ""
                }`}
              />
              {orderQty.trim() === "" ? (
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
            onChange={(key, value) =>
              setDummy((prev) => ({ ...prev, [key]: value }))
            }
            onUpload={handleUpload}
            uploadMsg={uploadMsgs.dummy}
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
            onChange={(key, value) =>
              setFin((prev) => ({ ...prev, [key]: value }))
            }
            onUpload={handleUpload}
            uploadMsg={uploadMsgs.final}
          />
        </div>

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
            className={`rounded-[var(--radius)] border p-5 shadow-[var(--shadow)] ${stepCls(5)} md:z-10 md:order-1 md:sticky md:top-24`}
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
                {analysis.verdict === "ok"
                  ? "✓"
                  : analysis.verdict === "incomplete"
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
                  {analysis.verdict === "ok"
                    ? "All clear"
                    : analysis.verdict === "amend" || analysis.verdict === "hold"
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
              {detailResult ? (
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
                        {detailResult.docCheckNote}
                      </span>
                    </li>
                  ) : null}
                </ul>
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

          {/* Comparison table */}
          <section className={`overflow-hidden rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow)] ${stepCls(5)} md:order-2`}>
            <h2 className="font-display px-4 pt-4 text-lg font-bold text-[var(--text)]">
              Comparison
            </h2>
            <div className="overflow-x-auto">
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
            <div className="overflow-x-auto">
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
          <div className="no-print mt-3 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="btn-primary min-h-[52px] flex-1 rounded-[10px] px-5 py-3 text-lg font-bold disabled:opacity-60"
            >
              {saving ? "Saving…" : "Save this check"}
              <span className="block text-xs font-semibold">এই চেকটি সেভ করুন</span>
            </button>
            <button
              type="button"
              onClick={() => void downloadPdf()}
              className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
            >
              Download PDF report
            </button>
            <button
              type="button"
              onClick={downloadReport}
              className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
            >
              Download report (.txt)
            </button>
            <button
              type="button"
              onClick={() => void copyText(reportText, "report")}
              className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
            >
              {copied === "report" ? "Copied" : "Copy report"}
            </button>
            <button
              type="button"
              onClick={() => void copyText(whatsappText, "whatsapp")}
              className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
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
            Draft A — to factory merchandiser (amend booking)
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

          <h3 className="mt-5 text-base font-bold text-[var(--text)]">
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

        {/* Settings (Version 3) */}
        <section className={`no-print mt-6 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-5 shadow-[var(--shadow)] ${stepCls(6)}`}>
          <h2 className="font-display text-lg font-bold text-[var(--text)]">
            Settings
          </h2>
          <p className="text-sm text-[var(--dim)]">সেটিংস</p>

          <h3 className="mt-4 text-base font-bold text-[var(--text)]">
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
            History
          </h2>
          <p className="text-sm text-[var(--dim)]">পূর্বের চেকসমূহ</p>
          <p className="mt-0.5 text-sm text-[var(--dim)]">
            Past checks stay here after refresh. Tap one to open it again, and
            set its status as the shipment moves.
          </p>
          <div className="mt-3 flex flex-wrap gap-3">
            <div className="min-w-40 flex-1">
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
            <div>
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
            <button
              type="button"
              onClick={() => void exportHistoryExcel()}
              className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
            >
              Export to Excel
            </button>
            <button
              type="button"
              onClick={() => void exportWeeklySummary()}
              className="btn-secondary min-h-[52px] rounded-[10px] px-4 py-3 text-base font-semibold"
            >
              Weekly summary (Excel)
            </button>
          </div>
          {exportMsg ? (
            <p className="mt-2 text-sm text-[var(--dim)]">{exportMsg}</p>
          ) : null}
          {history.isPending ? (
            <p className="mt-3 text-base text-[var(--dim)]">Loading history…</p>
          ) : history.error ? (
            <p className="mt-3 text-base" style={{ color: "var(--danger)" }}>
              Could not load history. Please reload the page.
            </p>
          ) : (history.data?.checks.length ?? 0) === 0 ? (
            <p className="mt-3 text-base text-[var(--dim)]">
              Saved checks will appear here. Finish a check above and tap
              “Save this check”.
            </p>
          ) : filteredHistory.length === 0 ? (
            <p className="mt-3 text-base text-[var(--dim)]">
              No saved checks match your search or filter.
            </p>
          ) : (
            <ul className="mt-3 divide-y divide-[var(--hairline)]">
              {filteredHistory.map((item: HistoryItem) => (
                <li key={item.id} className="py-2">
                  <div className="flex items-center gap-2">
                    <span
                      aria-hidden="true"
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[10px] text-[var(--accent)]"
                      style={{ backgroundColor: "var(--accent-tint)" }}
                    >
                      <svg
                        width="18"
                        height="18"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <path d="M14 2v6h6" />
                        <path d="M9 13h6" />
                        <path d="M9 17h6" />
                      </svg>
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
                      </span>
                    </button>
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
                  <div className="mt-1 flex items-center gap-2 px-2">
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
                      className="min-h-11 flex-1 rounded-[10px] border-[1.5px] border-[var(--input-border)] bg-[var(--input-bg)] px-2 py-1 text-sm font-semibold text-[var(--text)]"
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
      </main>

      {/* Sticky phone wizard bar */}
      <div className="no-print fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border)] bg-[var(--surface)] px-3 pb-[env(safe-area-inset-bottom)] pt-2 shadow-[var(--shadow)] md:hidden">
        <div className="mx-auto flex max-w-3xl gap-2">
          {view === "history" ? (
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
          onConfirm={confirmDetail}
          onCancel={() => setPendingDetail(null)}
        />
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
