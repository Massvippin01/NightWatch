// Postgres storage adapter (Neon-compatible, plain `pg`). Selected by DATABASE_URL.
// The brain keeps its synchronous load/save API: state is hydrated into memory at startup (initStorage)
// and every saveParachuteDb() queues a row-level diff write. One core instance owns the database.
// shortcut: single writer (no cross-instance locking); fine for one Render service, add advisory locks to scale out.
import pg from "pg";
import type { ParachuteDbState } from "./types.js";

const SEP = "\u001f"; // Postgres text cannot hold NUL, so use the unit separator
const ALL_TABLES = [
  "accounts", "passkeys", "sessions", "challenges", "api_keys", "confirmations", "budgets",
  "budget_history", "releases", "settings_versions", "cases", "runs", "audit", "agent_runs", "recent_identities",
];

export const MIGRATIONS: Array<{ id: number; sql: string }> = [
  {
    id: 1,
    sql: (
      ALL_TABLES
        .map((t) => `CREATE TABLE IF NOT EXISTS parachute_${t} (k text PRIMARY KEY, grp text NOT NULL DEFAULT '', data jsonb NOT NULL, ord bigserial);`)
        .join("\n") +
      "\nCREATE TABLE IF NOT EXISTS parachute_settings (k text PRIMARY KEY, data jsonb NOT NULL);"
    ),
  },
];

type Row = { k: string; grp: string; data: unknown };
export type Tables = Record<string, Row[]>;

const SINGLETONS = ["project_settings", "agent_state"] as const;

/** Split the in-memory document into row sets (one table per kind of core state). */
export function decompose(db: ParachuteDbState): { tables: Tables; singles: Record<string, unknown> } {
  const t: Tables = {};
  const add = (table: string, k: string, grp: string, data: unknown) => (t[table] ??= []).push({ k, grp, data });
  for (const u of db.users ?? []) {
    const { passkeys, ...rest } = u;
    add("accounts", u.id, "", rest);
    for (const p of passkeys ?? []) add("passkeys", `${u.id}${SEP}${p.id}`, u.id, p);
  }
  for (const s of db.sessions ?? []) add("sessions", s.tokenHash, s.userId, s);
  for (const c of db.webauthnChallenges ?? []) add("challenges", c.id, c.flag ?? "", c);
  for (const a of db.apiKeys ?? []) add("api_keys", a.id, "", a);
  for (const c of db.confirmations ?? []) add("confirmations", c.token, c.flag, c);
  for (const [flag, b] of Object.entries(db.budgets ?? {})) add("budgets", flag, flag, b);
  (db.budgetHistory ?? []).forEach((b, i) => add("budget_history", `${i}:${b.budgetHash}`, "", b));
  for (const [flag, r] of Object.entries(db.releases ?? {})) {
    const { settingsHistory, ...rest } = r;
    add("releases", flag, flag, rest);
    (settingsHistory ?? []).forEach((s, i) => add("settings_versions", `${flag}${SEP}${i}`, flag, s));
  }
  for (const [flag, list] of Object.entries(db.cases ?? {})) for (const c of list) add("cases", c.id, flag, c);
  for (const [flag, list] of Object.entries(db.proofs ?? {})) for (const p of list) add("runs", p.id, flag, p);
  for (const a of db.auditLog ?? []) add("audit", a.id, a.flag ?? "", a);
  for (const r of db.agent?.runs ?? []) add("agent_runs", r.id, r.flag, r);
  for (const [flag, list] of Object.entries(db.recentIdentities ?? {})) add("recent_identities", flag, flag, list);
  const { runs, ...agentRest } = db.agent ?? ({} as NonNullable<ParachuteDbState["agent"]>);
  return { tables: t, singles: { project_settings: db.projectSettings, agent_state: db.agent ? agentRest : undefined } };
}

/** Inverse of decompose. Row order inside a table is the `ord` order the caller loaded. */
export function compose(tables: Tables, singles: Record<string, unknown>): Partial<ParachuteDbState> {
  const rows = (n: string) => tables[n] ?? [];
  const out: any = { apiKeys: rows("api_keys").map((r) => r.data), confirmations: rows("confirmations").map((r) => r.data) };
  const users = new Map<string, any>();
  for (const r of rows("accounts")) users.set(r.k, { ...(r.data as object), passkeys: [] });
  for (const r of rows("passkeys")) users.get(r.grp)?.passkeys.push(r.data);
  out.users = [...users.values()];
  out.sessions = rows("sessions").map((r) => r.data);
  out.webauthnChallenges = rows("challenges").map((r) => r.data);
  out.budgets = Object.fromEntries(rows("budgets").map((r) => [r.k, r.data]));
  out.budgetHistory = rows("budget_history").map((r) => r.data);
  out.releases = {};
  for (const r of rows("releases")) out.releases[r.k] = { ...(r.data as object), settingsHistory: [] };
  const vers = rows("settings_versions").map((r) => ({ ...r, idx: Number(r.k.split(SEP)[1]) })).sort((a, b) => a.idx - b.idx);
  for (const v of vers) out.releases[v.grp]?.settingsHistory.push(v.data);
  const byFlag = (n: string) => {
    const m: Record<string, any[]> = {};
    for (const r of rows(n)) (m[r.grp] ??= []).push(r.data);
    return m;
  };
  out.cases = byFlag("cases");
  out.proofs = byFlag("runs");
  out.auditLog = rows("audit").map((r) => r.data);
  out.recentIdentities = Object.fromEntries(rows("recent_identities").map((r) => [r.k, r.data]));
  if (singles.project_settings) out.projectSettings = singles.project_settings;
  if (singles.agent_state) out.agent = { ...(singles.agent_state as object), runs: rows("agent_runs").map((r) => r.data) };
  return out;
}

