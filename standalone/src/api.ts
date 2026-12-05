// Standalone build data layer.
//
// The Space version of this app stores its data through the Muse Space
// runtime. This standalone build keeps the exact same action names and
// response shapes, but stores everything in the visitor's own browser
// (localStorage), so the app can run on any static host such as Vercel.
// Each visitor sees only their own checks and settings.

export type Verdict = "ok" | "tolerance" | "amend" | "hold" | "incomplete";
export type CheckStatus =
  | "checked"
  | "sent_factory"
  | "buyer_approved"
  | "booking_amended"
  | "inspection_done"
  | "handed_over";
export type InspectionResult = "not_yet" | "pass" | "fail" | "re_inspection";

export interface CheckInput {
  poNumber: string;
  factory: string;
  buyer: string;
  style: string;
  invoiceNo: string;
  container: string;
  shipmentMode: string;
  cutOffDate: string;
  tolerancePct: number;
  orderQty: number | null;
  dummyShipQty: number | null;
  dummyCartons: number | null;
  dummyCbm: number | null;
  dummyNetWeight: number | null;
  dummyGrossWeight: number | null;
  finalShipQty: number | null;
  finalCartons: number | null;
  finalCbm: number | null;
  finalNetWeight: number | null;
  finalGrossWeight: number | null;
  verdict: Verdict;
  reasons: string[];
  detailSummary: string;
  containerType: string;
  containerCount: number | null;
  previousQty: number | null;
  airQty: number | null;
  containerGroup: string;
  inspectionDate: string;
  inspectionResult: InspectionResult;
  styleBreakdown: string;
}

export interface StoredCheck extends CheckInput {
  id: number;
  status: CheckStatus;
  version: number;
  createdAt: string;
  statusChangedAt: string | null;
}

interface LayoutRow {
  factory: string;
  layoutJson: string;
  updatedAt: string;
}

const CHECKS_KEY = "plc:checks";
const SETTINGS_KEY = "plc:settings";
const LAYOUTS_KEY = "plc:layouts";
const NEXT_ID_KEY = "plc:nextId";

function read<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or unavailable (private mode): the app keeps working
    // for this session; saving simply will not persist.
  }
}

function loadChecks(): StoredCheck[] {
  return read<StoredCheck[]>(CHECKS_KEY, []);
}

function saveChecks(checks: StoredCheck[]): void {
  write(CHECKS_KEY, checks);
}

function nextId(): number {
  const id = read<number>(NEXT_ID_KEY, 1);
  write(NEXT_ID_KEY, id + 1);
  return id;
}

function loadSettings(): Record<string, string> {
  return read<Record<string, string>>(SETTINGS_KEY, {});
}

function saveSetting(key: string, value: string): void {
  const settings = loadSettings();
  settings[key] = value;
  write(SETTINGS_KEY, settings);
}

