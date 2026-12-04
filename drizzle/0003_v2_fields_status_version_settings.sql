ALTER TABLE checks ADD COLUMN buyer TEXT NOT NULL DEFAULT 'Payperwear';
--> statement-breakpoint
ALTER TABLE checks ADD COLUMN style TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE checks ADD COLUMN invoice_no TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE checks ADD COLUMN container TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE checks ADD COLUMN shipment_mode TEXT NOT NULL DEFAULT 'Sea';
--> statement-breakpoint
ALTER TABLE checks ADD COLUMN cut_off_date TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE checks ADD COLUMN tolerance_pct REAL NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE checks ADD COLUMN status TEXT NOT NULL DEFAULT 'checked';
--> statement-breakpoint
ALTER TABLE checks ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
