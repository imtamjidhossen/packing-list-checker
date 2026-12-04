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
  | "handed_over";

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
      verdict: Verdict;
      status: CheckStatus;
      version: number;
      cutOffDate: string;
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
        verdict: c.verdict,
        status: c.status,
        version: c.version,
        cutOffDate: c.cutOffDate,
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
};

// Mirrors the Space SDK's ApiResponse helper: the resolved return type of
// one of the api actions.
export type ApiResponse<
  T,
  K extends keyof T,
> = T[K] extends (...args: never[]) => Promise<infer R> ? R : never;
