# Changelog

A plain-English record of what changed in each version of Packing List
Checker, newest first.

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
