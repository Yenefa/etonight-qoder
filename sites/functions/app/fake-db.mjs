// In-memory stand-in for the Qoder Sites managed-database SDK, implementing only
// the subset routes.mjs relies on. It enforces the same unique constraints so the
// state machine's CAS logic can be exercised locally without cloud credentials.
const TABLES = [
  "rooms", "seats", "choices", "ai_usage_daily", "ai_parse_requests",
  "users", "otp_codes", "user_sessions", "admin_sessions", "submissions", "photos",
  "ledger", "campaigns", "community_vendors", "audit_log",
  "community_posts", "post_offers", "post_media", "comments", "reactions",
  "merchant_accounts", "reports", "moderation_actions", "appeals",
  "community_follows", "user_penalties",
];
const UNIQUE = {
  rooms: [["code"], ["creation_key"]],
  seats: [["room", "seat"], ["room", "occupant_hash"]],
  choices: [["room", "round", "seat", "restaurant"]],
  ai_usage_daily: [["subject_hash", "usage_date"]],
  ai_parse_requests: [["subject_hash", "request_id"]],
  users: [["id"], ["email"]],
  otp_codes: [["email"]],
  user_sessions: [["token_hash"]],
  admin_sessions: [["token_hash"]],
  submissions: [["id"]],
  photos: [["id"]],
  ledger: [["id"], ["user_id", "reason", "ref"]],
  campaigns: [["id"]],
  community_vendors: [["id"], ["submission_id"]],
  audit_log: [["id"]],
  community_posts: [["id"]],
  post_offers: [["post_id"]],
  post_media: [["id"], ["photo_id"]],
  comments: [["id"]],
  reactions: [["user_id", "target_type", "target_id", "kind"]],
  merchant_accounts: [["id"], ["vendor_id"]],
  reports: [["id"]],
  moderation_actions: [["id"]],
  appeals: [["id"], ["action_id", "user_id"]],
  community_follows: [["user_id", "target_type", "target_id"]],
  user_penalties: [["id"]],
};
const clone = (v) => (v === undefined ? v : structuredClone(v));

function conflict(table, rows, candidate, skipIndex = -1) {
  for (const cols of UNIQUE[table] ?? []) {
    // Postgres treats NULLs as distinct in UNIQUE, so an empty seat never conflicts.
    if (cols.some((c) => candidate[c] === null || candidate[c] === undefined)) continue;
    const hit = rows.findIndex(
      (r, i) => i !== skipIndex && cols.every((c) => r[c] === candidate[c]),
    );
    if (hit !== -1) return cols;
  }
  return null;
}

class Query {
  constructor(db, table) {
    this.db = db;
    this.table = table;
    this.filters = [];
    this.mode = null;
    this.payload = null;
    this.conflictCols = null;
    this.doSelect = false;
    this.max = null;
  }
  select() { this.doSelect = true; if (!this.mode) this.mode = "select"; return this; }
  eq(k, v) { this.filters.push([k, "eq", v]); return this; }
  is(k, v) { this.filters.push([k, "is", v]); return this; }
  lt(k, v) { this.filters.push([k, "lt", v]); return this; }
  lte(k, v) { this.filters.push([k, "lte", v]); return this; }
  gt(k, v) { this.filters.push([k, "gt", v]); return this; }
  limit(n) { this.max = n; return this; }
  insert(obj) { this.mode = "insert"; this.payload = obj; return this; }
  insertIfAbsent(obj, { onConflict }) {
    this.mode = "insertIfAbsent";
    this.payload = obj;
    this.conflictCols = onConflict.split(",").map((s) => s.trim());
    return this;
  }
  update(obj) { this.mode = "update"; this.payload = obj; return this; }
  delete() { this.mode = "delete"; return this; }
  matches(row) {
    return this.filters.every(([k, op, v]) => {
      if (op === "is") return v === null ? row[k] === null || row[k] === undefined : row[k] === v;
      if (op === "lt") return row[k] < v;
      if (op === "lte") return row[k] <= v;
      if (op === "gt") return row[k] > v;
      return v === null ? false : row[k] === v;
    });
  }
  exec() {
    const rows = this.db.tables[this.table];
    if (this.mode === "insert" || this.mode === "insertIfAbsent") {
      const row = clone(this.payload);
      // A composite UNIQUE conflicts only when every key column matches, and a
      // NULL in any key column is always distinct (Postgres semantics).
      const matchesKey = (r, cols) =>
        cols.every((c) => row[c] !== null && row[c] !== undefined && r[c] !== null && r[c] !== undefined && r[c] === row[c]);
      const hit = this.mode === "insertIfAbsent"
        ? rows.some((r) => matchesKey(r, this.conflictCols))
        : conflict(this.table, rows, row);
      if (hit) {
        if (this.mode === "insert") return { error: { message: "conflict", status: 409, code: "CONFLICT" } };
        return { data: [] };
      }
      rows.push(row);
      return { data: this.doSelect ? [clone(row)] : [] };
    }
    if (this.mode === "update") {
      const updated = [];
      for (const row of rows) {
        if (!this.matches(row)) continue;
        Object.assign(row, clone(this.payload));
        updated.push(clone(row));
      }
      return { data: updated };
    }
    if (this.mode === "delete") {
      const keep = rows.filter((r) => !this.matches(r));
      this.db.tables[this.table] = keep;
      return { data: [] };
    }
    let out = rows.filter((r) => this.matches(r)).map(clone);
    if (this.max !== null) out = out.slice(0, this.max);
    return { data: out };
  }
  then(resolve, reject) {
    try { resolve(this.exec()); } catch (e) { reject(e); }
  }
}

export function createFakeDatabase() {
  const db = { tables: Object.fromEntries(TABLES.map((t) => [t, []])) };
  return { tables: db.tables, from: (table) => new Query(db, table) };
}

// Small concurrency helper: the managed DB serialises writes, so local tests that
// fire two requests at once must interleave one at a time to stay faithful.
export function serialise() {
  let chain = Promise.resolve();
  return (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
}