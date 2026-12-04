DROP TABLE entries;
--> statement-breakpoint
CREATE TABLE checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  po_number TEXT NOT NULL,
  factory TEXT NOT NULL,
  order_qty REAL,
  dummy_ship_qty REAL,
  dummy_cartons REAL,
  dummy_cbm REAL,
  dummy_net_weight REAL,
  dummy_gross_weight REAL,
  final_ship_qty REAL,
  final_cartons REAL,
  final_cbm REAL,
  final_net_weight REAL,
  final_gross_weight REAL,
  verdict TEXT NOT NULL,
  reasons TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
