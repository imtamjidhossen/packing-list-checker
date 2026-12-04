# Packing List Checker

A web app for garment-export quality work in Bangladesh. It compares **Dummy / Booking figures** against **Final packing list figures** for buyer Payperwear, so booking mistakes are caught before shipment handover.

## What it does

- Manual entry, Excel/CSV upload, and paste-from-email/WhatsApp — always with a confirm screen; no figure is ever guessed
- Live comparison table (Figure | Dummy | Final | Difference), Difference = Final − Dummy
- Sanity checks (net weight per piece, gross/CBM/pieces per carton) with "Possible typing mistake" warnings
- Detail-row checker for factory packing-list Excel files: detail sums, carton ranges, size totals, CBM recomputed from L×W×H, and a document-error scan (#REF!, blank header fields, invoice mismatches)
- Smarter verdicts with order-excess tolerance % per buyer: OK to proceed / Within tolerance / Amend booking before handover / Hold / Incomplete
- Container fit check, booking cut-off countdown, and Chase badges for History entries waiting too long
- Two copy-only email drafts (factory merchandiser + Payperwear booking approval) and a WhatsApp summary — the app never sends anything automatically
- PDF and .txt reports, History with search/filter/status/Excel export, duplicate-safe saving
- English labels with Bangla underneath; Light / Dark / System themes; mobile-first

## Tech

React + TypeScript client, TypeScript server actions, Drizzle ORM with SQLite, PDF/Excel generated in the browser (jsPDF / SheetJS).

## Note

This repository holds the Version 3 source code of the Packing List Checker Space. The live app's database (saved checks, signature, settings) is **not** included — it stays in the app, not in Git.
