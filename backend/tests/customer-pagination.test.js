// Customers list: pagination, sorting, search, ranking and restaurant
// isolation, through the real router and controller. The Customer model is an
// in-memory fake (same technique as visit-session.test.js). Run: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const express = require("express");

const src = (p) => path.join(__dirname, "..", "src", p);
const inject = (rel, exports) => {
  const p = require.resolve(src(rel));
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};

const all = Array.from({ length: 896 }, (_, i) => ({
  _id: String(i).padStart(6, "0"),
  restaurantId: "maxibrew",
  name: i === 500 ? "Asha (VIP)" : `Guest ${i}`,
  phone: String(9000000000 + i),
  totalOrders: (i % 7) + 1,
  totalSpent: (i % 100) * 10, // many ties on purpose
  averageOrderValue: i % 300,
  firstVisit: new Date(2025, 0, 1 + (i % 200)),
  lastVisit: new Date(2026, 0, 1 + (i % 300)),
}));
all.push({ ...all[0], _id: "other", restaurantId: "someone-else", totalSpent: 1e9 });

const matches = (doc, filter) =>
  Object.entries(filter).every(([key, cond]) => {
    if (key === "$or") return cond.some((c) => matches(doc, c));
    if (cond && cond.$regex !== undefined) return new RegExp(cond.$regex, cond.$options).test(doc[key]);
    return doc[key] === cond;
  });

function query(filter) {
  let rows = all.filter((d) => matches(d, filter));
  const q = {
    sort(spec) {
      rows.sort((a, b) => {
        for (const [k, dir] of Object.entries(spec)) {
          if (a[k] < b[k]) return -dir;
          if (a[k] > b[k]) return dir;
        }
        return 0;
      });
      return q;
    },
    skip(n) { rows = rows.slice(n); return q; },
    limit(n) { rows = rows.slice(0, n); return q; },
    select: () => q,
    lean: () => q,
    cursor: () => (async function* () { yield* rows; })(),
    then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject),
  };
  return q;
}

inject("models/Customer", {
  find: query,
  countDocuments: async (f) => all.filter((d) => matches(d, f)).length,
});
inject("models/Order", {});

const ApiError = require(src("utils/ApiError"));
const app = express();
app.use((req, res, next) => { req.staff = { restaurantId: "maxibrew" }; next(); });
app.use("/c", require(src("routes/customerRoutes")));
app.use((err, req, res, next) => res.status(err instanceof ApiError ? err.statusCode : 500).json({ error: err.message }));

let server, base;
test.before(async () => {
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}/c`;
});
test.after(() => server.close());

const get = async (qs = "", restaurant = "maxibrew") => {
  const res = await fetch(`${base}/${restaurant}${qs}`);
  return { status: res.status, body: await res.json() };
};

test("defaults to 50 per page, ranked by spend", async () => {
  const { body } = await get();
  assert.deepEqual(body.pagination, { page: 1, limit: 50, total: 896, totalPages: 18 });
  assert.deepEqual(body.customers.map((c) => c.rank), Array.from({ length: 50 }, (_, i) => i + 1));
});

test("every customer is reachable exactly once, despite ties", async () => {
  for (const sortBy of ["totalSpent", "totalOrders", "averageOrderValue", "firstVisit", "lastVisit"]) {
    for (const sortDir of ["asc", "desc"]) {
      const ids = [];
      const values = [];
      for (let page = 1; page <= 9; page++) {
        const { body } = await get(`?limit=100&page=${page}&sortBy=${sortBy}&sortDir=${sortDir}`);
        ids.push(...body.customers.map((c) => c.id));
        values.push(...body.customers.map((c) => +new Date(typeof c[sortBy] === "string" ? c[sortBy] : 0) || c[sortBy]));
      }
      assert.equal(new Set(ids).size, 896, `${sortBy} ${sortDir}`);
      const ordered = [...values].sort((a, b) => (sortDir === "asc" ? a - b : b - a));
      assert.deepEqual(values, ordered, `${sortBy} ${sortDir} order`);
    }
  }
});

test("rank is the same whatever the sort or search", async () => {
  const expected = new Map();
  for (let page = 1; page <= 9; page++) {
    for (const c of (await get(`?limit=100&page=${page}`)).body.customers) expected.set(c.id, c.rank);
  }
  for (const qs of ["?sortBy=lastVisit", "?sortDir=asc&page=3", "?search=Guest%201", "?search=asha"]) {
    for (const c of (await get(qs)).body.customers) assert.equal(c.rank, expected.get(c.id), qs);
  }
});

test("searches name and phone across all customers", async () => {
  for (const term of ["asha", "(VIP)", "9000000500", "+91 90000 00500"]) {
    const { body } = await get(`?search=${encodeURIComponent(term)}`);
    assert.deepEqual(body.customers.map((c) => c.name), ["Asha (VIP)"], term);
  }
  assert.equal((await get("?search=.*")).body.pagination.total, 0);
});

test("sanitises bad input", async () => {
  const { body } = await get("?limit=100000&page=999&sortBy=__proto__&search[$ne]=1");
  assert.deepEqual(body.pagination, { page: 9, limit: 100, total: 896, totalPages: 9 });
  assert.equal(body.customers.length, 96);
});

test("export returns every customer of this restaurant in rank order", async () => {
  const { body } = await get("/export");
  const rows = body.customers;
  assert.equal(rows.length, 896);
  assert.deepEqual(rows.map((c) => c.rank), rows.map((_, i) => i + 1));
  assert.ok(rows.every((c, i) => i === 0 || c.totalSpent <= rows[i - 1].totalSpent));
  const first = (await get()).body.customers.map((c) => c.phone);
  assert.deepEqual(rows.slice(0, 50).map((c) => c.phone), first);
});

test("another restaurant's customers are refused", async () => {
  for (const p of ["someone-else", "someone-else/stats", "someone-else/export", "someone-else/9000000000/orders"]) {
    assert.equal((await get("", p)).status, 403, p);
  }
});
