# Changelog

A plain-English record of what changed in each version of Packing List
Checker, newest first.

## Unreleased — December 2026

- Generic starting point (Build 2026-12-16 · v5.2): a fresh visitor now
  opens on a blank check instead of a pre-filled example shipment; the
  "Load sample data" button uses clearly generic example details; new
  checks take the buyer, buyer contact and factory from Settings, with
  new "Buyer contact name" and "Default factory" settings; an old
  auto-saved example draft is recognised and cleared to blank. History,
  signature and settings are preserved.
- Small fixes (Build 2026-12-05 · v5.1): the paste box now understands
  bare "Net:" and "Gross:" labels; a compact sticky verdict bar appears
  on desktop when the verdict card scrolls away; a buyer's saved
  tolerance now shows immediately on new, sample and reopened checks;
  batch checking no longer fails because of the open check's state;
  per-style CBM is recomputed from each sheet's own measurement block;
  upload confirm dialogs open with a "Check these numbers" strip;
  History explains the browser-storage backup flow; phone Step 1 was
  compacted so the form starts in the first screen.
- Final polish (Build 2026-12-05 · v5 polish): Hold-safe drafts (a held
  shipment's letters never promise handover), air shipments worded as
  air with their own freight section, cut-off Holds with Chase badges
  and chase drafts, one ranked warnings list with deduplicated verdict
  reasons, inspection Holds with a recorded hand-over override, strict
  input validation, the same parser in batch checks, deterministic
  totals, a stronger paste parser, a full Settings control panel
  (letterhead, defaults, chase timing, sanity threshold, layout
  manager, backup reminders, large text, Bangla toggle, PDF options,
  Cc hints), and phone/desktop/accessibility polish throughout.
- Verdict priority fix (Build 2026-12-05 · v4.1 verdict): document
  errors alongside changed figures now give "Amend booking before
  handover" with "Corrected file required" instead of Hold, and a
  typed summary-only check takes its verdict from the summary figures
  with a prominent "Detail check not run — summary figures only"
  warning (never green). Detail problems, short shipments and
  incomplete documents still Hold.
- Version 4 — multi-style (Build 2026-12-05 · v4 multi-style): every
  style sheet in a workbook is now checked (Mahdeen 6 styles, RKG 8
  styles), with per-style figures, previous-shipment quantities and
  balances worked out by the app; document scan v2 compares invoice,
  EXP and L/C details across sheets, compares VGM weights and flags
  leftover sheets and outside-file formula links; the booking figures
  can also come from an uploaded workbook, compared style by style;
  container groups, air shipments (volumetric weight), inspection
  fields, full backup export/import, a duplicate-invoice warning,
  "changed since last version" lines, and batch checking of up to
  five files.
- Build 2026-12-05 · ranges v7: the app now shows a build stamp in the
  footer and a "Parser:" debug line in every confirm dialog. Fixed the
  last "carton ranges could not be read" cause — layouts saved by older
  builds could be missing the range columns; layouts are now versioned,
  old ones are re-detected from the file and re-saved, and ranges are
  always worked out from the uploaded file itself.
- Complete visual redesign: a calmer professional look (light grey
  background, white cards, navy and teal), a sidebar on desktop with a
  dashboard showing real statistics from saved checks, History renamed
  "My checks", Settings on its own screen, and proper empty states.
  No calculation, check, draft or saved data changed.
- Fixed carton ranges reading "could not be read" on the Ibrahim and
  Mahdeen factory files: the file reader was trusting each cell's
  formatted text, which can be unreadable for formula cells in a
  browser; it now repairs those cells from the values stored inside
  the file, so the stated carton numbers are always read.
- Ibrahim carton ranges now list every range exactly as the file
  states it (SMOKE 1–10, 11–53, 53–109, …) with the duplicate and
  span-mismatch flags, the Sizes group shows each size's two numbers
  side by side, and starting a new check or loading the sample now
  clears the previous file's scan completely, so flags can never leak
  from one shipment into the next.
- Rewrote the RKG detail-row summing to follow the sheet exactly:
  repeated header rows are all recognised, blank rows never stop the
  scan, and the Sound sheet now adds up from its own detail rows
  (22 rows, 84 cartons, 8,400 pcs). Carton ranges are built only from
  the numbers the file states, so invented "missing carton" messages
  are gone.
- Taught the parser the RKG header that has no "CTN QTY" label: the
  carton column is now found as the column just left of the first size
  column and confirmed against the rows, all colour blocks are summed
  (Sound sheet: 84 cartons / 8,400 pcs), and the balance sentence is
  shown whenever styles are unchecked, even if figures are missing.
- Fixed the RKG factory layout in the standalone public version: sheets
  with several colour blocks are now summed in full (the Sound sheet reads
  84 cartons / 8,400 pcs, not just its first block), carton ranges are
  checked against the numbers the file itself states, a verdict can never
  be built on partial figures, Hold always outranks Incomplete, the
  balance line is only shown when the whole shipment was checked, factory
  layouts are saved only when a file parses cleanly, all buttons are at
  least 44px tall, and the sample data now includes the invoice number.
- Applied thirteen fixes from shadow tests on real factory files: detail
  totals are always summed and shown, the verdict can never say OK when a
  check failed or was skipped, short shipments show the balance still owed,
  multi-style files warn about unchecked sheets instead of staying silent,
  uploads highlight every changed field and never overwrite the typed order
  quantity, the phone screens were redesigned for one-thumb use, and the
  document scan now checks across sheets (wrong PO headers, stale L/C
  dates, external-link formulas, leftover sheets).
- Approved a new warm design (soft violet accent) and a workbench layout:
  two columns on desktop, a step-by-step wizard on phones, History as its
  own view.
- Fixed the detail checker for real factory files: broken `#REF!` cells are
  no longer dropped while reading, so header and summary errors are listed.
- Connected this GitHub repository to the Vercel project
  "packing-list-checker", so pushes now create Vercel deployments
  automatically.

## Version 3 — 4 December 2026

- Added a detail-row checker for factory packing-list Excel files: it checks
  the carton and piece totals, carton number ranges, size totals, and CBM,
  and it lists document mistakes such as `#REF!` errors and a wrong invoice
  number on the Invoice sheet.
- Added a container fit check, a booking cut-off countdown, and "Chase"
  reminders for checks that have been waiting too long.
- Added a Light / Dark / System theme choice and a clearer layout for
  phones, tablets, and computers.
- The app now remembers each factory's file layout, and tolerance can be
  saved per buyer.

## Version 2 — 4 December 2026

- Added Excel/CSV upload and a paste box, both with a confirm screen before
  any figure is used.
- Added sanity checks that warn about a possible typing mistake, and smarter
  verdicts with a tolerance setting for excess quantity.
- Added two email drafts (one for the factory, one for the buyer), a
  WhatsApp summary, a PDF report, and History with search, filters, status,
  and Excel export.
- Fixed the save button getting stuck when the same PO was saved twice —
  the app now asks whether to update the old check or save a new version.

## Version 1 — 4 December 2026

- First working version: type the Dummy/Booking figures and the Final
  packing list figures, see the differences in a clear table, get a verdict
  ("OK to proceed" or "Amend booking before handover"), copy a ready-made
  email draft, and save the check in History.