export const api = {
  async saveCheck(args: CheckInput): Promise<{ id: number }> {
    const checks = loadChecks();
    const id = nextId();
    checks.push({
      ...args,
      id,
      status: "checked",
      version: 1,
      createdAt: new Date().toISOString(),
      statusChangedAt: null,
    });
    saveChecks(checks);
    return { id };
  },

  async updateCheck(
    args: CheckInput & { id: number },
  ): Promise<{ id: number }> {
    const checks = loadChecks();
    const idx = checks.findIndex((c) => c.id === args.id);
    if (idx === -1) throw new Error("That saved check no longer exists.");
    const existing = checks[idx];
    checks[idx] = {
      ...existing,
      ...args,
      version: existing.version + 1,
    };
    saveChecks(checks);
    return { id: args.id };
  },

  async findByPo(args: { poNumber: string }): Promise<{
    matches: {
      id: number;
      factory: string;
      version: number;
      createdAt: string;
    }[];
  }> {
    const matches = loadChecks()
      .filter((c) => c.poNumber === args.poNumber)
      .sort((a, b) => b.id - a.id)
      .slice(0, 20)
      .map((c) => ({
        id: c.id,
        factory: c.factory,
        version: c.version,
        createdAt: c.createdAt,
      }));
    return { matches };
  },

  async listChecks(args: { limit?: number }): Promise<{
    checks: {
      id: number;
      poNumber: string;
      factory: string;
      invoiceNo: string;
      verdict: Verdict;
      status: CheckStatus;
      version: number;
      cutOffDate: string;
      containerGroup: string;
      inspectionDate: string;
      inspectionResult: InspectionResult;
      orderQty: number | null;
      finalShipQty: number | null;
      finalCartons: number | null;
      finalCbm: number | null;
      finalNetWeight: number | null;
      finalGrossWeight: number | null;
      statusChangedAt: string | null;
      createdAt: string;
    }[];
  }> {
    const limit = args?.limit ?? 100;
    const checks = loadChecks()
      .slice()
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
      .map((c) => ({
        id: c.id,
        poNumber: c.poNumber,
        factory: c.factory,
        invoiceNo: c.invoiceNo,
        verdict: c.verdict,
        status: c.status,
        version: c.version,
        cutOffDate: c.cutOffDate,
        containerGroup: c.containerGroup ?? "",
        inspectionDate: c.inspectionDate ?? "",
        inspectionResult: c.inspectionResult ?? "not_yet",
        orderQty: c.orderQty,
        finalShipQty: c.finalShipQty,
        finalCartons: c.finalCartons,
        finalCbm: c.finalCbm,
        finalNetWeight: c.finalNetWeight,
        finalGrossWeight: c.finalGrossWeight,
        statusChangedAt: c.statusChangedAt,
        createdAt: c.createdAt,
      }));
    return { checks };
  },

  async getCheck(args: { id: number }): Promise<{ check: StoredCheck | null }> {
    const check = loadChecks().find((c) => c.id === args.id) ?? null;
    return { check };
  },

  async setCheckStatus(args: {
    id: number;
    status: CheckStatus;
  }): Promise<{ ok: true }> {
    const checks = loadChecks();
    const check = checks.find((c) => c.id === args.id);
    if (check) {
      check.status = args.status;
      check.statusChangedAt = new Date().toISOString();
      saveChecks(checks);
    }
    return { ok: true };
  },

  async deleteCheck(args: { id: number }): Promise<{ ok: true }> {
    saveChecks(loadChecks().filter((c) => c.id !== args.id));
    return { ok: true };
  },

  async getSignature(_args?: Record<string, never>): Promise<{ signature: string }> {
    return { signature: loadSettings()["signature"] ?? "" };
  },

  async saveSignature(args: { signature: string }): Promise<{ ok: true }> {
    saveSetting("signature", args.signature);
    return { ok: true };
  },

  async getAppSettings(_args?: Record<string, never>): Promise<{
    containerCapacity: string;
    buyerTolerances: string;
  }> {
    const settings = loadSettings();
    return {
      containerCapacity: settings["container_capacity"] ?? "",
      buyerTolerances: settings["buyer_tolerances"] ?? "",
    };
  },

  async saveContainerCapacity(args: { json: string }): Promise<{ ok: true }> {
    saveSetting("container_capacity", args.json);
    return { ok: true };
  },

  async saveBuyerTolerance(args: {
    buyer: string;
    tolerancePct: number;
  }): Promise<{ ok: true }> {
    let map: Record<string, number> = {};
    try {
      const parsed: unknown = JSON.parse(
        loadSettings()["buyer_tolerances"] ?? "{}",
      );
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        map = parsed as Record<string, number>;
      }
    } catch {
      map = {};
    }
    map[args.buyer] = args.tolerancePct;
    saveSetting("buyer_tolerances", JSON.stringify(map));
    return { ok: true };
  },

  async listFactoryLayouts(_args?: Record<string, never>): Promise<{ layouts: LayoutRow[] }> {
    const layouts = read<LayoutRow[]>(LAYOUTS_KEY, [])
      .slice()
      .sort((a, b) => a.factory.localeCompare(b.factory));
    return { layouts };
  },

  async saveFactoryLayout(args: {
    factory: string;
    layoutJson: string;
  }): Promise<{ ok: true }> {
    const layouts = read<LayoutRow[]>(LAYOUTS_KEY, []);
    const idx = layouts.findIndex((l) => l.factory === args.factory);
    const row: LayoutRow = {
      factory: args.factory,
      layoutJson: args.layoutJson,
      updatedAt: new Date().toISOString(),
    };
    if (idx === -1) layouts.push(row);
    else layouts[idx] = row;
    write(LAYOUTS_KEY, layouts);
    return { ok: true };
  },

  async deleteFactoryLayout(args: { factory: string }): Promise<{ ok: true }> {
    write(
      LAYOUTS_KEY,
      read<LayoutRow[]>(LAYOUTS_KEY, []).filter(
        (l) => l.factory !== args.factory,
      ),
    );
    return { ok: true };
  },

  async findByInvoice(args: { invoiceNo: string }): Promise<{
    matches: {
      id: number;
      poNumber: string;
      factory: string;
      createdAt: string;
    }[];
  }> {
    const matches = loadChecks()
      .filter((c) => c.invoiceNo === args.invoiceNo)
      .sort((a, b) => b.id - a.id)
      .slice(0, 20)
      .map((c) => ({
        id: c.id,
        poNumber: c.poNumber,
        factory: c.factory,
        createdAt: c.createdAt,
      }));
    return { matches };
  },

  async listCheckVersions(args: { poNumber: string }): Promise<{
    checks: StoredCheck[];
  }> {
    const checks = loadChecks()
      .filter((c) => c.poNumber === args.poNumber)
      .sort((a, b) => b.id - a.id)
      .slice(0, 20);
    return { checks };
  },

  async exportBackup(_args?: Record<string, never>): Promise<{
    exportedAt: string;
    checksJson: string;
    settingsJson: string;
    layoutsJson: string;
    checkCount: number;
    layoutCount: number;
  }> {
    const checks = loadChecks().slice().sort((a, b) => a.id - b.id);
    const settings = loadSettings();
    const layouts = read<LayoutRow[]>(LAYOUTS_KEY, []);
    return {
      exportedAt: new Date().toISOString(),
      checksJson: JSON.stringify(checks),
      settingsJson: JSON.stringify(
        Object.entries(settings).map(([key, value]) => ({ key, value })),
      ),
      layoutsJson: JSON.stringify(layouts),
      checkCount: checks.length,
      layoutCount: layouts.length,
    };
  },

  async importBackup(args: {
    checksJson: string;
    settingsJson: string;
    layoutsJson: string;
  }): Promise<{
    restoredChecks: number;
    restoredSettings: number;
    restoredLayouts: number;
  }> {
    const parseArr = (s: string): unknown[] => {
      try {
        const p: unknown = JSON.parse(s);
        return Array.isArray(p) ? p : [];
      } catch {
        return [];
      }
    };

    const checks = loadChecks();
    const existingKeys = new Set(
      checks.map((c) => `${c.poNumber}|${c.createdAt}`),
    );
    let restoredChecks = 0;
    for (const raw of parseArr(args.checksJson)) {
      if (!raw || typeof raw !== "object") continue;
      const c = raw as Partial<StoredCheck>;
      if (typeof c.poNumber !== "string" || typeof c.createdAt !== "string") {
        continue;
      }
      const key = `${c.poNumber}|${c.createdAt}`;
      if (existingKeys.has(key)) continue;
      existingKeys.add(key);
      const { id: _oldId, ...rest } = c as StoredCheck;
      checks.push({
        ...(rest as StoredCheck),
        id: nextId(),
        status: c.status ?? "checked",
        version: typeof c.version === "number" ? c.version : 1,
        createdAt: c.createdAt,
        statusChangedAt: c.statusChangedAt ?? null,
      });
      restoredChecks++;
    }
    if (restoredChecks > 0) saveChecks(checks);

    let restoredSettings = 0;
    for (const raw of parseArr(args.settingsJson)) {
      if (!raw || typeof raw !== "object") continue;
      const rec = raw as Record<string, unknown>;
      if (typeof rec.key !== "string" || typeof rec.value !== "string") {
        continue;
      }
      saveSetting(rec.key, rec.value);
      restoredSettings++;
    }

    const layouts = read<LayoutRow[]>(LAYOUTS_KEY, []);
    let restoredLayouts = 0;
    for (const raw of parseArr(args.layoutsJson)) {
      if (!raw || typeof raw !== "object") continue;
      const rec = raw as Record<string, unknown>;
      if (
        typeof rec.factory !== "string" ||
        typeof rec.layoutJson !== "string"
      ) {
        continue;
      }
      const row: LayoutRow = {
        factory: rec.factory,
        layoutJson: rec.layoutJson,
        updatedAt: new Date().toISOString(),
      };
      const idx = layouts.findIndex((l) => l.factory === rec.factory);
      if (idx === -1) layouts.push(row);
      else layouts[idx] = row;
      restoredLayouts++;
    }
    if (restoredLayouts > 0) write(LAYOUTS_KEY, layouts);

    return { restoredChecks, restoredSettings, restoredLayouts };
  },

  async getV4Settings(_args?: Record<string, never>): Promise<{
    volumetricFactor: string;
    lastBackup: string;
  }> {
    const settings = loadSettings();
    return {
      volumetricFactor: settings["volumetric_factor"] ?? "",
      lastBackup: settings["last_backup"] ?? "",
    };
  },

  async saveVolumetricFactor(args: {
    factor: number;
  }): Promise<{ ok: true }> {
    saveSetting("volumetric_factor", String(args.factor));
    return { ok: true };
  },

  async saveLastBackup(args: { date: string }): Promise<{ ok: true }> {
    saveSetting("last_backup", args.date);
    return { ok: true };
  },

  // Version 5 preferences: every V5 setting (letterhead, defaults, chase
  // timing, sanity threshold, backup reminder, display and PDF options,
  // Cc hints, handed-over status overrides) lives as one key/value row,
  // mostly the "app_prefs" and "status_overrides" JSON strings.
  async getAllSettings(_args?: Record<string, never>): Promise<{
    entries: { key: string; value: string }[];
  }> {
    const settings = loadSettings();
    return {
      entries: Object.entries(settings).map(([key, value]) => ({
        key,
        value,
      })),
    };
  },

  async saveSetting(args: {
    key: string;
    value: string;
  }): Promise<{ ok: true }> {
    saveSetting(args.key, args.value);
    return { ok: true };
  },
};

// Mirrors the Space SDK's ApiResponse helper: the resolved return type of
// one of the api actions.
export type ApiResponse<
  T,
  K extends keyof T,
> = T[K] extends (...args: never[]) => Promise<infer R> ? R : never;
