ALTER TABLE checks ADD COLUMN detail_summary TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE checks ADD COLUMN container_type TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE checks ADD COLUMN container_count REAL;
--> statement-breakpoint
ALTER TABLE checks ADD COLUMN status_changed_at INTEGER;
--> statement-breakpoint
CREATE TABLE factory_layouts (
  factory TEXT PRIMARY KEY,
  layout_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
