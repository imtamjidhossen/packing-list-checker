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
//
// Ahsan-style layout notes (the common factory format):
// - The packing-list sheet is the one titled "FINAL PACKING LIST" with a
//   header row COLOUR / CTN NO (from) / CTN NO (to) / CTN QTY / sizes /
//   TOTAL / TTL N WT / TTL G WT. Bill-of-lading, certificate-of-origin,
//   bill-of-entry, invoice and summary sheets are never used for detail
//   rows.
// - The colour name is printed only on the first row of each colour
//   block; blank colour cells below it belong to the same colour until
//   the block's SUB.TOTAL row. The colour is carried down, so a block is
//   never reported as "(no colour)".
// - Carton ranges are built ONLY from the file's stated CTN NO
//   from/to values per colour (numbering restarts at 1 for each
//   colour): a range end is never derived as from+qty−1, and a span
//   that disagrees with CTN QTY is flagged as a range/qty mismatch
//   with the file's own numbers.
// - Each detail row is one size line: the size columns hold
//   pieces-per-carton and the row's pieces are pieces-per-carton ×
//   CTN QTY. The TOTAL column is a formula, so pieces are computed from
//   the base values and checked against SUB.TOTAL / G.TOTAL.
// - Carton measurements live in their own block below the totals
//   ("58 x 39 x 33 cm" text, cartons per size, CBM per size); CBM is
//   recomputed from those dimensions.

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

// Dimension text accepts X, x, × or * as the separator ("57 X 37 X 32").
const DIM_RE =
  /(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/i;

// ---------------------------------------------------------------------------
// Detail checker types
// ---------------------------------------------------------------------------

export interface DetailLine {
  label: string;
  ok: boolean;
  text: string;
}

// Saved factory layouts carry a version. Layouts saved before the
// current version are re-detected from the uploaded file once
// (including the C/E range columns) and re-saved — a stale layout
// never supplies the range columns for a new upload.
export const LAYOUT_VERSION = 2;

export interface FactoryLayout {
  version: number;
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
  netTotalCol: number;
  grossTotalCol: number;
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
  // The packing-list sheet that was actually read, every style sheet
  // detected in the file, and the style sheets that were NOT checked
  // (only the first/packing sheet's rows are checked). A file with
  // several style sheets is never silently treated as fully checked.
  sheetName: string;
  styleSheets: string[];
  uncheckedSheets: string[];
  multiSheetNote: string | null;
  docErrors: string[];
  // Set when part of the document scan could not be performed (a header
  // field not found, an invoice number with nothing to compare against).
  // "No document errors found" is only reported when this is null and
  // docErrors is empty — the scan never defaults to clean.
  docCheckNote: string | null;
  warnings: string[];
  figures: DetailFigures;
  poNumber: string | null;
  orderQty: string | null;
  summaryText: string;
  layout: FactoryLayout | null;
  correctionParagraph: string | null;
  // Parser diagnostics for the confirm dialog: which header row and
  // columns the parser used, how many detail rows it read, and how
  // many of them carry numeric CTN NO from/to values. Present on every
  // recognised result so a wrong parse can be diagnosed from the
  // dialog alone.
  debug: ParserDebug | null;
}

export interface ParserDebug {
  headerRow: number; // 1-based, as printed in the file
  fromCol: string; // column letter, "—" when not found
  toCol: string;
  qtyCol: string;
  detailRows: number;
  numericRangeRows: number;
  text: string;
}

function colLetter(idx: number): string {
  if (idx < 0) return "—";
  let s = "";
  let n = idx + 1;
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// Size labels are read as-is (XS–5XL, XXS–5XL, kids sizes such as
// "XXXS(0/1)" or "XXL(13/14)"); "2XL" is normalised to "XXL" for
// display only. Returns the display name, or null when the cell is
// not a size label.
function sizeDisplayName(raw: string): string | null {
  const t = raw.trim().toUpperCase().replace(/\s+/g, "");
  const m = t.match(
    /^(XXXS|XXS|XS|S|M|L|XL|XXL|XXXL|XXXXL|2XL|3XL|4XL|5XL|6XL)(\(.*\))?$/,
  );
  if (!m || !m[1]) return null;
  const base = m[1] === "2XL" ? "XXL" : m[1];
  return m[2] ? `${base}${m[2]}` : base;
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
        if (v !== "" && !/^[:\-–—\s]+$/.test(v)) {
          return { found: true, value: v, isError: errorCode(v) != null };
        }
      }
      return { found: true, value: null, isError: false };
    }
  }
  return { found: false, value: null, isError: false };
}

// Scan for a labelled header field in the rows above the detail header:
// the label sits in one cell and its value in a cell to the right (often
// two columns over, with a ":" cell between). Returns the value, the
// spreadsheet error code when the value cell shows one (#REF! etc.), or
// found=false when the label itself is absent.
interface HeaderFieldResult {
  value: string | null;
  problem: string | null;
  found: boolean;
}

function scanHeaderField(
  aoa: string[][],
  re: RegExp,
  maxRow: number,
): HeaderFieldResult {
  for (let r = 0; r < Math.min(aoa.length, maxRow); r++) {
    const row = aoa[r] ?? [];
    for (let c = 0; c < row.length; c++) {
      const cell = (row[c] ?? "").trim();
      if (cell.length > 42 || !re.test(cell)) continue;
      const colon = cell.indexOf(":");
      if (colon >= 0) {
        const after = cell.slice(colon + 1).trim();
        if (after !== "") {
          const code = errorCode(after);
          return { value: code ? null : after, problem: code, found: true };
        }
      }
      for (let k = c + 1; k < Math.min(row.length, c + 7); k++) {
        const v = (row[k] ?? "").trim();
        if (v === "" || /^[:\-–—\s]+$/.test(v)) continue;
        const code = errorCode(v);
        return { value: code ? null : v, problem: code, found: true };
      }
      return { value: null, problem: null, found: true };
    }
  }
  return { value: null, problem: null, found: false };
}

function detectLayout(aoa: string[][], sheetName: string): FactoryLayout | null {
  const maxRow = Math.min(aoa.length, 80);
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
      version: LAYOUT_VERSION,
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
      netTotalCol: -1,
      grossTotalCol: -1,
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
        /(ctn|carton)\s*(no|number)/.test(t) ||
        t.includes("carton range") ||
        t.includes("ctn range")
      ) {
        // CTN NO appears twice in the Ahsan header: from, then to.
        if (layout.fromCol < 0) layout.fromCol = c;
        else if (layout.toCol < 0) layout.toCol = c;
        hasCartonCol = true;
      } else if (t === "from" || t.includes("carton from")) layout.fromCol = c;
      else if (t === "to" || t === "upto" || t === "up to") layout.toCol = c;
      else if (
        t.includes("per carton") &&
        (t.includes("pcs") || t.includes("qty") || t.includes("pieces"))
      ) {
        layout.pcsPerCartonCol = c;
      } else if (
        (t.includes("ttl") || t.includes("total")) &&
        (t.includes("net") || /\bn\s*wt/.test(t) || t.includes("n.wt"))
      ) {
        if (layout.netTotalCol < 0) layout.netTotalCol = c;
      } else if (
        (t.includes("ttl") || t.includes("total")) &&
        (t.includes("gross") || /\bg\s*wt/.test(t) || t.includes("g.wt"))
      ) {
        if (layout.grossTotalCol < 0) layout.grossTotalCol = c;
      } else if (
        t === "total" ||
        (t.includes("total") &&
          (t.includes("pcs") || t.includes("qty") || t.includes("pieces") || t.includes("quantity")))
      ) {
        if (layout.totalPcsCol < 0) layout.totalPcsCol = c;
      } else if (sizeDisplayName(raw) != null || /^\d{2,3}$/.test(raw)) {
        // Size names come before the L/W/H checks: a size column headed
        // "L" is a size, not a length.
        layout.sizeCols[sizeDisplayName(raw) ?? raw.toUpperCase()] = c;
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
    // Some factories leave the CTN QTY header cell blank (the CTN NO
    // header is merged across the from/to columns). The carton quantity
    // column is then the unlabelled column between the CTN NO columns
    // and the first size column — infer it so the rows can still be
    // summed instead of misread.
    if (layout.cartonQtyCol < 0 && layout.fromCol >= 0) {
      const sizeIdx = Object.values(layout.sizeCols);
      if (sizeIdx.length > 0) {
        const firstSize = Math.min(...sizeIdx);
        if (firstSize - 1 > layout.fromCol) {
          layout.cartonQtyCol = firstSize - 1;
          hasCartonCol = true;
          if (layout.toCol < 0 && layout.cartonQtyCol - 1 > layout.fromCol) {
            layout.toCol = layout.cartonQtyCol - 1;
          }
        }
      }
    }
    // The CTN NO "to" column is likewise unlabelled in these layouts
    // (the CTN NO header spans the from/to columns): it is the column
    // immediately before CTN QTY.
    if (
      layout.toCol < 0 &&
      layout.fromCol >= 0 &&
      layout.cartonQtyCol > layout.fromCol + 1
    ) {
      layout.toCol = layout.cartonQtyCol - 1;
    }
    if (hasCartonCol || layout.totalPcsCol >= 0) return layout;
  }
  return null;
}

