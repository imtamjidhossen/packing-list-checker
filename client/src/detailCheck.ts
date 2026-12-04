// Version 3 helpers: the packing-list detail-row checker, the container
// fit check, and the cut-off / working-day date helpers.
//
// The detail checker reads a factory packing-list Excel file (.xls/.xlsx)
// and cross-checks its detail rows: carton/piece sums, carton number
// ranges per colour, size totals, CBM recomputed from carton
// measurements, and a document-error scan (#REF!, blank header fields,
// invoice-sheet mismatch). It never invents a figure: when the layout
// cannot be recognised it reports that plainly and the app falls back
// to manual entry.

// ---------------------------------------------------------------------------
// Small formatting helpers (kept local so this module has no app imports)
// ---------------------------------------------------------------------------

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

function parseCellNum(raw: string): number | null {
  const t = raw.replace(/,/g, "").trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const ERROR_RE = /^#(REF!|VALUE!|DIV\/0!|NAME\?|N\/A|NUM!|GETTING_DATA)/i;

function errorCode(raw: string): string | null {
  const t = raw.trim();
  const m = t.match(ERROR_RE);
  return m ? t.toUpperCase() : null;
}

// ---------------------------------------------------------------------------
// Detail checker types
// ---------------------------------------------------------------------------

export interface DetailLine {
  label: string;
  ok: boolean;
  text: string;
}

export interface FactoryLayout {
  sheetName: string;
  headerRow: number;
  colourCol: number;
  styleCol: number;
  rangeCol: number;
  fromCol: number;
  toCol: number;
  cartonQtyCol: number;
  sizeCols: Record<string, number>;
  totalPcsCol: number;
  pcsPerCartonCol: number;
  dimCol: number;
  lCol: number;
  wCol: number;
  hCol: number;
  cbmCol: number;
}

export interface DetailFigures {
  shipQty: string | null;
  cartons: string | null;
  cbm: string | null;
  netWeight: string | null;
  grossWeight: string | null;
}

export interface DetailResult {
  recognised: boolean;
  lines: DetailLine[];
  docErrors: string[];
  warnings: string[];
  figures: DetailFigures;
  poNumber: string | null;
  orderQty: string | null;
  summaryText: string;
  layout: FactoryLayout | null;
  correctionParagraph: string | null;
}

const SIZE_NAMES = new Set([
  "XXS", "XS", "S", "M", "L", "XL", "XXL", "XXXL", "XXXXL",
  "3XL", "4XL", "5XL", "6XL",
]);

interface DetailRow {
  colour: string;
  style: string;
  from: number | null;
  to: number | null;
  cartons: number | null;
  sizeVals: Record<string, number>;
  totalPcs: number | null;
  pcsPerCarton: number | null;
  dimText: string;
  l: number | null;
  w: number | null;
  h: number | null;
}

function cellAt(row: string[], idx: number): string {
  if (idx < 0) return "";
  return (row[idx] ?? "").trim();
}

function numAt(row: string[], idx: number): number | null {
  if (idx < 0) return null;
  return parseCellNum(row[idx] ?? "");
}

// Find the value belonging to a "Label: value" pair — either after a colon
// inside the same cell, or in the next few cells to the right.
function labelValue(
  aoa: string[][],
  re: RegExp,
): { found: boolean; value: string | null; isError: boolean } {
  for (const row of aoa) {
    for (let c = 0; c < row.length; c++) {
      const cell = (row[c] ?? "").trim();
      if (!re.test(cell)) continue;
      const colon = cell.indexOf(":");
      if (colon >= 0) {
        const after = cell.slice(colon + 1).trim();
        if (after !== "") {
          return { found: true, value: after, isError: errorCode(after) != null };
        }
      }
      for (let k = c + 1; k < Math.min(row.length, c + 5); k++) {
        const v = (row[k] ?? "").trim();
        if (v !== "") {
          return { found: true, value: v, isError: errorCode(v) != null };
        }
      }
      return { found: true, value: null, isError: false };
    }
  }
  return { found: false, value: null, isError: false };
}

function detectLayout(aoa: string[][], sheetName: string): FactoryLayout | null {
  const maxRow = Math.min(aoa.length, 60);
  for (let r = 0; r < maxRow; r++) {
    const row = aoa[r] ?? [];
    let colourCol = -1;
    for (let c = 0; c < row.length; c++) {
      const t = (row[c] ?? "").trim().toLowerCase();
      if (t.includes("colour") || t.includes("color")) {
        colourCol = c;
        break;
      }
    }
    if (colourCol < 0) continue;
    const layout: FactoryLayout = {
      sheetName,
      headerRow: r,
      colourCol,
      styleCol: -1,
      rangeCol: -1,
      fromCol: -1,
      toCol: -1,
      cartonQtyCol: -1,
      sizeCols: {},
      totalPcsCol: -1,
      pcsPerCartonCol: -1,
      dimCol: -1,
      lCol: -1,
      wCol: -1,
      hCol: -1,
      cbmCol: -1,
    };
    let hasCartonCol = false;
    for (let c = 0; c < row.length; c++) {
      const raw = (row[c] ?? "").trim();
      const t = raw.toLowerCase();
      if (c === colourCol) continue;
      // Order matters: "No of Cartons" is a quantity column even though it
      // contains the word "no", so quantity patterns are checked before
      // the carton-number range patterns.
      if (t.includes("style")) {
        if (layout.styleCol < 0) layout.styleCol = c;
      } else if (
        t.includes("no of carton") ||
        t.includes("no. of carton") ||
        t.includes("number of carton") ||
        t.includes("carton qty") ||
        t.includes("ctn qty") ||
        t === "cartons" ||
        t === "ctn" ||
        t === "carton"
      ) {
        if (layout.cartonQtyCol < 0) layout.cartonQtyCol = c;
        hasCartonCol = true;
      } else if (
        (t.includes("carton") || t.includes("ctn")) &&
        (t.includes("no") || t.includes("number") || t.includes("range") || t.includes("sl"))
      ) {
        if (layout.rangeCol < 0) layout.rangeCol = c;
        hasCartonCol = true;
      } else if (t === "from" || t.includes("carton from")) layout.fromCol = c;
      else if (t === "to" || t === "upto" || t === "up to") layout.toCol = c;
      else if (
        t.includes("per carton") &&
        (t.includes("pcs") || t.includes("qty") || t.includes("pieces"))
      ) {
        layout.pcsPerCartonCol = c;
      } else if (
        t.includes("total") &&
        (t.includes("pcs") || t.includes("qty") || t.includes("pieces") || t.includes("quantity"))
      ) {
        layout.totalPcsCol = c;
      } else if (SIZE_NAMES.has(raw.toUpperCase()) || /^\d{2,3}$/.test(raw)) {
        // Size names come before the L/W/H checks: a size column headed
        // "L" is a size, not a length.
        layout.sizeCols[raw.toUpperCase()] = c;
      } else if (
        t.includes("dimension") ||
        t.includes("measurement") ||
        t.includes("carton size") ||
        /l\s*[x×]\s*w/.test(t)
      ) {
        layout.dimCol = c;
      } else if (t === "l" || t === "length") layout.lCol = c;
      else if (t === "w" || t === "width") layout.wCol = c;
      else if (t === "h" || t === "height") layout.hCol = c;
      else if (t.includes("cbm")) layout.cbmCol = c;
    }
    if (hasCartonCol || layout.totalPcsCol >= 0) return layout;
  }
  return null;
}

function parseDetailRows(
  aoa: string[][],
  layout: FactoryLayout,
): { rows: DetailRow[]; totalRow: string[] | null } {
  const rows: DetailRow[] = [];
  let totalRow: string[] | null = null;
  let emptyRun = 0;
  for (let r = layout.headerRow + 1; r < aoa.length; r++) {
    const row = aoa[r] ?? [];
    const joined = row.map((c) => (c ?? "").trim()).filter((c) => c !== "");
    if (joined.length === 0) {
      emptyRun++;
      if (rows.length > 0 && emptyRun >= 3) break;
      continue;
    }
    emptyRun = 0;
    const isTotal = joined.some((c) => /^(grand\s+)?total\b/i.test(c));
    if (isTotal) {
      totalRow = row;
      break;
    }
    const colour = cellAt(row, layout.colourCol);
    let from = numAt(row, layout.fromCol);
    let to = numAt(row, layout.toCol);
    if (layout.rangeCol >= 0) {
      const rangeText = cellAt(row, layout.rangeCol);
      const m = rangeText.match(/(\d+)\s*[-–~]\s*(\d+)/);
      if (m && m[1] && m[2]) {
        from = Number(m[1]);
        to = Number(m[2]);
      } else if (from == null) {
        const single = parseCellNum(rangeText);
        if (single != null) {
          from = single;
          to = single;
        }
      }
    }
    let cartons = numAt(row, layout.cartonQtyCol);
    if (cartons == null && from != null && to != null && to >= from) {
      cartons = to - from + 1;
    }
    const sizeVals: Record<string, number> = {};
    for (const [size, col] of Object.entries(layout.sizeCols)) {
      const v = numAt(row, col);
      if (v != null) sizeVals[size] = v;
    }
    const totalPcs = numAt(row, layout.totalPcsCol);
    const pcsPerCarton = numAt(row, layout.pcsPerCartonCol);
    if (
      colour === "" &&
      from == null &&
      cartons == null &&
      totalPcs == null &&
      Object.keys(sizeVals).length === 0
    ) {
      continue;
    }
    rows.push({
      colour,
      style: cellAt(row, layout.styleCol),
      from,
      to,
      cartons,
      sizeVals,
      totalPcs,
      pcsPerCarton,
      dimText: cellAt(row, layout.dimCol),
      l: numAt(row, layout.lCol),
      w: numAt(row, layout.wCol),
      h: numAt(row, layout.hCol),
    });
  }
  return { rows, totalRow };
}

const HEADER_FIELDS: { key: string; label: string; re: RegExp }[] = [
  { key: "invoiceNo", label: "Invoice No", re: /invoice\s*(no|num|number|#)/i },
  { key: "invoiceDate", label: "Invoice Date", re: /invoice\s*date/i },
  { key: "expNo", label: "EXP No", re: /\bexp\s*(no|num|number|#)/i },
  { key: "expDate", label: "EXP Date", re: /\bexp\s*date/i },
  { key: "lcNo", label: "L/C No", re: /l\s*\/\s*c\s*(no|num|number|#)/i },
  { key: "lcDate", label: "L/C Date", re: /l\s*\/\s*c\s*date/i },
];

export interface DetailCheckInput {
  finalCartons: number | null;
  finalShipQty: number | null;
  finalCbm: number | null;
}

export async function readDetailFile(
  file: File,
  current: DetailCheckInput,
  savedLayout: FactoryLayout | null,
): Promise<DetailResult> {
  const XLSX = (await import("xlsx")) as typeof import("xlsx");
  const wb = XLSX.read(await file.arrayBuffer());
  const sheets = new Map<string, string[][]>();
  for (const name of wb.SheetNames) {
    const sheet = wb.Sheets[name];
    if (!sheet) continue;
    const aoa = XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      raw: false,
      defval: "",
    }) as unknown[][];
    sheets.set(name, aoa.map((r) => r.map((c) => String(c ?? ""))));
  }

  const notRecognised: DetailResult = {
    recognised: false,
    lines: [],
    docErrors: [],
    warnings: [],
    figures: {
      shipQty: null,
      cartons: null,
      cbm: null,
      netWeight: null,
      grossWeight: null,
    },
    poNumber: null,
    orderQty: null,
    summaryText: "",
    layout: null,
    correctionParagraph: null,
  };

  // Pick the packing-list sheet: a saved layout's sheet first, then a sheet
  // whose name mentions packing, then the first sheet where a detail table
  // header can be found.
  let packingName: string | null = null;
  let layout: FactoryLayout | null = null;
  const trySheet = (name: string, forced: FactoryLayout | null): boolean => {
    const aoa = sheets.get(name);
    if (!aoa) return false;
    const lay = forced ?? detectLayout(aoa, name);
    if (!lay) return false;
    const { rows } = parseDetailRows(aoa, lay);
    if (rows.length === 0) return false;
    packingName = name;
    layout = lay;
    return true;
  };
  if (savedLayout && sheets.has(savedLayout.sheetName)) {
    trySheet(savedLayout.sheetName, savedLayout);
  }
  if (!packingName) {
    const named = wb.SheetNames.find((n) => /packing/i.test(n));
    if (named) trySheet(named, null);
  }
  if (!packingName) {
    for (const name of wb.SheetNames) {
      if (trySheet(name, null)) break;
    }
  }
  if (!packingName || !layout) return notRecognised;

  const aoa = sheets.get(packingName) ?? [];
  const { rows, totalRow } = parseDetailRows(aoa, layout);
  if (rows.length === 0) return notRecognised;
  const lay: FactoryLayout = layout;

  const lines: DetailLine[] = [];
  const docErrors: string[] = [];

  // ----- sums ---------------------------------------------------------------
  let detailCartons = 0;
  let cartonsKnown = true;
  for (const r of rows) {
    if (r.cartons == null) cartonsKnown = false;
    else detailCartons += r.cartons;
  }

  // Work out how pieces are counted: a total-pieces column wins; otherwise
  // calibrate the size columns against it, or use pieces-per-carton.
  let sumTotalPcs = 0;
  let allHaveTotal = rows.every((r) => r.totalPcs != null);
  for (const r of rows) sumTotalPcs += r.totalPcs ?? 0;
  let sizeMode: "perCarton" | "rowTotal" | null = null;
  if (allHaveTotal && Object.keys(lay.sizeCols).length > 0) {
    let perCartonSum = 0;
    let rowTotalSum = 0;
    for (const r of rows) {
      const s = Object.values(r.sizeVals).reduce((a, b) => a + b, 0);
      rowTotalSum += s;
      perCartonSum += s * (r.cartons ?? 0);
    }
    if (Math.abs(perCartonSum - sumTotalPcs) <= 0.5) sizeMode = "perCarton";
    else if (Math.abs(rowTotalSum - sumTotalPcs) <= 0.5) sizeMode = "rowTotal";
  }
  let detailPieces: number | null = null;
  if (allHaveTotal) {
    detailPieces = sumTotalPcs;
  } else if (rows.every((r) => r.pcsPerCarton != null && r.cartons != null)) {
    detailPieces = rows.reduce(
      (a, r) => a + (r.pcsPerCarton ?? 0) * (r.cartons ?? 0),
      0,
    );
    sizeMode = "perCarton";
  } else if (sizeMode === "perCarton") {
    detailPieces = rows.reduce(
      (a, r) =>
        a +
        Object.values(r.sizeVals).reduce((x, y) => x + y, 0) * (r.cartons ?? 0),
      0,
    );
  }

  // Stated totals: the file's own total row first, then label pairs.
  let statedCartons = totalRow ? numAt(totalRow, lay.cartonQtyCol) : null;
  let statedPieces = totalRow ? numAt(totalRow, lay.totalPcsCol) : null;
  let statedCbm = totalRow ? numAt(totalRow, lay.cbmCol) : null;
  if (statedCartons == null) {
    const v = labelValue(aoa, /total\s*cartons?/i);
    if (v.value != null) statedCartons = parseCellNum(v.value);
  }
  if (statedPieces == null) {
    const v = labelValue(aoa, /total\s*(pcs|pieces|qty|quantity)/i);
    if (v.value != null) statedPieces = parseCellNum(v.value);
  }
  if (statedCbm == null) {
    const v = labelValue(aoa, /total\s*cbm/i);
    if (v.value != null) statedCbm = parseCellNum(v.value);
  }

  const totalsParts: string[] = [];
  let totalsOk = true;
  if (cartonsKnown) {
    totalsParts.push(`${fmtVal(detailCartons, 0)} cartons`);
    if (statedCartons != null && statedCartons !== detailCartons) {
      totalsOk = false;
      totalsParts.push(
        `the file's stated total is ${fmtVal(statedCartons, 0)} cartons (difference ${fmtDiff(detailCartons - statedCartons, 0)})`,
      );
    }
    if (current.finalCartons != null && current.finalCartons !== detailCartons) {
      totalsOk = false;
      totalsParts.push(
        `the Final figures show ${fmtVal(current.finalCartons, 0)} cartons (difference ${fmtDiff(detailCartons - current.finalCartons, 0)})`,
      );
    }
  }
  if (detailPieces != null) {
    totalsParts.push(`${fmtVal(detailPieces, 0)} pcs`);
    if (statedPieces != null && statedPieces !== detailPieces) {
      totalsOk = false;
      totalsParts.push(
        `the file's stated total is ${fmtVal(statedPieces, 0)} pcs (difference ${fmtDiff(detailPieces - statedPieces, 0)})`,
      );
    }
    if (current.finalShipQty != null && current.finalShipQty !== detailPieces) {
      totalsOk = false;
      totalsParts.push(
        `the Final figures show ${fmtVal(current.finalShipQty, 0)} pcs (difference ${fmtDiff(detailPieces - current.finalShipQty, 0)})`,
      );
    }
  }
  lines.push({
    label: "Detail row totals",
    ok: totalsOk && (cartonsKnown || detailPieces != null),
    text:
      totalsParts.length > 0
        ? `Detail rows add up to ${totalsParts.join("; ")}${totalsOk ? " — all totals match." : "."}`
        : "The detail rows could not be added up — carton counts are missing.",
  });

  // ----- carton ranges --------------------------------------------------------
  // Carton numbers normally run continuously across the whole shipment,
  // each colour taking the next block. If two or more colours each start
  // their own numbering at carton 1, the file numbers per colour instead
  // and each colour is checked on its own.
  interface TaggedRange {
    colour: string;
    from: number;
    to: number;
  }
  const allRanges: TaggedRange[] = [];
  const groups = new Map<string, { colour: string; ranges: TaggedRange[] }>();
  for (const r of rows) {
    if (r.from == null || r.to == null) continue;
    const tagged: TaggedRange = {
      colour: r.colour || "(no colour)",
      from: r.from,
      to: r.to,
    };
    allRanges.push(tagged);
    const key = `${r.colour}|${r.style}`;
    const g = groups.get(key) ?? { colour: tagged.colour, ranges: [] };
    g.ranges.push(tagged);
    groups.set(key, g);
  }
  const startsAtOne = new Set(
    allRanges.filter((r) => r.from === 1).map((r) => r.colour),
  );
  const perColourNumbering = startsAtOne.size > 1;
  const rangeProblems: string[] = [];
  const checkSequence = (seq: TaggedRange[]) => {
    const sorted = [...seq].sort((a, b) => a.from - b.from);
    for (let i = 0; i < sorted.length; i++) {
      const cur = sorted[i];
      if (!cur) continue;
      if (cur.to < cur.from) {
        rangeProblems.push(
          `Colour ${cur.colour}: carton range ${cur.from}–${cur.to} is backwards (ends before it starts).`,
        );
      }
      const next = sorted[i + 1];
      if (!next) continue;
      if (next.from === cur.from && next.to === cur.to) {
        rangeProblems.push(
          `Colour ${next.colour}: carton range ${cur.from}–${cur.to} appears more than once (duplicate).`,
        );
      } else if (next.from <= cur.to) {
        rangeProblems.push(
          `Colour ${next.colour}: carton numbers overlap — range ${next.from}–${next.to} starts before range ${cur.from}–${cur.to} (colour ${cur.colour}) ends.`,
        );
      } else if (next.from > cur.to + 1) {
        const missingFrom = cur.to + 1;
        const missingTo = next.from - 1;
        rangeProblems.push(
          missingFrom === missingTo
            ? `Colour ${next.colour}: carton number ${missingFrom} is missing (gap after carton ${cur.to}, colour ${cur.colour}).`
            : `Colour ${next.colour}: carton numbers ${missingFrom}–${missingTo} are missing (gap after carton ${cur.to}, colour ${cur.colour}).`,
        );
      }
    }
  };
  if (perColourNumbering) {
    for (const g of groups.values()) checkSequence(g.ranges);
  } else {
    checkSequence(allRanges);
  }
  lines.push({
    label: "Carton number ranges",
    ok: rangeProblems.length === 0,
    text:
      rangeProblems.length === 0
        ? `Carton numbers are continuous — no gaps, overlaps or duplicates (${groups.size} colour/style group${groups.size === 1 ? "" : "s"} checked).`
        : rangeProblems.slice(0, 8).join(" ") +
          (rangeProblems.length > 8
            ? ` …and ${rangeProblems.length - 8} more range problem(s).`
            : ""),
  });

  // ----- size totals ----------------------------------------------------------
  const sizeNames = Object.keys(lay.sizeCols);
  if (sizeNames.length > 0 && sizeMode != null) {
    const detailSizes: Record<string, number> = {};
    for (const r of rows) {
      for (const [size, v] of Object.entries(r.sizeVals)) {
        detailSizes[size] =
          (detailSizes[size] ?? 0) + (sizeMode === "perCarton" ? v * (r.cartons ?? 0) : v);
      }
    }
    const statedSizes: Record<string, number> = {};
    if (totalRow) {
      for (const size of sizeNames) {
        const col = lay.sizeCols[size];
        const v = col != null ? numAt(totalRow, col) : null;
        if (v != null) statedSizes[size] = v;
      }
    }
    if (Object.keys(statedSizes).length > 0) {
      const diffs: string[] = [];
      for (const size of sizeNames) {
        const d = detailSizes[size];
        const s = statedSizes[size];
        if (d != null && s != null && d !== s) {
          diffs.push(
            `size ${size}: detail rows add up to ${fmtVal(d, 0)} pcs but the file's size summary says ${fmtVal(s, 0)} pcs (difference ${fmtDiff(d - s, 0)})`,
          );
        }
      }
      lines.push({
        label: "Size totals",
        ok: diffs.length === 0,
        text:
          diffs.length === 0
            ? "Every size total from the detail rows matches the file's size summary."
            : `Size totals differ — ${diffs.join("; ")}.`,
      });
    } else {
      lines.push({
        label: "Size totals",
        ok: false,
        text: "No size summary totals were found in the file — size totals could not be checked.",
      });
    }
  } else if (sizeNames.length > 0) {
    lines.push({
      label: "Size totals",
      ok: false,
      text: "The size columns could not be matched to the row totals — size totals could not be checked.",
    });
  }

  // ----- CBM recompute ---------------------------------------------------------
  let cbmCalc = 0;
  let cbmRows = 0;
  for (const r of rows) {
    let l = r.l;
    let w = r.w;
    let h = r.h;
    if (l == null || w == null || h == null) {
      const m = r.dimText.match(
        /(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/i,
      );
      if (m && m[1] && m[2] && m[3]) {
        l = Number(m[1]);
        w = Number(m[2]);
        h = Number(m[3]);
      }
    }
    if (l != null && w != null && h != null && r.cartons != null) {
      cbmCalc += ((l * w * h) / 1_000_000) * r.cartons;
      cbmRows++;
    }
  }
  const cbmReference = statedCbm ?? current.finalCbm;
  if (cbmRows > 0 && cbmReference != null) {
    const diff = Math.round((cbmCalc - cbmReference) * 100) / 100;
    const tol = Math.max(0.05, Math.abs(cbmReference) * 0.005);
    lines.push({
      label: "CBM from carton measurements",
      ok: Math.abs(diff) <= tol,
      text:
        Math.abs(diff) <= tol
          ? `CBM worked out from carton measurements (L×W×H × cartons) is ${fmtVal(Math.round(cbmCalc * 100) / 100, 2)} m³ — the file states ${fmtVal(cbmReference, 2)} m³, so they match within rounding.`
          : `CBM worked out from carton measurements (L×W×H × cartons) is ${fmtVal(Math.round(cbmCalc * 100) / 100, 2)} m³ but the file states ${fmtVal(cbmReference, 2)} m³ (difference ${fmtDiff(diff, 2)} m³).`,
    });
  } else if (cbmRows > 0) {
    lines.push({
      label: "CBM from carton measurements",
      ok: true,
      text: `CBM worked out from carton measurements (L×W×H × cartons) is ${fmtVal(Math.round(cbmCalc * 100) / 100, 2)} m³ — the file does not state a CBM to compare it with.`,
    });
  } else {
    lines.push({
      label: "CBM from carton measurements",
      ok: false,
      text: "No carton measurements (L×W×H) were found in the detail rows — CBM could not be recomputed.",
    });
  }

  // ----- document-error scan ---------------------------------------------------
  const headerValues: Record<string, string | null> = {};
  for (const f of HEADER_FIELDS) {
    const v = labelValue(aoa, f.re);
    if (!v.found) continue;
    if (v.isError && v.value != null) {
      docErrors.push(`${f.label} shows ${v.value.toUpperCase()} in the file header.`);
      headerValues[f.key] = null;
    } else if (v.value == null || v.value.trim() === "") {
      docErrors.push(`${f.label} is blank in the file header.`);
      headerValues[f.key] = null;
    } else {
      headerValues[f.key] = v.value.trim();
    }
  }
  // Error cells in the header area that no labelled field explains.
  let headerErrorSeen = false;
  for (let r = 0; r < Math.min(aoa.length, lay.headerRow); r++) {
    for (const cell of aoa[r] ?? []) {
      const code = errorCode(cell ?? "");
      if (code) headerErrorSeen = true;
    }
  }
  if (headerErrorSeen && !docErrors.some((e) => e.includes("header"))) {
    docErrors.push("The file header shows an error value (#REF!).");
  }
  // SUMMARY / total error cells.
  for (const [name, sAoa] of sheets) {
    const isSummarySheet = /summary/i.test(name);
    let summaryErr: string | null = null;
    let totalErr: string | null = null;
    for (const row of sAoa) {
      const rowText = row.join(" ").toLowerCase();
      for (const cell of row) {
        const code = errorCode(cell ?? "");
        if (!code) continue;
        if (isSummarySheet) summaryErr = code;
        else if (name === packingName && rowText.includes("total")) totalErr = code;
      }
    }
    if (summaryErr) {
      docErrors.push(`The SUMMARY sheet shows ${summaryErr} in a total cell.`);
    }
    if (totalErr) {
      docErrors.push(`A total cell in the packing list shows ${totalErr}.`);
    }
  }
  // Invoice sheet number vs packing-list invoice number.
  const packingInvoice = headerValues["invoiceNo"] ?? null;
  for (const [name, sAoa] of sheets) {
    if (name === packingName || !/invoice/i.test(name)) continue;
    const v = labelValue(sAoa, /invoice\s*(no|num|number|#)/i);
    if (v.found && v.value != null && !v.isError && packingInvoice) {
      const inv = v.value.trim();
      if (inv !== packingInvoice) {
        docErrors.push(
          `Invoice sheet number is ${inv} instead of ${packingInvoice} (the packing list invoice) — they do not match.`,
        );
      }
    }
  }

  // ----- figures to offer -------------------------------------------------------
  const netScan = labelValue(aoa, /net\s*weight/i);
  const grossScan = labelValue(aoa, /gross\s*weight/i);
  const figures: DetailFigures = {
    shipQty:
      statedPieces != null
        ? String(statedPieces)
        : detailPieces != null
          ? String(detailPieces)
          : null,
    cartons:
      statedCartons != null
        ? String(statedCartons)
        : cartonsKnown
          ? String(detailCartons)
          : null,
    cbm: statedCbm != null ? String(statedCbm) : null,
    netWeight:
      netScan.value != null && !netScan.isError
        ? netScan.value.replace(/,/g, "")
        : null,
    grossWeight:
      grossScan.value != null && !grossScan.isError
        ? grossScan.value.replace(/,/g, "")
        : null,
  };
  const poScan = labelValue(aoa, /\bpo\s*(no|num|number|#)/i);
  const orderScan = labelValue(aoa, /order\s*(qty|quantity)/i);

  const warnings: string[] = [];
  for (const e of docErrors) {
    warnings.push(`Packing list file needs correction: ${e}`);
  }
  for (const l of lines) {
    if (!l.ok) warnings.push(`Detail check: ${l.text}`);
  }

  const summaryText = [
    ...lines.map((l) => `${l.ok ? "PASS" : "PROBLEM"}: ${l.text}`),
    ...docErrors.map((e) => `Document error: ${e}`),
  ].join("\n");

  const correctionParagraph =
    docErrors.length > 0
      ? [
          "Also, please correct the following in the packing list file and resend it:",
          ...docErrors.map((e) => `- ${e}`),
        ].join("\n")
      : null;

  return {
    recognised: true,
    lines,
    docErrors,
    warnings,
    figures,
    poNumber:
      poScan.found && poScan.value != null && !poScan.isError
        ? poScan.value.trim()
        : null,
    orderQty:
      orderScan.value != null && !orderScan.isError
        ? orderScan.value.replace(/,/g, "")
        : null,
    summaryText,
    layout: lay,
    correctionParagraph,
  };
}

// ---------------------------------------------------------------------------
// Container fit check
// ---------------------------------------------------------------------------

export const CONTAINER_TYPES = ["20ft", "40ft", "40HQ"] as const;
export type ContainerTypeKey = (typeof CONTAINER_TYPES)[number];

export interface ContainerCapacity {
  cbm: number;
  grossKg: number;
}

export const DEFAULT_CAPACITIES: Record<ContainerTypeKey, ContainerCapacity> = {
  "20ft": { cbm: 28, grossKg: 28000 },
  "40ft": { cbm: 58, grossKg: 28000 },
  "40HQ": { cbm: 68, grossKg: 28000 },
};

export function parseCapacities(
  json: string,
): Record<ContainerTypeKey, ContainerCapacity> {
  const out: Record<ContainerTypeKey, ContainerCapacity> = {
    "20ft": { ...DEFAULT_CAPACITIES["20ft"] },
    "40ft": { ...DEFAULT_CAPACITIES["40ft"] },
    "40HQ": { ...DEFAULT_CAPACITIES["40HQ"] },
  };
  if (!json) return out;
  try {
    const parsed: unknown = JSON.parse(json);
    if (!parsed || typeof parsed !== "object") return out;
    const rec = parsed as Record<string, unknown>;
    for (const t of CONTAINER_TYPES) {
      const v = rec[t];
      if (v && typeof v === "object") {
        const cap = v as Record<string, unknown>;
        const cbm = typeof cap.cbm === "number" ? cap.cbm : NaN;
        const grossKg = typeof cap.grossKg === "number" ? cap.grossKg : NaN;
        if (Number.isFinite(cbm) && cbm > 0) out[t].cbm = cbm;
        if (Number.isFinite(grossKg) && grossKg > 0) out[t].grossKg = grossKg;
      }
    }
  } catch {
    return out;
  }
  return out;
}

export interface FitResult {
  status: "fits" | "over" | "unknown";
  lines: string[];
}

export function containerFit(
  type: string,
  count: number | null,
  finalCbm: number | null,
  finalGross: number | null,
  dummyCbm: number | null,
  capacities: Record<ContainerTypeKey, ContainerCapacity>,
): FitResult {
  const cap = (capacities as Record<string, ContainerCapacity>)[type];
  if (!cap || count == null || count <= 0 || finalCbm == null) {
    return { status: "unknown", lines: [] };
  }
  const capCbm = cap.cbm * count;
  const capGross = cap.grossKg * count;
  const lines: string[] = [];
  let over = false;
  if (finalCbm > capCbm) {
    over = true;
    lines.push(
      `Over capacity: final CBM ${fmtVal(finalCbm, 2)} m³ is more than the typical capacity of ${count} × ${type} (≈${fmtVal(capCbm, 2)} m³) — over by ${fmtVal(finalCbm - capCbm, 2)} m³.`,
    );
  }
  if (finalGross != null && finalGross > capGross) {
    over = true;
    lines.push(
      `Over capacity: final gross weight ${fmtVal(finalGross, 2)} kg is more than the typical capacity of ${count} × ${type} (≈${fmtVal(capGross, 0)} kg) — over by ${fmtVal(finalGross - capGross, 2)} kg.`,
    );
  }
  if (!over) {
    lines.push(
      `Fits: final CBM ${fmtVal(finalCbm, 2)} m³${finalGross != null ? ` and gross weight ${fmtVal(finalGross, 2)} kg` : ""} fit in ${count} × ${type} (typical capacity ≈${fmtVal(capCbm, 2)} m³ / ≈${fmtVal(capGross, 0)} kg).`,
    );
  }
  if (dummyCbm != null && dummyCbm !== finalCbm) {
    const dummyFits = dummyCbm <= capCbm;
    const finalFits = finalCbm <= capCbm;
    lines.push(
      dummyFits !== finalFits
        ? `Container plan warning: CBM changed from ${fmtVal(dummyCbm, 2)} m³ (dummy) to ${fmtVal(finalCbm, 2)} m³ (final) — this changes whether the shipment fits in ${count} × ${type}. Please re-check the container plan.`
        : `CBM changed from ${fmtVal(dummyCbm, 2)} m³ (dummy) to ${fmtVal(finalCbm, 2)} m³ (final) — the container plan (${count} × ${type}) still ${finalFits ? "fits" : "does not fit"}, but please confirm the plan with the forwarder.`,
    );
  }
  return { status: over ? "over" : "fits", lines };
}

// ---------------------------------------------------------------------------
// Cut-off countdown and working days (Bangladesh weekend: Friday + Saturday)
// ---------------------------------------------------------------------------

export interface CutOffInfo {
  days: number | null;
  state: "none" | "future" | "soon" | "today" | "passed";
  text: string;
}

function parseDateOnly(s: string): Date | null {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m || !m[1] || !m[2] || !m[3]) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function cutOffInfo(dateStr: string, now: Date = new Date()): CutOffInfo {
  if (!dateStr) return { days: null, state: "none", text: "" };
  const target = parseDateOnly(dateStr);
  if (!target) return { days: null, state: "none", text: "" };
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((target.getTime() - today.getTime()) / 86_400_000);
  if (days < 0) {
    const ago = Math.abs(days);
    return {
      days,
      state: "passed",
      text: `Cut-off passed (${ago} day${ago === 1 ? "" : "s"} ago)`,
    };
  }
  if (days === 0) return { days, state: "today", text: "Cut-off is today" };
  if (days <= 2) {
    return {
      days,
      state: "soon",
      text: `Cut-off in ${days} day${days === 1 ? "" : "s"}`,
    };
  }
  return { days, state: "future", text: `Cut-off in ${days} days` };
}

export function workingDaysBetween(fromIso: string, now: Date = new Date()): number {
  const from = new Date(fromIso);
  if (Number.isNaN(from.getTime())) return 0;
  const cursor = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  let count = 0;
  while (cursor < today) {
    cursor.setDate(cursor.getDate() + 1);
    const day = cursor.getDay();
    if (day !== 5 && day !== 6) count++;
  }
  return count;
}