export class PgBackend {
  readonly pool: pg.Pool;
  private shadow = new Map<string, string>();
  private chain: Promise<void> = Promise.resolve();
  lastError: Error | null = null;
  cache: ParachuteDbState | null = null;

  constructor(url: string) {
    this.pool = new pg.Pool({ connectionString: url, max: 4, idleTimeoutMillis: 20_000 });
  }

  async migrate(): Promise<void> {
    await this.pool.query("CREATE TABLE IF NOT EXISTS parachute_migrations (id int PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    for (const m of MIGRATIONS) {
      const c = await this.pool.connect();
      try {
        await c.query("BEGIN");
        const done = await c.query("SELECT 1 FROM parachute_migrations WHERE id=$1", [m.id]);
        if (!done.rowCount) {
          await c.query(m.sql);
          await c.query("INSERT INTO parachute_migrations(id) VALUES ($1)", [m.id]);
        }
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK");
        throw e;
      } finally {
        c.release();
      }
    }
  }

  async hydrate(): Promise<{ tables: Tables; singles: Record<string, unknown> }> {
    const tables: Tables = {};
    for (const n of ALL_TABLES) {
      const r = await this.pool.query(`SELECT k, grp, data FROM parachute_${n} ORDER BY ord`);
      tables[n] = r.rows;
    }
    const singles: Record<string, unknown> = {};
    const s = await this.pool.query("SELECT k, data FROM parachute_settings");
    for (const row of s.rows) singles[row.k] = row.data;
    this.shadow = flatten(tables, singles);
    return { tables, singles };
  }

  /** Queue a row-level diff write of `db`; writes are serialized. */
  persist(db: ParachuteDbState): void {
    const { tables, singles } = decompose(db);
    const next = flatten(tables, singles);
    const prev = this.shadow;
    this.shadow = next;
    const upserts: Array<[string, string, string, string]> = [];
    const deletes: Array<[string, string]> = [];
    for (const [key, val] of next) if (prev.get(key) !== val) {
      const [table, k] = splitKey(key);
      upserts.push([table, k, val, key]);
    }
    for (const key of prev.keys()) if (!next.has(key)) deletes.push(splitKey(key));
    if (!upserts.length && !deletes.length) return;
    // ordered inserts: array order within one flush is preserved because Map iteration is insertion order
    this.chain = this.chain.then(async () => {
      const c = await this.pool.connect();
      try {
        await c.query("BEGIN");
        for (const [table, k] of deletes) {
          await c.query(table.startsWith("S:") ? "DELETE FROM parachute_settings WHERE k=$1" : `DELETE FROM parachute_${table} WHERE k=$1`, [k]);
        }
        for (const [table, k, val] of upserts) {
          if (table.startsWith("S:")) {
            await c.query("INSERT INTO parachute_settings(k,data) VALUES ($1,$2::jsonb) ON CONFLICT (k) DO UPDATE SET data=EXCLUDED.data", [k, val]);
          } else {
            const { grp, data } = JSON.parse(val);
            await c.query(
              `INSERT INTO parachute_${table}(k,grp,data) VALUES ($1,$2,$3::jsonb) ON CONFLICT (k) DO UPDATE SET grp=EXCLUDED.grp, data=EXCLUDED.data`,
              [k, grp, JSON.stringify(data)]
            );
          }
        }
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK").catch(() => {});
        this.lastError = e as Error;
        this.shadow = prev; // retry the same diff on the next save
        console.error("[parachute] postgres write failed:", (e as Error).message);
      } finally {
        c.release();
      }
    });
  }

  flush(): Promise<void> {
    return this.chain;
  }

  async close(): Promise<void> {
    await this.chain;
    await this.pool.end();
  }
}

function splitKey(key: string): [string, string] {
  const i = key.indexOf("|");
  return [key.slice(0, i), key.slice(i + 1)];
}

function flatten(tables: Tables, singles: Record<string, unknown>): Map<string, string> {
  const m = new Map<string, string>();
  for (const [table, rows] of Object.entries(tables)) {
    for (const r of rows) m.set(`${table}|${r.k}`, JSON.stringify({ grp: r.grp, data: r.data }));
  }
  for (const n of SINGLETONS) if (singles[n] !== undefined) m.set(`S:${n}|${n}`, JSON.stringify(singles[n]));
  return m;
}