// Layouts saved by earlier builds may lack the newest fields; fill any
// missing column index with -1 so nothing reads an undefined column.
// The range columns are also repaired with the same inferences
// detectLayout makes (CTN QTY is the unlabelled column before the
// first size column; CTN NO "to" is the column just before CTN QTY),
// so a layout saved before those inferences existed still yields its
// C/E columns instead of silently losing every carton range.
function normalizeLayout(lay: FactoryLayout): FactoryLayout {
  const num = (v: unknown): number =>
    typeof v === "number" && Number.isFinite(v) ? v : -1;
  const out: FactoryLayout = {
    version:
      typeof lay.version === "number" && Number.isFinite(lay.version)
        ? lay.version
        : 0,
    sheetName: typeof lay.sheetName === "string" ? lay.sheetName : "",
    headerRow:
      typeof lay.headerRow === "number" && Number.isFinite(lay.headerRow)
        ? lay.headerRow
        : 0,
    colourCol: num(lay.colourCol),
    styleCol: num(lay.styleCol),
    rangeCol: num(lay.rangeCol),
    fromCol: num(lay.fromCol),
    toCol: num(lay.toCol),
    cartonQtyCol: num(lay.cartonQtyCol),
    sizeCols:
      lay.sizeCols && typeof lay.sizeCols === "object" ? lay.sizeCols : {},
    totalPcsCol: num(lay.totalPcsCol),
    pcsPerCartonCol: num(lay.pcsPerCartonCol),
    dimCol: num(lay.dimCol),
    lCol: num(lay.lCol),
    wCol: num(lay.wCol),
    hCol: num(lay.hCol),
    cbmCol: num(lay.cbmCol),
    netTotalCol: num(lay.netTotalCol),
    grossTotalCol: num(lay.grossTotalCol),
  };
  if (out.cartonQtyCol < 0 && out.fromCol >= 0) {
    const sizeIdx = Object.values(out.sizeCols);
    if (sizeIdx.length > 0) {
      const firstSize = Math.min(...sizeIdx);
      if (firstSize - 1 > out.fromCol) {
        out.cartonQtyCol = firstSize - 1;
        if (out.toCol < 0 && out.cartonQtyCol - 1 > out.fromCol) {
          out.toCol = out.cartonQtyCol - 1;
        }
      }
    }
  }
  if (
    out.toCol < 0 &&
    out.fromCol >= 0 &&
    out.cartonQtyCol > out.fromCol + 1
  ) {
    out.toCol = out.cartonQtyCol - 1;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Detail rows: colour blocks with SUB.TOTAL / G.TOTAL rows
// ---------------------------------------------------------------------------

interface BlockRow {
  cartons: number | null;
  sizeVals: Record<string, number>;
  totalPcs: number | null;
  pcsPerCarton: number | null;
  fileFrom: number | null;
  fileTo: number | null;
}

interface TotalsData {
  cartons: number | null;
  sizeVals: Record<string, number>;
  totalPcs: number | null;
  net: number | null;
  gross: number | null;
}

interface ColourBlock {
  colour: string;
  rows: BlockRow[];
  subtotal: TotalsData | null;
  // The block's own G.TOTAL row, when the sheet prints one. A sheet can
  // hold several colour blocks, each with its own SUB.TOTAL / G.TOTAL —
  // the sheet total is the sum over ALL blocks, never the first block's
  // G.TOTAL alone.
  total: TotalsData | null;
}

interface ParsedDetail {
  blocks: ColourBlock[];
  // A sheet-level G.TOTAL row (printed once, after the last colour
  // block's SUB.TOTAL, holding the whole sheet's totals) — distinct
  // from a block's own G.TOTAL, which repeats its block's SUB.TOTAL.
  grandRow: TotalsData | null;
  rowCount: number;
}

const SUBTOTAL_RE = /sub\.?\s*-?\s*total/i;
const GRAND_RE = /grand\s*total|g\.?\s*total/i;

function totalsFromRow(row: string[], lay: FactoryLayout): TotalsData {
  const sizeVals: Record<string, number> = {};
  for (const [size, col] of Object.entries(lay.sizeCols)) {
    const v = numAt(row, col);
    if (v != null) sizeVals[size] = v;
  }
  return {
    cartons: numAt(row, lay.cartonQtyCol),
    sizeVals,
    totalPcs: numAt(row, lay.totalPcsCol),
    net: numAt(row, lay.netTotalCol),
    gross: numAt(row, lay.grossTotalCol),
  };
}

// A repeated detail header row (some factories re-print the
// COLOUR / CTN NO / CTN QTY / size header above every colour block —
// RKG prints one above every block, and the first block's header has
// no "CTN QTY" label at all). Recognised by the size labels sitting in
// the size columns together with a COLOUR, CTN NO, CTN QTY or TOTAL
// label — never by position. A SUB.TOTAL / G.TOTAL row is never a
// header, even when it re-prints the header labels in its other cells.
function isHeaderRow(row: string[], lay: FactoryLayout): boolean {
  const colourRaw = cellAt(row, lay.colourCol);
  if (SUBTOTAL_RE.test(colourRaw) || GRAND_RE.test(colourRaw)) return false;
  let sizeLabels = 0;
  for (const [size, col] of Object.entries(lay.sizeCols)) {
    if (sizeDisplayName(row[col] ?? "") === size) sizeLabels++;
  }
  if (sizeLabels < 2) return false;
  const colourCell = colourRaw.toLowerCase();
  const qtyCell = cellAt(row, lay.cartonQtyCol).toLowerCase();
  const fromCell = cellAt(row, lay.fromCol).toLowerCase();
  const totalCell = cellAt(row, lay.totalPcsCol).toLowerCase();
  return (
    colourCell.includes("colour") ||
    colourCell.includes("color") ||
    qtyCell.includes("qty") ||
    fromCell.includes("ctn no") ||
    fromCell.includes("carton no") ||
    totalCell === "total"
  );
}

function parseDetailRows(aoa: string[][], lay: FactoryLayout): ParsedDetail {
  const blocks: ColourBlock[] = [];
  let current: ColourBlock | null = null;
  let currentColour = "";
  let grandRow: TotalsData | null = null;
  let rowCount = 0;

  // The detail section ends where the carton-measurement block or the
  // per-colour SHIPMENT QTY summary begins — both sit below every
  // detail block. Find that boundary first, so repeated header rows
  // are only looked for inside the detail section itself.
  const isEndMarker = (cells: string[]): boolean =>
    cells.some(
      (c) =>
        /shipment\s*qty/i.test(c) ||
        /carton\s*meas/i.test(c) ||
        /mesurnment/i.test(c) ||
        /^in\s*total/i.test(c),
    );
  let detailEnd = aoa.length;
  for (let r = lay.headerRow + 1; r < aoa.length; r++) {
    const cells = (aoa[r] ?? []).map((c) => (c ?? "").trim());
    if (cells.every((c) => c === "")) continue;
    if (isEndMarker(cells)) {
      detailEnd = r;
      break;
    }
  }
  // Every repeated header row inside the detail section (RKG re-prints
  // the header above every colour block). Precomputed so a G.TOTAL row
  // can tell whether more colour blocks follow below it.
  const headerRows = new Set<number>();
  for (let r = lay.headerRow + 1; r < detailEnd; r++) {
    if (isHeaderRow(aoa[r] ?? [], lay)) headerRows.add(r);
  }
  const laterHeader = (r: number): boolean => {
    for (const h of headerRows) if (h > r) return true;
    return false;
  };

  for (let r = lay.headerRow + 1; r < detailEnd; r++) {
    const row = aoa[r] ?? [];
    const cells = row.map((c) => (c ?? "").trim());
    // Blank rows are skipped; they never stop the scan.
    if (cells.every((c) => c === "")) continue;
    // Measurement-block rows carry dimension text; they are not
    // detail rows.
    if (cells.some((c) => DIM_RE.test(c))) continue;
    // A SUB.TOTAL row closes the open colour block with its totals.
    if (cells.some((c) => SUBTOTAL_RE.test(c))) {
      if (current) {
        current.subtotal = totalsFromRow(row, lay);
        current = null;
        currentColour = "";
      }
      continue;
    }
    // A G.TOTAL row closes the open colour block, or repeats the last
    // block's SUB.TOTAL when that block was already closed, or is the
    // sheet-level G.TOTAL. It NEVER ends the scan while more header
    // rows follow below it — the sheet total is summed over ALL blocks.
    if (cells.some((c) => GRAND_RE.test(c))) {
      const t = totalsFromRow(row, lay);
      if (current) {
        current.total = t;
        current = null;
        currentColour = "";
        continue;
      }
      const last = blocks[blocks.length - 1];
      let matchesLast = false;
      if (last && last.total == null) {
        if (last.subtotal) {
          matchesLast =
            (t.cartons != null || t.totalPcs != null) &&
            t.cartons === last.subtotal.cartons &&
            t.totalPcs === last.subtotal.totalPcs;
        } else if (last.rows.length > 0) {
          const lc = last.rows.reduce((a, r2) => a + (r2.cartons ?? 0), 0);
          const lp = last.rows.reduce((a, r2) => a + (r2.totalPcs ?? 0), 0);
          matchesLast =
            (t.cartons != null || t.totalPcs != null) &&
            (t.cartons == null || t.cartons === lc) &&
            (t.totalPcs == null || t.totalPcs === lp);
        }
      }
      if (matchesLast && last) {
        last.total = t;
        continue;
      }
      // An empty block's G.TOTAL (0 cartons / 0 pcs) carries nothing.
      const allZero =
        (t.cartons == null || t.cartons === 0) &&
        (t.totalPcs == null || t.totalPcs === 0);
      if (allZero) continue;
      // The sheet-level G.TOTAL: the detail rows end here unless more
      // colour blocks follow below it.
      grandRow = t;
      if (!laterHeader(r)) break;
      continue;
    }
    // A re-printed header row starts the next colour block; it is not
    // a detail row and must not become a colour name. An unmatched
    // G.TOTAL above it belonged to a block, not to the whole sheet.
    if (headerRows.has(r)) {
      current = null;
      currentColour = "";
      grandRow = null;
      continue;
    }
    // Colour carry-down: the name is printed on the first row of a
    // block only (sometimes on its own row just above the detail
    // rows); blank cells below it belong to the same colour.
    const colourCell = cellAt(row, lay.colourCol);
    if (colourCell !== "") currentColour = colourCell;
    const sizeVals: Record<string, number> = {};
    for (const [size, col] of Object.entries(lay.sizeCols)) {
      const v = numAt(row, col);
      if (v != null) sizeVals[size] = v;
    }
    let fileFrom = numAt(row, lay.fromCol);
    let fileTo = numAt(row, lay.toCol);
    if (lay.rangeCol >= 0) {
      const rangeText = cellAt(row, lay.rangeCol);
      const m = rangeText.match(/(\d+)\s*[-–~]\s*(\d+)/);
      if (m && m[1] && m[2]) {
        fileFrom = Number(m[1]);
        fileTo = Number(m[2]);
      } else if (fileFrom == null) {
        const single = parseCellNum(rangeText);
        if (single != null) {
          fileFrom = single;
          fileTo = single;
        }
      }
    }
    const cartons = numAt(row, lay.cartonQtyCol);
    const totalPcs = numAt(row, lay.totalPcsCol);
    // An unlabelled block-totals row: several size totals, no carton
    // range, the size cells add up to the row's TOTAL, and its carton
    // count equals the current block's detail-row sum. It closes the
    // block instead of being read as a detail row.
    if (
      current &&
      cartons != null &&
      totalPcs != null &&
      fileFrom == null &&
      fileTo == null
    ) {
      const sizeSum = Object.values(sizeVals).reduce((a, b) => a + b, 0);
      const nonZeroSizes = Object.values(sizeVals).filter((v) => v > 0).length;
      const blockCartons = current.rows.reduce(
        (a, r2) => a + (r2.cartons ?? 0),
        0,
      );
      if (
        nonZeroSizes >= 2 &&
        Math.abs(sizeSum - totalPcs) <= 0.5 &&
        blockCartons === cartons
      ) {
        current.subtotal = totalsFromRow(row, lay);
        current = null;
        currentColour = "";
        continue;
      }
    }
    // Zero rows — carton qty blank or 0 (block-start rows, template
    // size rows) — are skipped in every sum and range. They never
    // stop the scan and never fail the totals.
    if (cartons == null || cartons <= 0) continue;
    if (!current) {
      current = { colour: currentColour, rows: [], subtotal: null, total: null };
      blocks.push(current);
    }
    if (current.colour === "" && currentColour !== "") {
      current.colour = currentColour;
    }
    current.rows.push({
      cartons,
      sizeVals,
      totalPcs,
      pcsPerCarton: numAt(row, lay.pcsPerCartonCol),
      fileFrom,
      fileTo,
    });
    rowCount++;
  }
  // Drop template blocks (no active rows and zero totals): they are
  // unused factory templates, not colours in this shipment.
  const kept = blocks.filter((b) => {
    const hasActive = b.rows.some((r) => r.cartons != null && r.cartons > 0);
    const t = b.total ?? b.subtotal;
    const hasTotals =
      t != null && ((t.cartons ?? 0) > 0 || (t.totalPcs ?? 0) > 0);
    return hasActive || hasTotals;
  });
  return { blocks: kept, grandRow, rowCount };
}

// ---------------------------------------------------------------------------
// Sheet summary: the totals the sheet itself prints below the blocks
// (measurement-block "TOTAL =" cartons, TOTAL NET / GROSS WEIGHT labels,
// and the per-colour SHIPMENT QTY summary's "IN TOTAL" row). These are
// the sheet's own stated totals; block sums are the cross-check.
// ---------------------------------------------------------------------------

function scanSheetSummary(
  aoa: string[][],
  lay: FactoryLayout,
): TotalsData | null {
  const out: TotalsData = {
    cartons: null,
    sizeVals: {},
    totalPcs: null,
    net: null,
    gross: null,
  };
  let found = false;
  for (const row of aoa) {
    if (!row.some((c) => /^in\s*total/i.test((c ?? "").trim()))) continue;
    const t = totalsFromRow(row, lay);
    if (t.totalPcs != null) {
      out.totalPcs = t.totalPcs;
      found = true;
    }
    if (Object.keys(t.sizeVals).length > 0) {
      out.sizeVals = t.sizeVals;
      found = true;
    }
    break;
  }
  for (const row of aoa) {
    if (!row.some((c) => /^total\s*=$/i.test((c ?? "").trim()))) continue;
    const v = numAt(row, lay.cartonQtyCol);
    if (v != null) {
      out.cartons = v;
      found = true;
    }
    break;
  }
  const net = labelValue(aoa, /total\s*net\s*weight/i);
  if (net.value != null && !net.isError) {
    const v = parseCellNum(net.value);
    if (v != null) {
      out.net = v;
      found = true;
    }
  }
  const gross = labelValue(aoa, /total\s*gross\s*weight/i);
  if (gross.value != null && !gross.isError) {
    const v = parseCellNum(gross.value);
    if (v != null) {
      out.gross = v;
      found = true;
    }
  }
  return found ? out : null;
}

// ---------------------------------------------------------------------------
// Measurement block: dimension text rows below the totals
// ---------------------------------------------------------------------------

interface MeasurementScan {
  rowCount: number;
  calc: number;
  statedTotal: number | null;
}

function scanMeasurements(aoa: string[][], lay: FactoryLayout): MeasurementScan {
  // The recompute is scoped STRICTLY to this sheet's own measurement
  // block (v5.1): the block starts at its header row — the row that
  // mentions the measurements ("CARTON MEAS :", "CTN MESURNMENT") and
  // names the block's CTN and CBM columns — and ends at the block's own
  // "TOTAL =" row. Dimension rows anywhere else in the sheet never
  // enter the sum, and the stated total is read from the block's TOTAL
  // row at the block's own CBM column. (The earlier whole-sheet scan
  // could pick up rows outside the block and read the total from a
  // guessed column, which produced wrong per-style CBM values on
  // multi-style files.) Sheets without a measurement header keep the
  // legacy whole-sheet scan below as a fallback.
  let blockHeader = -1;
  let blockCtnCol = -1;
  let blockCbmCol = -1;
  for (let r = lay.headerRow + 1; r < aoa.length; r++) {
    const cells = (aoa[r] ?? []).map((c) => (c ?? "").trim());
    if (!cells.some((c) => /meas/i.test(c))) continue;
    blockHeader = r;
    for (let c = 0; c < cells.length; c++) {
      const t = cells[c] ?? "";
      if (blockCbmCol < 0 && /^cbm\b/i.test(t)) blockCbmCol = c;
      if (blockCtnCol < 0 && /^ctn(\s*qty)?$/i.test(t)) blockCtnCol = c;
    }
    break;
  }

  const dimOf = (
    row: string[],
  ): { l: number; w: number; h: number; col: number; cm: boolean } | null => {
    for (let c = 0; c < row.length; c++) {
      const t = (row[c] ?? "").trim();
      const m = t.match(DIM_RE);
      if (m && m[1] && m[2] && m[3]) {
        const vals: [number, number, number] = [
          Number(m[1]),
          Number(m[2]),
          Number(m[3]),
        ];
        return {
          l: vals[0],
          w: vals[1],
          h: vals[2],
          col: c,
          cm: /cm/i.test(t) || vals.some((v) => v > 5),
        };
      }
    }
    return null;
  };
  const cartonsOf = (
    row: string[],
    dimCol: number,
    preferredCol: number,
  ): { cartons: number; col: number } | null => {
    const at = numAt(row, preferredCol);
    if (at != null) return { cartons: at, col: preferredCol };
    for (let c = dimCol + 1; c < row.length; c++) {
      const v = numAt(row, c);
      if (v != null) return { cartons: v, col: c };
    }
    return null;
  };

  if (blockHeader >= 0) {
    let rowCount = 0;
    let calc = 0;
    let cbmColGuess = blockCbmCol;
    let statedTotal: number | null = null;
    for (let r = blockHeader + 1; r < aoa.length; r++) {
      const row = aoa[r] ?? [];
      const cells = row.map((c) => (c ?? "").trim());
      const isTotalRow =
        cells.some((c) => /^total\s*=?$/i.test(c)) &&
        !cells.some((c) => DIM_RE.test(c));
      if (isTotalRow) {
        // The block's own TOTAL row: read the stated CBM at the
        // block's CBM column (falling back to the guessed per-size CBM
        // column, then the layout's CBM column).
        if (blockCbmCol >= 0) statedTotal = numAt(row, blockCbmCol);
        if (statedTotal == null && cbmColGuess >= 0) {
          statedTotal = numAt(row, cbmColGuess);
        }
        if (statedTotal == null && lay.cbmCol >= 0) {
          statedTotal = numAt(row, lay.cbmCol);
        }
        break;
      }
      const dim = dimOf(row);
      if (!dim) continue;
      const found = cartonsOf(
        row,
        dim.col,
        blockCtnCol >= 0 ? blockCtnCol : lay.cartonQtyCol,
      );
      if (!found || found.cartons <= 0) continue;
      // The CBM-per-size column, when the header did not name one, is
      // the next numeric cell after the cartons cell.
      if (blockCbmCol < 0) {
        for (let c = found.col + 1; c < row.length; c++) {
          if (numAt(row, c) != null) {
            cbmColGuess = c;
            break;
          }
        }
      }
      const f = dim.cm ? 0.01 : 1;
      calc += dim.l * f * (dim.w * f) * (dim.h * f) * found.cartons;
      rowCount++;
    }
    return { rowCount, calc, statedTotal };
  }

  // Fallback (no measurement header row in this sheet): the legacy
  // whole-sheet scan — every dimension row below the detail header,
  // stated total from the first "total" row after the first
  // measurement row.
  let rowCount = 0;
  let calc = 0;
  let cbmColGuess = -1;
  let firstRow = -1;
  for (let r = lay.headerRow + 1; r < aoa.length; r++) {
    const row = aoa[r] ?? [];
    const dim = dimOf(row);
    if (!dim) continue;
    const found = cartonsOf(row, dim.col, lay.cartonQtyCol);
    if (!found || found.cartons <= 0) continue;
    if (firstRow < 0) firstRow = r;
    for (let c = found.col + 1; c < row.length; c++) {
      if (numAt(row, c) != null) {
        cbmColGuess = c;
        break;
      }
    }
    const f = dim.cm ? 0.01 : 1;
    calc += dim.l * f * (dim.w * f) * (dim.h * f) * found.cartons;
    rowCount++;
  }
  let statedTotal: number | null = null;
  if (firstRow >= 0) {
    for (let r = firstRow + 1; r < aoa.length; r++) {
      const row = aoa[r] ?? [];
      const cells = row.map((c) => (c ?? "").trim());
      if (!cells.some((c) => /total/i.test(c))) continue;
      if (cells.some((c) => DIM_RE.test(c))) continue;
      if (cbmColGuess >= 0) statedTotal = numAt(row, cbmColGuess);
      if (statedTotal == null && lay.cbmCol >= 0) {
        statedTotal = numAt(row, lay.cbmCol);
      }
      if (statedTotal != null) break;
    }
  }
  return { rowCount, calc, statedTotal };
}

// ---------------------------------------------------------------------------
// Invoice helpers
// ---------------------------------------------------------------------------

const INVOICE_NO_RE =
  /[A-Za-z]{2,}(?:\/[A-Za-z]+)+-\d{4}\/\d+|[A-Za-z]{2,}\/\d{4}\/\d+/;

function findInvoiceNumber(aoa: string[][]): string | null {
  const v = labelValue(aoa, /invoice\s*(no|num|number|#)/i);
  if (v.found && v.value != null && !v.isError) return v.value.trim();
  for (const row of aoa) {
    for (const cell of row) {
      const m = (cell ?? "").match(INVOICE_NO_RE);
      if (m) return m[0];
    }
  }
  return null;
}

function invoiceFromFileName(name: string): string | null {
  const m = name.match(INVOICE_NO_RE);
  if (m) return m[0];
  // Dashed form, e.g. "ACL-EXP-2026-1119 packing list.xls": rebuild it in
  // the slashed display form "ACL/EXP-2026/1119".
  const dashed = name.match(/[A-Za-z]{2,}(?:-[A-Za-z]+)+-\d{4}-\d+/i);
  if (dashed) {
    return dashed[0].replace(/-/g, "/").replace(/\/(\d{4})\//, "-$1/");
  }
  return null;
}

// Invoice numbers are compared after normalising case, spaces and the
// separator between the year and the number: "ACL-EXP-2026-1119",
// "ACL/EXP/2026/1119" and "ACL/EXP-2026/1119" are the same number.
function normalizeInvoice(s: string): string {
  return s
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/-/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/[./]+$/, "");
}

function sameInvoice(a: string, b: string): boolean {
  return normalizeInvoice(a) === normalizeInvoice(b);
}

// Sheets that never hold packing-list detail rows.
function isNonPackingSheet(name: string): boolean {
  const n = name.trim().toLowerCase();
  if (/bill of entry/.test(n)) return true;
  if (/certificate/.test(n)) return true;
  if (/^b\.?\s*l\.?\b/.test(n)) return true; // B. L. / B. L. (2)
  if (/^c\.?\s*o\.?$/.test(n)) return true; // C .O.
  if (/invoice/.test(n)) return true;
  if (/summary/.test(n)) return true;
  return false;
}

function sheetHasTitle(aoa: string[][], title: string): boolean {
  const maxRow = Math.min(aoa.length, 40);
  for (let r = 0; r < maxRow; r++) {
    for (const cell of aoa[r] ?? []) {
      if ((cell ?? "").toUpperCase().includes(title)) return true;
    }
  }
  return false;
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
  // The invoice number typed in the order details, used as the reference
  // for the invoice-sheet comparison when the file's own header invoice
  // value is missing or shows an error.
  invoiceNo?: string | null;
  // The PO number typed in the order details, used as a fallback
  // reference PO for the cross-sheet document checks when the file's
  // own header PO cannot be read.
  poNumber?: string | null;
}

// A number format is a date format when, outside any quoted literal,
// it carries date tokens in a date-shaped pattern (dd.mm.yyyy,
// m/d/yy, yyyy-mm-dd …). Used together with DATE_TEXT_RE to keep date
// cells' formatted text ("07.03.2023") instead of their serial number
// when the cached-value overlay below repairs unreadable numeric cells.
const DATE_TEXT_RE =
  /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$|^\d{4}[./-]\d{1,2}[./-]\d{1,2}$|^\d{1,2}\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i;

function isDateFormat(fmt: string | undefined): boolean {
  if (!fmt) return false;
  const bare = fmt.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "");
  return (
    /y{2,4}/i.test(bare) &&
    /(m{1,2}|d{1,2})/i.test(bare) &&
    /[./-]/.test(bare)
  );
}

// Convert one worksheet to the string grid the checker works on.
//
// Numeric cells are ALWAYS taken from the cell's cached value
// (cell.v) — the value the file itself stored — never from the
// formatted text and never by evaluating a formula. Factory-original
// .xlsx files store the CTN NO from/to cells as formulas (plain,
// shared, even mistyped ones like "=E65+E649"); each such cell still
// carries its own cached <v>, and that cached value is the file's
// stated number. Formatted text is a display rendering of that value
// and can come back missing, rounded or garbled in some browsers /
// file writers for exactly those formula cells, which silently lost
// the carton ranges while the totals survived through other columns.
// Cells holding formulas are never skipped: a formula cell with a
// cached numeric value reads as that number.
//
// Date-formatted cells are the one exception: their value is a serial
// number, not a figure, so they keep their formatted text ("07.03.2023").
// Error cells are restored in the loop below so the document scan can
// see #REF! etc.
export function sheetToGrid(
  XLSX: typeof import("xlsx"),
  sheet: import("xlsx").WorkSheet,
): string[][] {
  const aoa = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    raw: false,
    defval: "",
  }) as unknown[][];
  const grid = aoa.map((r) => r.map((c) => String(c ?? "")));
  for (const addr of Object.keys(sheet)) {
    if (addr.startsWith("!")) continue;
    const cell = (sheet as Record<string, unknown>)[addr] as
      | { t?: string; v?: unknown; z?: string }
      | undefined;
    if (!cell) continue;
    const { r, c } = XLSX.utils.decode_cell(addr);
    while (grid.length <= r) grid.push([]);
    const row = grid[r] ?? (grid[r] = []);
    if (cell.t === "e") {
      // sheet_to_json silently drops spreadsheet error cells (#REF! and
      // friends), which would make broken header/total cells look
      // blank. Put them back so the document scan can report them.
      const w = (cell as { w?: string }).w;
      row[c] = w ?? "#REF!";
      continue;
    }
    if (
      cell.t === "n" &&
      typeof cell.v === "number" &&
      Number.isFinite(cell.v) &&
      !isDateFormat(cell.z)
    ) {
      // The cached value is authoritative for every numeric cell —
      // including formula cells (plain or shared) — because it is the
      // number the file itself states. A date-shaped formatted text is
      // still kept for the rare numeric cell whose format is not
      // flagged as a date format. The value is rounded to 10 decimal
      // places so a stored sum's binary floating-point noise
      // (14246.100000000002) reads as the figure the file states
      // (14246.1) — the same number its formatted text showed.
      const current = (row[c] ?? "").trim();
      if (!DATE_TEXT_RE.test(current)) {
        row[c] = String(Math.round(cell.v * 1e10) / 1e10);
      }
    }
  }
  return grid;
}

export async function readDetailFile(
  file: File,
  current: DetailCheckInput,
  savedLayout: FactoryLayout | null,
  targetSheet?: string,
): Promise<DetailResult> {
  const XLSX = (await import("xlsx")) as typeof import("xlsx");
  const wb = XLSX.read(await file.arrayBuffer());
  const sheets = new Map<string, string[][]>();
  // Formulas per sheet, kept for the external-link document check
  // (a formula like "=[3] Invoice!A4" points outside this workbook).
  const sheetFormulas = new Map<string, string[]>();
  for (const name of wb.SheetNames) {
    const sheet = wb.Sheets[name];
    if (!sheet) continue;
    const grid = sheetToGrid(XLSX, sheet);
    const formulas: string[] = [];
    for (const addr of Object.keys(sheet)) {
      if (addr.startsWith("!")) continue;
      const cell = (sheet as Record<string, unknown>)[addr] as
        | { f?: unknown }
        | undefined;
      if (!cell) continue;
      if (typeof cell.f === "string" && cell.f !== "") formulas.push(cell.f);
    }
    sheetFormulas.set(name, formulas);
    sheets.set(name, grid);
  }

  const notRecognised: DetailResult = {
    recognised: false,
    lines: [],
    sheetName: "",
    styleSheets: [],
    uncheckedSheets: [],
    multiSheetNote: null,
    docErrors: [],
    docCheckNote: null,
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
    debug: null,
  };

  // Pick the packing-list sheet: the one titled "FINAL PACKING LIST"
  // first, then a saved layout's sheet, then a sheet named for packing,
  // then any sheet that is not a bill-of-lading / certificate / invoice /
  // summary sheet and holds a recognisable detail table.
  let packingName: string | null = null;
  let layout: FactoryLayout | null = null;
  const trySheet = (name: string, forced: FactoryLayout | null): boolean => {
    const aoa = sheets.get(name);
    if (!aoa) return false;
    // The layout is detected from THIS uploaded file on every upload —
    // the carton ranges (and every other figure) are computed from the
    // file in hand, never from a saved layout's columns. A saved
    // layout only nominates its sheet and serves as a fallback when
    // this file's header cannot be detected; a layout saved before
    // layout versioning (an older version number, or none) is not used
    // at all — it is re-detected here and the fresh layout is what the
    // caller re-saves.
    const fresh = detectLayout(aoa, name);
    if (fresh && parseDetailRows(aoa, fresh).rowCount > 0) {
      packingName = name;
      layout = fresh;
      return true;
    }
    if (forced && (forced.version ?? 0) >= LAYOUT_VERSION) {
      const lay = normalizeLayout(forced);
      if (parseDetailRows(aoa, lay).rowCount > 0) {
        packingName = name;
        layout = lay;
        return true;
      }
    }
    return false;
  };
  // Version 4: when a target sheet is named (the multi-style reader
  // checking one style sheet at a time), only that sheet is read.
  if (targetSheet && sheets.has(targetSheet)) {
    trySheet(targetSheet, null);
  }
  if (!packingName) {
    for (const name of wb.SheetNames) {
      const aoa = sheets.get(name);
      if (aoa && sheetHasTitle(aoa, "FINAL PACKING LIST") && trySheet(name, null)) {
        break;
      }
    }
  }
  if (!packingName && savedLayout && sheets.has(savedLayout.sheetName)) {
    trySheet(savedLayout.sheetName, savedLayout);
  }
  if (!packingName) {
    const named = wb.SheetNames.find((n) => /packing/i.test(n));
    if (named) trySheet(named, null);
  }
  if (!packingName) {
    for (const name of wb.SheetNames) {
      if (isNonPackingSheet(name)) continue;
      if (trySheet(name, null)) break;
    }
  }
  if (!packingName) {
    for (const name of wb.SheetNames) {
      if (trySheet(name, null)) break;
    }
  }
  if (!packingName || !layout) return notRecognised;

  const lay: FactoryLayout = normalizeLayout(layout);
  const aoa = sheets.get(packingName) ?? [];
  const parsed = parseDetailRows(aoa, lay);
  if (parsed.rowCount === 0) return notRecognised;
  const { blocks } = parsed;
  const allRows = blocks.flatMap((b) => b.rows);
  const blockName = (b: ColourBlock): string => b.colour || "All rows";

  // ----- sheet totals ---------------------------------------------------------
  // The sheet total is the sum over ALL colour blocks (each block's
  // G.TOTAL, or its SUB.TOTAL when no G.TOTAL is printed), with the
  // sheet's own printed summary (measurement "TOTAL =" row, TOTAL NET /
  // GROSS WEIGHT labels, SHIPMENT QTY "IN TOTAL" row) taking precedence
  // where the sheet states it — the first block's G.TOTAL is never the
  // sheet total on its own.
  const sheetSummary = scanSheetSummary(aoa, lay);
  const blockTotals = blocks.map((b) => b.total ?? b.subtotal);
  const sumBlockField = (
    pick: (t: TotalsData) => number | null,
  ): number | null => {
    let s: number | null = null;
    for (const t of blockTotals) {
      if (!t) continue;
      const v = pick(t);
      if (v != null) s = (s ?? 0) + v;
    }
    return s;
  };
  const grand: TotalsData | null = (() => {
    const hasBlockTotals = blockTotals.some((t) => t != null);
    if (!hasBlockTotals && !sheetSummary && !parsed.grandRow) return null;
    const sizeVals: Record<string, number> = {};
    if (sheetSummary && Object.keys(sheetSummary.sizeVals).length > 0) {
      Object.assign(sizeVals, sheetSummary.sizeVals);
    } else if (
      parsed.grandRow &&
      Object.keys(parsed.grandRow.sizeVals).length > 0
    ) {
      Object.assign(sizeVals, parsed.grandRow.sizeVals);
    } else {
      // Sum the block totals — but a block's G.TOTAL row sometimes
      // repeats only the pcs total and leaves its size cells blank
      // (Mahdeen DESK / DESK LADY), shadowing the SUB.TOTAL row that
      // does carry the sizes. Per size, fall back to the block's
      // SUB.TOTAL value when its G.TOTAL value is missing.
      for (const b of blocks) {
        const tot = b.total;
        const sub = b.subtotal;
        if (!tot && !sub) continue;
        const keys = new Set([
          ...Object.keys(tot?.sizeVals ?? {}),
          ...Object.keys(sub?.sizeVals ?? {}),
        ]);
        for (const s of keys) {
          const v = tot?.sizeVals[s] ?? sub?.sizeVals[s];
          if (v != null) sizeVals[s] = (sizeVals[s] ?? 0) + v;
        }
      }
    }
    return {
      cartons:
        sheetSummary?.cartons ??
        parsed.grandRow?.cartons ??
        sumBlockField((t) => t.cartons),
      sizeVals,
      totalPcs:
        sheetSummary?.totalPcs ??
        parsed.grandRow?.totalPcs ??
        sumBlockField((t) => t.totalPcs),
      net:
        sheetSummary?.net ??
        parsed.grandRow?.net ??
        sumBlockField((t) => t.net),
      gross:
        sheetSummary?.gross ??
        parsed.grandRow?.gross ??
        sumBlockField((t) => t.gross),
    };
  })();

  // ----- sheet inventory ------------------------------------------------------
  // Every sheet that holds a colour / carton detail table is a style
  // sheet. Only the chosen packing sheet's rows are checked; the others
  // are named and reported as NOT checked, never silently skipped.
  // A detail sheet whose own order number belongs to a different PO is
  // a leftover sheet, not a style of this shipment.
  const normPo = (s: string | null | undefined): string | null => {
    if (!s) return null;
    const t = s.replace(/\s+/g, "").toUpperCase();
    return t === "" ? null : t;
  };
  const poFromSheetName = (n: string): string | null => {
    const m = n.match(/\d{4}\s*-\s*\d+/);
    return m ? m[0].replace(/\s+/g, "") : null;
  };
  const poScanEarly = scanHeaderField(
    aoa,
    /\border\s*(no|num|number|#)/i,
    lay.headerRow,
  );
  const poFallbackEarly = labelValue(aoa, /\bpo\s*(no|num|number|#)/i);
  const filePoRaw =
    poScanEarly.value ??
    (poFallbackEarly.found && !poFallbackEarly.isError
      ? poFallbackEarly.value
      : null);
  const referencePo =
    normPo(filePoRaw) ??
    normPo(poFromSheetName(packingName)) ??
    normPo(current.poNumber ?? null);
  const referencePoDisplay =
    (filePoRaw ?? poFromSheetName(packingName) ?? current.poNumber ?? "")
      .replace(/\s+/g, " ")
      .trim();
  const styleScan = scanHeaderField(
    aoa,
    /style\s*(no|name|code)/i,
    lay.headerRow,
  );
  const styleName = styleScan.value ? styleScan.value.trim() : null;
  interface CandidateSheet {
    name: string;
    po: string | null;
    poDisplay: string | null;
  }
  const candidates: CandidateSheet[] = [];
  for (const [name, sAoa] of sheets) {
    const l2 = detectLayout(sAoa, name);
    if (!l2) continue;
    if (l2.cartonQtyCol < 0 && l2.fromCol < 0) continue;
    const hdr = scanHeaderField(
      sAoa,
      /\border\s*(no|num|number|#)|\bor\/\s*no/i,
      l2.headerRow > 0 ? l2.headerRow : 30,
    );
    const poDisp = hdr.value ?? poFromSheetName(name);
    candidates.push({ name, po: normPo(poDisp), poDisplay: poDisp });
  }
  const styleSheets = candidates
    .filter(
      (c) => referencePo == null || c.po == null || c.po === referencePo,
    )
    .map((c) => c.name);
  if (!styleSheets.includes(packingName)) styleSheets.unshift(packingName);
  const leftoverCandidates = candidates.filter(
    (c) => referencePo != null && c.po != null && c.po !== referencePo,
  );
  const uncheckedSheets = styleSheets.filter((n) => n !== packingName);
  const multiSheetNote =
    styleSheets.length > 1
      ? `This file has ${styleSheets.length} style sheets: ${styleSheets.join(", ")}. Only ${packingName} was checked. The other styles are NOT checked.`
      : null;

  const lines: DetailLine[] = [];
  const docErrors: string[] = [];

  // ----- sums ---------------------------------------------------------------
  // Rows with a blank or zero CTN QTY are zero rows: they carry no
  // cartons and no pieces, so they are skipped in every sum and range —
  // they never make the whole total "could not be added up".
  const isZeroRow = (r: BlockRow): boolean =>
    r.cartons == null || r.cartons <= 0;
  const activeRows = allRows.filter((r) => !isZeroRow(r));
  let detailCartons = 0;
  const cartonsKnown = activeRows.length > 0;
  for (const r of activeRows) {
    detailCartons += r.cartons ?? 0;
  }

  // Work out how pieces are counted. In the Ahsan layout the size columns
  // hold pieces-per-carton, so a row's pieces are the size value × CTN
  // QTY; in other layouts the size columns already hold row totals. The
  // file's own SUB.TOTAL / G.TOTAL size figures (or its TOTAL column
  // values, when the file stored them) decide which reading is right —
  // pieces are computed from base values, never read from the formula
  // TOTAL column.
  const statedSizes: Record<string, number> = {};
  if (grand && Object.keys(grand.sizeVals).length > 0) {
    Object.assign(statedSizes, grand.sizeVals);
  }
  const sumSizes = (mode: "perCarton" | "rowTotal"): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const r of activeRows) {
      for (const [s, v] of Object.entries(r.sizeVals)) {
        out[s] =
          (out[s] ?? 0) + (mode === "perCarton" ? v * (r.cartons ?? 0) : v);
      }
    }
    return out;
  };
  let sizeMode: "perCarton" | "rowTotal" | null = null;
  if (Object.keys(lay.sizeCols).length > 0) {
    if (Object.keys(statedSizes).length > 0) {
      const score = (mode: "perCarton" | "rowTotal"): number => {
        const sums = sumSizes(mode);
        let n = 0;
        for (const [s, v] of Object.entries(statedSizes)) {
          if (Math.abs((sums[s] ?? 0) - v) <= 0.5) n++;
        }
        return n;
      };
      const pc = score("perCarton");
      const rt = score("rowTotal");
      if (pc > 0 || rt > 0) sizeMode = pc >= rt ? "perCarton" : "rowTotal";
    }
    if (!sizeMode) {
      const withP = allRows.filter((r) => r.totalPcs != null);
      if (withP.length > 0) {
        const sizeSum = (r: BlockRow): number =>
          Object.values(r.sizeVals).reduce((x, y) => x + y, 0);
        const pcSum = withP.reduce((a, r) => a + sizeSum(r) * (r.cartons ?? 0), 0);
        const rtSum = withP.reduce((a, r) => a + sizeSum(r), 0);
        const pSum = withP.reduce((a, r) => a + (r.totalPcs ?? 0), 0);
        if (Math.abs(pcSum - pSum) <= 0.5) sizeMode = "perCarton";
        else if (Math.abs(rtSum - pSum) <= 0.5) sizeMode = "rowTotal";
      }
    }
    if (
      !sizeMode &&
      allRows.every((r) => Object.keys(r.sizeVals).length <= 1)
    ) {
      // One size line per row: the single size value is pieces-per-carton.
      sizeMode = "perCarton";
    }
  }
  const rowPieces = (r: BlockRow): number | null => {
    // A zero row (blank / zero CTN QTY) contributes exactly zero pieces.
    if (isZeroRow(r)) return 0;
    // The file's own TOTAL column wins when it holds a value; otherwise
    // the row's pieces are CTN QTY × its pcs-per-carton size value.
    if (r.totalPcs != null) return r.totalPcs;
    const s = Object.values(r.sizeVals).reduce((x, y) => x + y, 0);
    if (sizeMode === "perCarton") return s * (r.cartons ?? 0);
    if (sizeMode === "rowTotal") return s;
    if (r.pcsPerCarton != null && r.cartons != null) {
      return r.pcsPerCarton * r.cartons;
    }
    return null;
  };
  let detailPieces: number | null = null;
  {
    let sum = 0;
    let complete = activeRows.length > 0;
    for (const r of activeRows) {
      const p = rowPieces(r);
      if (p == null) complete = false;
      else sum += p;
    }
    if (complete) detailPieces = sum;
  }

  // Stated totals: the file's G.TOTAL row first, then header / label pairs.
  let statedCartons = grand?.cartons ?? null;
  let statedPieces = grand?.totalPcs ?? null;
  if (statedPieces == null) {
    const s = scanHeaderField(aoa, /ship\s*(qty|quantity)/i, lay.headerRow);
    if (s.value != null) statedPieces = parseCellNum(s.value);
  }
  if (statedCartons == null) {
    const v = labelValue(aoa, /total\s*cartons?/i);
    if (v.value != null) statedCartons = parseCellNum(v.value);
  }
  if (statedPieces == null) {
    const v = labelValue(aoa, /total\s*(pcs|pieces|qty|quantity)/i);
    if (v.value != null) statedPieces = parseCellNum(v.value);
  }
  let statedCbm: number | null = null;
  {
    const v = labelValue(aoa, /total\s*cbm/i);
    if (v.value != null) statedCbm = parseCellNum(v.value);
  }

  // SUB.TOTAL / G.TOTAL cross-checks per colour block (zero rows skipped).
  const totalsProblems: string[] = [];
  for (const b of blocks) {
    const bActive = b.rows.filter((r) => !isZeroRow(r));
    const bCartons = bActive.reduce((a, r) => a + (r.cartons ?? 0), 0);
    let bPieces = 0;
    let bComplete = bActive.length > 0;
    for (const r of bActive) {
      const p = rowPieces(r);
      if (p == null) bComplete = false;
      else bPieces += p;
    }
    const checks: { kind: string; tot: TotalsData | null }[] = [
      { kind: "SUB.TOTAL", tot: b.subtotal },
      { kind: "G.TOTAL", tot: b.total },
    ];
    for (const { kind, tot } of checks) {
      if (!tot) continue;
      if (tot.cartons != null && bActive.length > 0 && bCartons !== tot.cartons) {
        totalsProblems.push(
          `Colour ${blockName(b)}: detail rows add up to ${fmtVal(bCartons, 0)} cartons but its ${kind} says ${fmtVal(tot.cartons, 0)} cartons (difference ${fmtDiff(bCartons - tot.cartons, 0)}).`,
        );
      }
      if (tot.totalPcs != null && bComplete && bPieces !== tot.totalPcs) {
        totalsProblems.push(
          `Colour ${blockName(b)}: detail rows add up to ${fmtVal(bPieces, 0)} pcs but its ${kind} says ${fmtVal(tot.totalPcs, 0)} pcs (difference ${fmtDiff(bPieces - tot.totalPcs, 0)}).`,
        );
      }
    }
  }

  const baseParts: string[] = [];
  if (cartonsKnown) baseParts.push(`${fmtVal(detailCartons, 0)} cartons`);
  if (detailPieces != null) baseParts.push(`${fmtVal(detailPieces, 0)} pcs`);
  const compareParts: string[] = [];
  let totalsOk = totalsProblems.length === 0;
  if (grand) {
    const diffs: string[] = [];
    if (cartonsKnown && grand.cartons != null && grand.cartons !== detailCartons) {
      diffs.push(
        `${fmtVal(grand.cartons, 0)} cartons (difference ${fmtDiff(detailCartons - grand.cartons, 0)})`,
      );
    }
    if (
      detailPieces != null &&
      grand.totalPcs != null &&
      grand.totalPcs !== detailPieces
    ) {
      diffs.push(
        `${fmtVal(grand.totalPcs, 0)} pcs (difference ${fmtDiff(detailPieces - grand.totalPcs, 0)})`,
      );
    }
    if (diffs.length > 0) {
      totalsOk = false;
      compareParts.push(`G.TOTAL says ${diffs.join(" / ")}`);
    }
  } else {
    if (statedCartons != null && cartonsKnown && statedCartons !== detailCartons) {
      totalsOk = false;
      compareParts.push(
        `the file's stated total is ${fmtVal(statedCartons, 0)} cartons (difference ${fmtDiff(detailCartons - statedCartons, 0)})`,
      );
    }
    if (statedPieces != null && detailPieces != null && statedPieces !== detailPieces) {
      totalsOk = false;
      compareParts.push(
        `the file's stated total is ${fmtVal(statedPieces, 0)} pcs (difference ${fmtDiff(detailPieces - statedPieces, 0)})`,
      );
    }
  }
  if (current.finalCartons != null && cartonsKnown && current.finalCartons !== detailCartons) {
    totalsOk = false;
    compareParts.push(
      `the Final figures show ${fmtVal(current.finalCartons, 0)} cartons (difference ${fmtDiff(detailCartons - current.finalCartons, 0)})`,
    );
  }
  if (current.finalShipQty != null && detailPieces != null && current.finalShipQty !== detailPieces) {
    totalsOk = false;
    compareParts.push(
      `the Final figures show ${fmtVal(current.finalShipQty, 0)} pcs (difference ${fmtDiff(detailPieces - current.finalShipQty, 0)})`,
    );
  }
  lines.push({
    label: "Detail row totals",
    ok: totalsOk && baseParts.length > 0,
    text:
      baseParts.length === 0
        ? "No detail rows with carton counts were found — the detail rows could not be added up."
        : compareParts.length === 0 && totalsProblems.length === 0
          ? `Detail rows: ${baseParts.join(" / ")} — matches ${grand ? "G.TOTAL" : "all stated totals"}.`
          : `Detail rows: ${baseParts.join(" / ")}${compareParts.length > 0 ? ` — ${compareParts.join("; ")}.` : "."}${totalsProblems.length > 0 ? ` ${totalsProblems.join(" ")}` : ""}`,
  });

  // ----- carton ranges --------------------------------------------------------
  // Carton numbering restarts at 1 for each colour in this layout. Zero
  // rows (blank / zero CTN QTY) are skipped. Ranges are built ONLY from
  // the file's stated (CTN NO from, CTN NO to, CTN QTY) triples: a range
  // end is NEVER derived as from+qty−1, and a start is never computed
  // cumulatively. Continuity per colour — duplicates and gaps — is
  // judged on the stated values alone, so a stated 53–109 followed by
  // a stated 110 is continuous (never "carton 109 is missing"), and a
  // stated span that disagrees with its CTN QTY is flagged as a
  // range/qty mismatch with the file's own numbers. A row without a
  // usable stated range takes no part in the summary or the continuity
  // check — nothing is invented for it. The line always shows a
  // per-colour range summary — contiguous runs merged, split where a
  // carton is reused or missing — so a real duplicate (e.g. "SMOKE
  // 1–53, 53–109 — carton 53 used twice") is easy to tell apart from a
  // false alarm.
  const rangeProblems: string[] = [];
  const colourSummaries: { text: string; hasProblem: boolean }[] = [];
  for (const b of blocks) {
    const name = blockName(b);
    const rows = b.rows.filter((r) => r.cartons != null && r.cartons > 0);
    if (rows.length === 0) continue;
    const segments: { from: number; to: number; breakBefore: boolean }[] = [];
    const notes: string[] = [];
    let prevTo: number | null = null;
    let prevWasOverlap = false;
    for (const r of rows) {
      const qty = r.cartons as number;
      if (r.fileFrom == null || r.fileTo == null || r.fileTo < r.fileFrom) {
        // No usable stated range on this row: it contributes no
        // segment and does not move the continuity chain.
        prevWasOverlap = false;
        continue;
      }
      const from = r.fileFrom;
      const to = r.fileTo;
      let overlap = false;
      let gap = false;
      if (prevTo != null) {
        if (from > prevTo + 1) {
          gap = true;
          const missing =
            from === prevTo + 2
              ? `carton ${fmtVal(prevTo + 1, 0)} is missing`
              : `cartons ${fmtVal(prevTo + 1, 0)}–${fmtVal(from - 1, 0)} are missing`;
          notes.push(missing);
          rangeProblems.push(`Colour ${name}: ${missing}.`);
        } else if (from <= prevTo) {
          overlap = true;
          const dupTo = Math.min(to, prevTo);
          const dup =
            dupTo === from
              ? `carton ${fmtVal(from, 0)} used twice`
              : `cartons ${fmtVal(from, 0)}–${fmtVal(dupTo, 0)} used more than once`;
          notes.push(dup);
          rangeProblems.push(`Colour ${name}: ${dup}.`);
        }
      }
      // Range/qty mismatch: the stated from/to span must cover exactly
      // CTN QTY cartons. The stated end is displayed as-is (53–109,
      // never rewritten to 53–108).
      {
        const span = to - from + 1;
        if (span !== qty) {
          const msg = `range ${fmtVal(from, 0)}–${fmtVal(to, 0)} spans ${fmtVal(span, 0)} cartons but qty is ${fmtVal(qty, 0)}`;
          notes.push(msg);
          rangeProblems.push(`Colour ${name}: ${msg}.`);
        }
      }
      // A segment that overlaps or follows a gap stays isolated in the
      // summary, and so does the one right after an overlap — that is
      // what makes "1–53, 53–109" readable as a duplicate.
      segments.push({
        from,
        to,
        breakBefore: overlap || gap || prevWasOverlap,
      });
      prevWasOverlap = overlap;
      prevTo = Math.max(prevTo ?? to, to);
    }
    if (segments.length === 0) continue;
    const hasProblem = notes.length > 0;
    let spanText: string;
    if (hasProblem) {
      // A colour with real range errors lists EVERY stated range
      // exactly as the file states it — no merging and no rewritten
      // ends — so each stated (from, to, qty) triple can be checked
      // against the factory's own numbers.
      spanText = segments
        .map((s) => `${fmtVal(s.from, 0)}–${fmtVal(s.to, 0)}`)
        .join(", ");
    } else {
      // Merge only perfectly contiguous, unflagged segments for display.
      const merged: { from: number; to: number }[] = [];
      for (const s of segments) {
        const last = merged[merged.length - 1];
        if (last && !s.breakBefore && s.from === last.to + 1) last.to = s.to;
        else merged.push({ from: s.from, to: s.to });
      }
      spanText = merged
        .map((s) => `${fmtVal(s.from, 0)}–${fmtVal(s.to, 0)}`)
        .join(", ");
    }
    colourSummaries.push({
      text: `${name} ${spanText}${notes.length > 0 ? ` — ${notes.join("; ")}` : ""}`,
      hasProblem,
    });
  }
  lines.push({
    label: "Carton number ranges",
    ok: colourSummaries.length > 0 && rangeProblems.length === 0,
    text:
      colourSummaries.length === 0
        ? "Carton ranges could not be read from the detail rows."
        : rangeProblems.length === 0
          ? `Carton ranges continuous — ${colourSummaries.map((c) => c.text).join("; ")}.`
          : `Carton ranges — ${colourSummaries.map((c) => (c.hasProblem ? c.text : `${c.text} continuous`)).join("; ")}.`,
  });

  // ----- size totals ----------------------------------------------------------
  const sizeNames = Object.keys(lay.sizeCols);
  if (sizeNames.length > 0) {
    if (sizeMode != null && Object.keys(statedSizes).length > 0) {
      const detailSizes = sumSizes(sizeMode);
      const diffs: string[] = [];
      for (const size of sizeNames) {
        const s = statedSizes[size];
        if (s == null) continue;
        const d = detailSizes[size] ?? 0;
        if (d !== s) {
          diffs.push(
            `size ${size}: detail rows add up to ${fmtVal(d, 0)} pcs but ${grand ? "G.TOTAL" : "the SUB.TOTAL rows"} say ${fmtVal(s, 0)} pcs (difference ${fmtDiff(d - s, 0)})`,
          );
        }
      }
      // Per-size display: every size with its detail-rows number and
      // its G.TOTAL number side by side (e.g. "S 600 = 600"), not only
      // the summary sentence — the checker can scan the sizes in
      // seconds and spot the one that differs.
      const pairs: string[] = [];
      for (const size of sizeNames) {
        const s = statedSizes[size];
        if (s == null) continue;
        const d = detailSizes[size] ?? 0;
        if (s === 0 && d === 0) continue;
        pairs.push(
          d === s
            ? `${size} ${fmtVal(d, 0)} = ${fmtVal(s, 0)}`
            : `${size} ${fmtVal(d, 0)} ≠ ${fmtVal(s, 0)}`,
        );
      }
      lines.push({
        label: "Size totals",
        ok: diffs.length === 0,
        text:
          diffs.length === 0
            ? `Size totals match — ${pairs.join("; ")} (detail rows = ${grand ? "G.TOTAL" : "the SUB.TOTAL rows"}).`
            : `Size totals differ — ${pairs.join("; ")}. ${diffs.join("; ")}.`,
      });
    } else if (sizeMode != null) {
      lines.push({
        label: "Size totals",
        ok: false,
        text: "No SUB.TOTAL or G.TOTAL size totals were found in the file — size totals could not be checked.",
      });
    } else {
      lines.push({
        label: "Size totals",
        ok: false,
        text: "The size columns could not be matched to the row totals — size totals could not be checked.",
      });
    }
  }

  // ----- CBM recompute ---------------------------------------------------------
  const meas = scanMeasurements(aoa, lay);
  if (meas.rowCount > 0) {
    const calcRounded = Math.round(meas.calc * 100) / 100;
    const cbmRef = meas.statedTotal ?? statedCbm ?? current.finalCbm;
    if (cbmRef != null) {
      const diff = Math.round((calcRounded - cbmRef) * 100) / 100;
      const ok = Math.abs(diff) <= 0.02;
      lines.push({
        label: "CBM from carton measurements",
        ok,
        text: ok
          ? `CBM recomputed ${fmtVal(calcRounded, 2)} — matches the stated ${fmtVal(cbmRef, 2)}.`
          : `CBM recomputed from carton measurements is ${fmtVal(calcRounded, 2)} m³ but the stated CBM is ${fmtVal(cbmRef, 2)} m³ (difference ${fmtDiff(diff, 2)} m³).`,
      });
    } else {
      lines.push({
        label: "CBM from carton measurements",
        ok: true,
        text: `CBM recomputed from carton measurements is ${fmtVal(calcRounded, 2)} m³ — the file does not state a CBM to compare it with.`,
      });
    }
  } else {
    lines.push({
      label: "CBM from carton measurements",
      ok: false,
      text: "No carton measurements found in the file — CBM could not be recomputed.",
    });
  }

  // ----- document-error scan ---------------------------------------------------
  // Every part of the scan inspects real cells. A part that cannot run
  // (a header label not found, an invoice number with nothing to compare
  // it against) is recorded in docCheckNote, so the result can say
  // "Document check incomplete" instead of wrongly claiming clean.
  const incomplete: string[] = [];
  const headerValues: Record<string, string | null> = {};
  for (const f of HEADER_FIELDS) {
    const s = scanHeaderField(aoa, f.re, lay.headerRow);
    if (!s.found) {
      incomplete.push(`the ${f.label} field was not found in the header`);
      continue;
    }
    if (s.problem) {
      docErrors.push(`${f.label} shows ${s.problem} in the file header.`);
      headerValues[f.key] = null;
    } else if (s.value == null) {
      docErrors.push(`${f.label} is blank in the file header.`);
      headerValues[f.key] = null;
    } else {
      headerValues[f.key] = s.value;
    }
  }
  // SUMMARY sheet error cells, named by sheet and section (the style
  // section the error row belongs to, or "its totals" for TOTAL rows) —
  // never one generic line.
  for (const [name, sAoa] of sheets) {
    if (!/summary/i.test(name)) continue;
    const bySection = new Map<string, string>();
    for (let r = 0; r < sAoa.length; r++) {
      const row = sAoa[r] ?? [];
      let code: string | null = null;
      for (const cell of row) {
        const cd = errorCode(cell ?? "");
        if (cd) {
          code = cd;
          break;
        }
      }
      if (!code) continue;
      // Section of this error row: a TOTAL row belongs to "its totals";
      // otherwise the nearest style header above it ("SUNSET KIDS
      // (2025-20030)") names the section.
      let section = "totals";
      let foundSection = false;
      for (let up = r; up >= 0 && !foundSection; up--) {
        const cells = (sAoa[up] ?? []).map((c) => (c ?? "").trim());
        if (cells.some((c) => /^total\b/i.test(c))) {
          section = "totals";
          foundSection = true;
          break;
        }
        for (const c of cells) {
          const m = c.match(
            /^([A-Za-z][A-Za-z0-9 &.'-]*?)\s*\(\d{4}\s*-\s*\d+\)/,
          );
          if (m && m[1]) {
            section = m[1].trim();
            foundSection = true;
            break;
          }
        }
      }
      if (!bySection.has(section)) bySection.set(section, code);
    }
    for (const [section, code] of bySection) {
      docErrors.push(
        section === "totals"
          ? `The ${name.trim()} sheet shows ${code} in its totals.`
          : `The ${name.trim()} sheet shows ${code} in the ${section} section.`,
      );
    }
    // Wrong-PO section headers inside the SUMMARY sheet, e.g. a title
    // row "SUMMARY PACKING LIST UNDER …, ORDER - 2026-754" in a file
    // whose packing list is PO 2026-746.
    if (referencePo != null) {
      const seenOrder = new Set<string>();
      for (const row of sAoa) {
        for (const cell of row) {
          const text = (cell ?? "").trim();
          if (text === "") continue;
          for (const m of text.matchAll(
            /order\s*[-–—:]\s*(\d{4}\s*-\s*\d+)/gi,
          )) {
            const po = normPo(m[1]);
            if (po != null && po !== referencePo && !seenOrder.has(po)) {
              seenOrder.add(po);
              docErrors.push(
                `The ${name.trim()} sheet section headers say "ORDER - ${(m[1] ?? "").replace(/\s+/g, "")}" but this packing list is for PO ${referencePoDisplay} — wrong-PO section headers.`,
              );
            }
          }
        }
      }
      // Style/PO mismatch: the SUMMARY header for this shipment's own
      // style names a different PO, e.g. "SUNSET (2026-508)" when the
      // packing list is PO 2026-510.
      if (styleName) {
        const esc = styleName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const re = new RegExp(
          `^${esc}\\s*\\(\\s*(\\d{4}\\s*-\\s*\\d+)\\s*\\)`,
          "i",
        );
        let flagged = false;
        for (const row of sAoa) {
          if (flagged) break;
          for (const cell of row) {
            const m = (cell ?? "").trim().match(re);
            if (m && m[1] && normPo(m[1]) !== referencePo) {
              docErrors.push(
                `Style/PO mismatch: the ${name.trim()} header says "${styleName} (${m[1].replace(/\s+/g, "")})" but this packing list is for PO ${referencePoDisplay}.`,
              );
              flagged = true;
              break;
            }
          }
        }
      }
    }
  }
  // Error cells in the packing list's own SUB.TOTAL / G.TOTAL rows.
  {
    let code: string | null = null;
    for (let r = lay.headerRow + 1; r < aoa.length && !code; r++) {
      const row = aoa[r] ?? [];
      const cells = row.map((c) => (c ?? "").trim());
      if (
        !cells.some(
          (c) => SUBTOTAL_RE.test(c) || GRAND_RE.test(c) || /^total$/i.test(c),
        )
      ) {
        continue;
      }
      for (const cell of row) {
        const cd = errorCode(cell ?? "");
        if (cd) {
          code = cd;
          break;
        }
      }
    }
    if (code) {
      docErrors.push(`A total cell in the packing list shows ${code}.`);
    }
  }
  // Invoice sheet number vs the packing-list invoice number. The
  // reference is the header invoice value when it is usable, otherwise
  // the invoice number typed in the order details, otherwise one found
  // in the file name.
  const packingInvoice = headerValues["invoiceNo"] ?? null;
  const typedInvoice =
    current.invoiceNo != null && current.invoiceNo.trim() !== ""
      ? current.invoiceNo.trim()
      : null;
  const referenceInvoice =
    packingInvoice ?? typedInvoice ?? invoiceFromFileName(file.name);
  for (const [name, sAoa] of sheets) {
    if (name === packingName || !/invoice/i.test(name)) continue;
    const inv = findInvoiceNumber(sAoa);
    if (inv == null) {
      incomplete.push(`no invoice number could be read on the "${name}" sheet`);
      continue;
    }
    if (referenceInvoice == null) {
      incomplete.push(
        `the invoice sheet number (${inv}) could not be compared — no packing-list invoice number was found`,
      );
      continue;
    }
    if (!sameInvoice(inv, referenceInvoice)) {
      // A reference taken from the file name can lose a trailing
      // "/year" segment (e.g. "RKG-IND-1062-397-2026" parses to
      // RKG/IND-1062/397); an invoice number that is exactly that
      // reference plus a 4-digit year is the same number, not a
      // mismatch.
      const invNorm = normalizeInvoice(inv);
      const refNorm = normalizeInvoice(referenceInvoice);
      const filenameExtended =
        packingInvoice == null &&
        typedInvoice == null &&
        invNorm.startsWith(`${refNorm}/`) &&
        /^\d{4}$/.test(invNorm.slice(refNorm.length + 1));
      if (!filenameExtended) {
        docErrors.push(
          `Invoice sheet shows ${inv}, but this packing list is for ${referenceInvoice} — correct or remove the invoice sheet.`,
        );
      }
    }
  }

  // ----- cross-sheet document checks -----------------------------------------
  // External-link formulas: a formula that points at another workbook
  // (it contains a [book] reference) can silently hold stale values.
  for (const [name, formulas] of sheetFormulas) {
    const ext = formulas.find((f) => f.includes("["));
    if (ext) {
      const example = `=${ext.replace(/'/g, "").replace(/\s+!/g, "!")}`;
      docErrors.push(
        `The ${name} sheet uses external-link formulas (e.g. "${example}") — the values come from another workbook and may be stale; treat this as a document risk.`,
      );
    }
  }
  // Stale L/C date: the packing list's L/C date against the L/C date
  // shown with the L/C number on the invoice sheet.
  {
    const parseDate = (s: string | null | undefined): number | null => {
      if (!s) return null;
      const m = s.trim().match(/(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
      if (!m || !m[1] || !m[2] || !m[3]) return null;
      const t = Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
      return Number.isFinite(t) ? t : null;
    };
    const plLcDate = headerValues["lcDate"] ?? null;
    let invoiceLcDate: string | null = null;
    for (const [name, sAoa] of sheets) {
      if (name === packingName || !/invoice/i.test(name)) continue;
      for (const row of sAoa) {
        const joined = row.map((c) => (c ?? "").trim());
        if (!joined.some((c) => /l\s*\/?\s*c\s*(no|number|#)/i.test(c))) {
          continue;
        }
        for (const c of joined) {
          const dm = c.match(/\d{1,2}[./-]\d{1,2}[./-]\d{4}/);
          if (dm && parseDate(dm[0]) != null) {
            invoiceLcDate = dm[0];
            break;
          }
        }
        if (invoiceLcDate) break;
      }
      if (invoiceLcDate) break;
    }
    const a = parseDate(plLcDate);
    const b = parseDate(invoiceLcDate);
    if (a != null && b != null && a !== b) {
      docErrors.push(
        `L/C date mismatch: the packing list shows L/C date ${plLcDate} but the invoice shows ${invoiceLcDate} — the packing-list L/C date looks stale.`,
      );
    }
  }
  // Leftover sheets: a detail sheet belonging to another PO, and
  // scratch "Sheet1"-style sheets that still hold figures.
  for (const c of leftoverCandidates) {
    docErrors.push(
      `Leftover sheet: "${c.name}" is a packing list for order ${c.poDisplay ?? "another PO"}, not PO ${referencePoDisplay} — remove it or confirm it belongs with this shipment.`,
    );
  }
  for (const [name, sAoa] of sheets) {
    if (!/^sheet\d*$/i.test(name.trim())) continue;
    let nonEmpty = 0;
    for (const row of sAoa) {
      for (const cell of row) {
        if ((cell ?? "").trim() !== "") nonEmpty++;
      }
    }
    if (nonEmpty >= 3) {
      docErrors.push(
        `Leftover sheet: "${name}" still holds unrelated figures — it looks like a scratch sheet; remove it before sending the file.`,
      );
    }
  }

  const docCheckNote =
    incomplete.length > 0 ? `${incomplete.join("; ")}.` : null;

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
      grand?.cartons != null
        ? String(grand.cartons)
        : cartonsKnown
          ? String(detailCartons)
          : statedCartons != null
            ? String(statedCartons)
            : null,
    cbm:
      meas.statedTotal != null
        ? meas.statedTotal.toFixed(2)
        : statedCbm != null
          ? statedCbm.toFixed(2)
          : null,
    netWeight:
      grand?.net != null
        ? String(grand.net)
        : netScan.value != null && !netScan.isError
          ? netScan.value.replace(/,/g, "")
          : null,
    grossWeight:
      grand?.gross != null
        ? String(grand.gross)
        : grossScan.value != null && !grossScan.isError
          ? grossScan.value.replace(/,/g, "")
          : null,
  };
  const poScan = scanHeaderField(
    aoa,
    /\border\s*(no|num|number|#)/i,
    lay.headerRow,
  );
  const orderScan = scanHeaderField(
    aoa,
    /order\s*(qty|quantity)/i,
    lay.headerRow,
  );
  const poFallback = labelValue(aoa, /\bpo\s*(no|num|number|#)/i);
  const orderFallback = labelValue(aoa, /order\s*(qty|quantity)/i);

  const warnings: string[] = [];
  if (multiSheetNote) warnings.push(multiSheetNote);
  for (const e of docErrors) {
    warnings.push(`Packing list file needs correction: ${e}`);
  }
  if (docCheckNote) {
    warnings.push(`Document check incomplete: ${docCheckNote}`);
  }
  for (const l of lines) {
    if (!l.ok) warnings.push(`Detail check: ${l.text}`);
  }

  const summaryText = [
    `Sheet read: ${packingName}.`,
    ...lines.map((l) => `${l.ok ? "PASS" : "PROBLEM"}: ${l.text}`),
    ...(multiSheetNote ? [multiSheetNote] : []),
    ...docErrors.map((e) => `Document error: ${e}`),
    ...(docCheckNote
      ? [`Document check incomplete: ${docCheckNote}`]
      : docErrors.length === 0
        ? ["Document scan: no errors found."]
        : []),
  ].join("\n");

  // The factory-correctable list in Draft A: document errors, failed
  // detail checks (duplicate carton numbers, missing counts, …) and —
  // when the document scan could not be completed — a request to
  // confirm the invoice / EXP / L/C details. The closing sentence of an
  // incomplete document check is never dropped.
  const correctionItems: string[] = [
    ...docErrors,
    ...lines
      .filter((l) => !l.ok)
      .map((l) => `${l.label}: ${l.text}`),
    ...(multiSheetNote ? [multiSheetNote] : []),
    ...(docCheckNote
      ? [
          `Document check incomplete: ${docCheckNote} The file was not confirmed clean — please confirm the invoice, EXP and L/C details for this shipment.`,
        ]
      : []),
  ];
  const correctionParagraph =
    correctionItems.length > 0
      ? [
          "Also, please correct the following in the packing list file and resend it:",
          ...correctionItems.map((e) => `- ${e}`),
        ].join("\n")
      : null;

  // Parser diagnostics for the confirm dialog: the header row and the
  // columns this parse actually used, the detail rows read, and how
  // many of them carry numeric CTN NO from/to values.
  const numericRangeRows = allRows.filter(
    (r) =>
      r.cartons != null && r.cartons > 0 && r.fileFrom != null && r.fileTo != null,
  ).length;
  const debug: ParserDebug = {
    headerRow: lay.headerRow + 1,
    fromCol: colLetter(lay.fromCol),
    toCol: colLetter(lay.toCol),
    qtyCol: colLetter(lay.cartonQtyCol),
    detailRows: parsed.rowCount,
    numericRangeRows,
    text: "",
  };
  debug.text = `Parser: header row ${debug.headerRow} · range cols ${debug.fromCol}/${debug.toCol} · qty col ${debug.qtyCol} · detail rows ${debug.detailRows} · rows with numeric C/E ${debug.numericRangeRows}`;

  return {
    recognised: true,
    lines,
    sheetName: packingName,
    styleSheets,
    uncheckedSheets,
    multiSheetNote,
    docErrors,
    docCheckNote,
    warnings,
    figures,
    poNumber:
      poScan.value != null
        ? poScan.value.trim()
        : poFallback.found && poFallback.value != null && !poFallback.isError
          ? poFallback.value.trim()
          : null,
    orderQty:
      orderScan.value != null
        ? orderScan.value.replace(/,/g, "")
        : orderFallback.value != null && !orderFallback.isError
          ? orderFallback.value.replace(/,/g, "")
          : null,
    summaryText,
    layout: lay,
    correctionParagraph,
    debug,
  };
}

// ---------------------------------------------------------------------------
// Version 4: multi-style workbook check + document scan v2
// ---------------------------------------------------------------------------
// Every packing-list style sheet in the workbook is detected by its
// header labels (COLOUR / CTN NO / CTN QTY + size columns) and checked
// with the same single-sheet engine (readDetailFile with a target
// sheet), so a multi-style file is checked style by style instead of
// only its first sheet. The document scan v2 runs across every sheet:
// cross-sheet Invoice / EXP / L/C consistency, invoice-vs-PL
// quantities, and the VGM gross weight against the PL gross weight.
// Nothing is guessed: a packing-list-like sheet whose rows cannot be
// read is named as unreadable.

export interface StyleCheckResult {
  sheetName: string;
  styleName: string;
  result: DetailResult;
  orderQty: number | null;
  previousQty: number | null;
  seaQty: number | null;
  airQty: number;
  cartons: number | null;
  cbm: number | null;
  netWeight: number | null;
  grossWeight: number | null;
}

export interface MultiStyleResult {
  styles: StyleCheckResult[];
  unreadableSheets: string[];
  allSheetNames: string[];
  docErrors: string[];
  docCheckNote: string | null;
  totals: {
    orderQty: number | null;
    seaQty: number | null;
    airQty: number;
    cartons: number | null;
    cbm: number | null;
    netWeight: number | null;
    grossWeight: number | null;
  };
  debugText: string;
  summaryText: string;
  correctionParagraph: string | null;
  vgmGross: number | null;
  invoiceQty: number | null;
}

function poFromSheetNameLocal(n: string): string | null {
  const m = n.match(/\d{4}\s*-\s*\d+/);
  return m ? m[0].replace(/\s+/g, "") : null;
}

function numFromText(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = s.replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

function round2(v: number): number {
  // Epsilon-aware: a stored sum like 12978.315 must round to
  // 12978.32, not down to 12978.31 through binary floating point.
  return Math.round((v + 1e-9) * 100) / 100;
}

function sumNullable(vals: (number | null)[]): number | null {
  let s: number | null = null;
  for (const v of vals) if (v != null) s = (s ?? 0) + v;
  return s;
}

export async function readMultiStyleFile(
  file: File,
  current: DetailCheckInput,
  savedLayout: FactoryLayout | null,
): Promise<MultiStyleResult> {
  const XLSX = (await import("xlsx")) as typeof import("xlsx");
  const wb = XLSX.read(await file.arrayBuffer());
  const grids = new Map<string, string[][]>();
  for (const name of wb.SheetNames) {
    const sheet = wb.Sheets[name];
    if (!sheet) continue;
    grids.set(name, sheetToGrid(XLSX, sheet));
  }

  // Candidate style sheets: a recognisable detail header whose rows
  // actually add up to at least one detail row.
  const candidates: string[] = [];
  const unreadableSheets: string[] = [];
  for (const name of wb.SheetNames) {
    if (isNonPackingSheet(name)) continue;
    if (/vgm|bank|exchange|forward/i.test(name)) continue;
    const grid = grids.get(name);
    if (!grid) continue;
    const lay = detectLayout(grid, name);
    if (lay && (lay.cartonQtyCol >= 0 || lay.fromCol >= 0)) {
      const parsed = parseDetailRows(grid, normalizeLayout(lay));
      if (parsed.rowCount > 0) {
        candidates.push(name);
        continue;
      }
    }
    // Packing-list-like but unreadable: it mentions COLOUR / CTN NO
    // yet no rows could be read. Named, never silently skipped.
    const flat = grid
      .slice(0, 40)
      .flat()
      .join(" ")
      .toUpperCase();
    if (flat.includes("COLOUR") && flat.includes("CTN")) {
      unreadableSheets.push(name);
    }
  }

  // Reference PO: the PO most candidate sheets agree on (or the PO
  // typed in the order details). A candidate sheet whose own header
  // states a different PO is a leftover sheet from another order —
  // it is NOT a style of this shipment and is never summed in.
  const poOfSheet = (name: string): string | null => {
    const grid = grids.get(name);
    if (!grid) return null;
    const lay = detectLayout(grid, name);
    const scan = scanHeaderField(
      grid,
      /\border\s*(no|num|number|#)/i,
      lay ? lay.headerRow : 30,
    );
    const raw = scan.value ?? poFromSheetNameLocal(name);
    return raw ? raw.replace(/\s+/g, "").toUpperCase() : null;
  };
  const poVotes = new Map<string, number>();
  for (const name of candidates) {
    const po = poOfSheet(name);
    if (po) poVotes.set(po, (poVotes.get(po) ?? 0) + 1);
  }
  let referencePo: string | null = current.poNumber
    ? current.poNumber.replace(/\s+/g, "").toUpperCase()
    : null;
  if (!referencePo) {
    let best = 0;
    for (const [po, n] of poVotes) {
      if (n > best) {
        best = n;
        referencePo = po;
      }
    }
  }
  const styleCandidates = candidates.filter((name) => {
    const po = poOfSheet(name);
    return po == null || referencePo == null || po === referencePo;
  });

  const styles: StyleCheckResult[] = [];
  for (const name of styleCandidates) {
    const result = await readDetailFile(file, current, savedLayout, name);
    if (!result.recognised) {
      unreadableSheets.push(name);
      continue;
    }
    const grid = grids.get(name) ?? [];
    const styleScan = scanHeaderField(
      grid,
      /style\s*(no|name|code)/i,
      result.debug ? result.debug.headerRow : 30,
    );
    const styleName =
      (styleScan.value ?? "").trim().replace(/\s*\+$/, "") ||
      name.replace(/^\d{4}\s*-\s*\d+\s*/, "").trim() ||
      name;
    const prevScan = labelValue(grid, /previous\s*ship/i);
    const airScan = labelValue(grid, /air\s*qty/i);
    styles.push({
      sheetName: name,
      styleName,
      result,
      orderQty: numFromText(result.orderQty),
      previousQty: numFromText(prevScan.value),
      seaQty: numFromText(result.figures.shipQty),
      airQty: numFromText(airScan.value) ?? 0,
      cartons: numFromText(result.figures.cartons),
      cbm: numFromText(result.figures.cbm),
      netWeight: numFromText(result.figures.netWeight),
      grossWeight: numFromText(result.figures.grossWeight),
    });
  }

  // ----- document scan v2 -------------------------------------------------
  const docErrors: string[] = [];
  const seenDoc = new Set<string>();
  const pushDoc = (e: string) => {
    if (!seenDoc.has(e)) {
      seenDoc.add(e);
      docErrors.push(e);
    }
  };
  const first = styles[0]?.result ?? null;
  if (first) {
    for (const e of first.docErrors) pushDoc(e);
  }
  const docCheckNote = first?.docCheckNote ?? null;

  // Cross-sheet consistency of Invoice No/Date, EXP No/Date, L/C
  // No/Date across the Invoice sheet, the style sheets and SUMMARY.
  const fieldSheets: { name: string; grid: string[][] }[] = [];
  for (const [name, grid] of grids) {
    if (
      /invoice|summary/i.test(name) ||
      styles.some((s) => s.sheetName === name)
    ) {
      fieldSheets.push({ name, grid });
    }
  }
  const normVal = (s: string): string =>
    s.trim().toUpperCase().replace(/\s+/g, " ").replace(/-/g, "/");
  const dateVal = (s: string): number | null => {
    const m = s.trim().match(/(\d{1,2})[./-](\d{1,2})[./-](\d{4})/);
    if (!m || !m[1] || !m[2] || !m[3]) return null;
    return Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
  };
  for (const f of HEADER_FIELDS) {
    // The invoice-number and L/C-date comparisons already run in the
    // single-sheet scan with their own exact wording; do not duplicate
    // them here.
    if (f.key === "invoiceNo" && docErrors.some((e) => e.startsWith("Invoice sheet shows"))) continue;
    if (f.key === "lcDate" && docErrors.some((e) => e.startsWith("L/C date mismatch"))) continue;
    const found = new Map<string, { display: string; sheet: string }>();
    for (const { name, grid } of fieldSheets) {
      const scan = scanHeaderField(grid, f.re, 45);
      const v = scan.value ?? labelValue(grid, f.re).value;
      if (!v || errorCode(v)) continue;
      const key =
        f.key.toLowerCase().includes("date")
          ? String(dateVal(v) ?? normVal(v))
          : normVal(v);
      if (!found.has(key)) found.set(key, { display: v.trim(), sheet: name });
    }
    if (found.size > 1) {
      const parts = [...found.values()].map(
        (x) => `${x.display} (${x.sheet.trim()})`,
      );
      pushDoc(
        `${f.label} does not agree across the file: ${parts.join(" vs ")} — check which is correct.`,
      );
    }
  }

  // VGM gross weight vs the packing-list gross weight.
  let vgmGross: number | null = null;
  for (const [name, grid] of grids) {
    if (!/vgm/i.test(name)) continue;
    for (const row of grid) {
      const joined = row.map((c) => (c ?? "").trim());
      if (!joined.some((c) => /in kilograms/i.test(c))) continue;
      const nums = joined
        .map((c) => parseCellNum(c))
        .filter((v): v is number => v != null);
      if (nums.length > 0) vgmGross = Math.max(...nums);
    }
  }
  const totalGross = sumNullable(styles.map((s) => s.grossWeight));
  if (vgmGross != null && totalGross != null && Math.abs(vgmGross - totalGross) > 0.5) {
    pushDoc(
      `VGM gross weight ${fmtVal(vgmGross, 2)} kg does not match the packing list gross weight ${fmtVal(totalGross, 2)} kg (difference ${fmtDiff(vgmGross - totalGross, 2)} kg).`,
    );
  }

  // Invoice quantities vs packing-list quantities (sea totals).
  let invoiceQty: number | null = null;
  for (const [name, grid] of grids) {
    if (!/invoice/i.test(name)) continue;
    const q = labelValue(grid, /total\s*quantity/i);
    invoiceQty = numFromText(q.value);
    if (invoiceQty == null) {
      for (const row of grid) {
        const joined = row.map((c) => (c ?? "").trim());
        if (!joined.some((c) => /^total:?$/i.test(c))) continue;
        const pcsCell = joined.find((c) => /pcs/i.test(c) && /\d/.test(c));
        if (pcsCell) invoiceQty = numFromText(pcsCell);
        if (invoiceQty != null) break;
      }
    }
    if (invoiceQty != null) break;
  }
  const totalSea = sumNullable(styles.map((s) => s.seaQty));
  if (invoiceQty != null && totalSea != null && invoiceQty !== totalSea) {
    pushDoc(
      `Invoice quantity ${fmtVal(invoiceQty, 0)} pcs does not match the packing list total ${fmtVal(totalSea, 0)} pcs (difference ${fmtDiff(invoiceQty - totalSea, 0)} pcs).`,
    );
  }

  // The invoice sheet's own stated totals (total CBM / net / gross)
  // are the file's stated shipment totals: when they agree with the
  // summed style figures within rounding (0.05), they win, so a
  // per-style rounding difference never moves the shipment total.
  let invoiceCbm: number | null = null;
  let invoiceNet: number | null = null;
  let invoiceGross: number | null = null;
  for (const [name, grid] of grids) {
    if (!/invoice/i.test(name)) continue;
    if (invoiceCbm == null) {
      invoiceCbm = numFromText(labelValue(grid, /total\s*dimension/i).value);
    }
    if (invoiceNet == null) {
      invoiceNet = numFromText(labelValue(grid, /total\s*net\s*weight/i).value);
    }
    if (invoiceGross == null) {
      invoiceGross = numFromText(
        labelValue(grid, /total\s*(grs|gross)\s*weight/i).value,
      );
    }
  }
  const preferInvoice = (
    summed: number | null,
    stated: number | null,
  ): number | null => {
    if (summed == null) return stated == null ? null : round2(stated);
    if (stated != null && Math.abs(stated - summed) <= 0.05) {
      return round2(stated);
    }
    return round2(summed);
  };
  const totals = {
    orderQty: sumNullable(styles.map((s) => s.orderQty)),
    seaQty: totalSea,
    airQty: styles.reduce((a, s) => a + s.airQty, 0),
    cartons: sumNullable(styles.map((s) => s.cartons)),
    cbm: preferInvoice(sumNullable(styles.map((s) => s.cbm)), invoiceCbm),
    netWeight: preferInvoice(
      sumNullable(styles.map((s) => s.netWeight)),
      invoiceNet,
    ),
    grossWeight: preferInvoice(
      sumNullable(styles.map((s) => s.grossWeight)),
      invoiceGross,
    ),
  };

  const debugText = styles
    .map((s) => `${s.styleName}: ${s.result.debug?.text ?? "Parser: no debug"}`)
    .join(" · ");

  const summaryLines: string[] = [];
  for (const s of styles) {
    summaryLines.push(
      `Style ${s.styleName} (sheet ${s.sheetName}): ${fmtVal(s.cartons, 0)} cartons / ${fmtVal(s.seaQty, 0)} pcs${s.airQty > 0 ? ` + ${fmtVal(s.airQty, 0)} air` : ""}, CBM ${fmtVal(s.cbm, 2)}, net ${fmtVal(s.netWeight, 2)} kg, gross ${fmtVal(s.grossWeight, 2)} kg.`,
    );
    for (const l of s.result.lines) {
      summaryLines.push(`${l.ok ? "PASS" : "PROBLEM"}: [${s.styleName}] ${l.text}`);
    }
  }
  if (styles.length > 1) {
    summaryLines.push(
      `TOTAL (${styles.length} styles): ${fmtVal(totals.cartons, 0)} cartons / ${fmtVal(totals.seaQty, 0)} pcs sea${totals.airQty > 0 ? ` + ${fmtVal(totals.airQty, 0)} air` : ""}, CBM ${fmtVal(totals.cbm, 2)}, net ${fmtVal(totals.netWeight, 2)} kg, gross ${fmtVal(totals.grossWeight, 2)} kg.`,
    );
  }
  if (vgmGross != null && totalGross != null) {
    summaryLines.push(
      Math.abs(vgmGross - totalGross) <= 0.5
        ? `PASS: VGM gross weight ${fmtVal(vgmGross, 2)} kg — matches the packing list gross weight ${fmtVal(totalGross, 2)} kg.`
        : `PROBLEM: VGM gross weight ${fmtVal(vgmGross, 2)} kg does not match the packing list gross weight ${fmtVal(totalGross, 2)} kg.`,
    );
  }
  for (const name of unreadableSheets) {
    summaryLines.push(
      `PROBLEM: Style sheet "${name}" could not be read — it is NOT checked.`,
    );
  }
  for (const e of docErrors) summaryLines.push(`Document error: ${e}`);
  if (docCheckNote) {
    summaryLines.push(`Document check incomplete: ${docCheckNote}`);
  } else if (docErrors.length === 0 && styles.length > 0) {
    summaryLines.push("Document scan: no errors found.");
  }

  const correctionItems: string[] = [
    ...docErrors,
    ...styles.flatMap((s) =>
      s.result.lines
        .filter((l) => !l.ok)
        .map((l) => `${s.styleName} — ${l.label}: ${l.text}`),
    ),
    ...unreadableSheets.map(
      (n) => `Style sheet "${n}" could not be read — please resend a readable packing list for it.`,
    ),
    ...(docCheckNote
      ? [
          `Document check incomplete: ${docCheckNote} The file was not confirmed clean — please confirm the invoice, EXP and L/C details for this shipment.`,
        ]
      : []),
  ];
  const correctionParagraph =
    correctionItems.length > 0
      ? [
          "Also, please correct the following in the packing list file and resend it:",
          ...correctionItems.map((e) => `- ${e}`),
        ].join("\n")
      : null;

  return {
    styles,
    unreadableSheets,
    allSheetNames: wb.SheetNames,
    docErrors,
    docCheckNote,
    totals,
    debugText,
    summaryText: summaryLines.join("\n"),
    correctionParagraph,
    vgmGross,
    invoiceQty,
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
