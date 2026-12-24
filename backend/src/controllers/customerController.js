const Customer = require("../models/Customer");
const Order = require("../models/Order");
const ApiError = require("../utils/ApiError");
const asyncHandler = require("../utils/asyncHandler");

const PAGE_SIZES = [25, 50, 100];
const DEFAULT_PAGE_SIZE = 50;
const MAX_SEARCH_LENGTH = 100;
const SORT_FIELDS = ["totalSpent", "totalOrders", "averageOrderValue", "firstVisit", "lastVisit"];

// The `_id` tie-breaker makes every order total, so customers with equal
// values can never repeat or go missing between two pages. It runs opposite
// to the main field so ascending is the exact reverse of descending (and
// both can use the same index).
function buildSort(field, direction) {
  return { [field]: direction, _id: -direction };
}

// Matches part of a name (case-insensitive) or, when the term looks like a
// phone number, part of the phone. Phones are stored as bare digits.
function buildSearchFilter(search) {
  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const conditions = [{ name: { $regex: escape(search), $options: "i" } }];

  if (/^\+?[\d\s()-]+$/.test(search)) {
    let digits = search.replace(/\D/g, "");
    // "+91 98765 43210" should find the stored "9876543210".
    if (search.startsWith("+91") && digits.length > 2) digits = digits.slice(2);
    if (digits) conditions.push({ phone: { $regex: digits } });
  }

  return { $or: conditions };
}

// Rank = position by total spent among ALL of the restaurant's customers, so
// it stays the same whatever page, sort or search is applied.
async function getSpendRanks({ restaurantId, rows, sortBy, direction, isSearch, skip, total }) {
  // Sorted by spend without a search: the rank follows from the position.
  if (!isSearch && sortBy === "totalSpent") {
    return rows.map((_, i) => (direction === -1 ? skip + i + 1 : total - skip - i));
  }

  // Otherwise walk the ids in spend order (covered by the index), stopping
  // as soon as every row on this page has been found.
  const wanted = new Set(rows.map((c) => String(c._id)));
  const ranks = new Map();
  if (wanted.size > 0) {
    const cursor = Customer.find({ restaurantId })
      .sort(buildSort("totalSpent", -1))
      .select({ _id: 1 })
      .lean()
      .cursor({ batchSize: 2000 });

    let position = 0;
    for await (const doc of cursor) {
      position += 1;
      const id = String(doc._id);
      if (wanted.has(id)) ranks.set(id, position);
      if (ranks.size === wanted.size) break;
    }
  }
  return rows.map((c) => ranks.get(String(c._id)) ?? null);
}

// GET /api/admin/customers/:restaurantId
//   ?page=1&limit=50&search=&sortBy=totalSpent&sortDir=desc
// Server-side paginated customer list. `limit` is capped at 100; a `page`
// past the end returns the last page.
const listCustomers = asyncHandler(async (req, res) => {
  const { restaurantId } = req.params;
  const query = req.query;

  const requestedLimit = Math.floor(Number(query.limit));
  const limit =
    requestedLimit > 0 ? Math.min(requestedLimit, PAGE_SIZES[PAGE_SIZES.length - 1]) : DEFAULT_PAGE_SIZE;
  const requestedPage = Math.max(1, Math.floor(Number(query.page)) || 1);
  const search = typeof query.search === "string" ? query.search.trim().slice(0, MAX_SEARCH_LENGTH) : "";
  const sortBy = SORT_FIELDS.includes(query.sortBy) ? query.sortBy : "totalSpent";
  const direction = query.sortDir === "asc" ? 1 : -1;

  const filter = { restaurantId, ...(search ? buildSearchFilter(search) : {}) };

  const total = await Customer.countDocuments(filter);
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(requestedPage, totalPages);
  const skip = (page - 1) * limit;

  const rows = await Customer.find(filter)
    .sort(buildSort(sortBy, direction))
    .skip(skip)
    .limit(limit)
    .lean();

  const ranks = await getSpendRanks({
    restaurantId,
    rows,
    sortBy,
    direction,
    isSearch: Boolean(search),
    skip,
    total,
  });

  res.json({
    customers: rows.map((c, i) => ({
      id: c._id,
      rank: ranks[i],
      name: c.name,
      phone: c.phone,
      totalOrders: c.totalOrders,
      totalSpent: c.totalSpent,
      averageOrderValue: c.averageOrderValue,
      firstVisit: c.firstVisit,
      lastVisit: c.lastVisit,
    })),
    pagination: { page, limit, total, totalPages },
  });
});

// GET /api/admin/customers/:restaurantId/export
// Every customer of the restaurant in rank order, for the Excel download.
const exportCustomers = asyncHandler(async (req, res) => {
  const customers = await Customer.find({ restaurantId: req.params.restaurantId })
    .sort(buildSort("totalSpent", -1))
    .select({ _id: 0, name: 1, phone: 1, totalOrders: 1, totalSpent: 1 })
    .lean();

  res.json({
    customers: customers.map((c, i) => ({
      rank: i + 1,
      name: c.name,
      phone: c.phone,
      totalOrders: c.totalOrders,
      totalSpent: c.totalSpent,
    })),
  });
});

// GET /api/admin/customers/:restaurantId/stats?from=&to=
// Total Customers (all-time), New Customers (first order fell within the
// window — approximated via createdAt, since a Customer doc is only
// created on a customer's first completed order), Repeat Customers
// (totalOrders > 1, all-time).
const getCustomerStats = asyncHandler(async (req, res) => {
  const { restaurantId } = req.params;
  const { from, to } = req.query;

  const toDate = to ? new Date(to) : new Date();
  const fromDate = from ? new Date(from) : new Date(toDate.getTime() - 30 * 24 * 60 * 60 * 1000);

  const [totalCustomers, newCustomers, repeatCustomers] = await Promise.all([
    Customer.countDocuments({ restaurantId }),
    Customer.countDocuments({ restaurantId, createdAt: { $gte: fromDate, $lte: toDate } }),
    Customer.countDocuments({ restaurantId, totalOrders: { $gt: 1 } }),
  ]);

  res.json({ totalCustomers, newCustomers, repeatCustomers });
});

// GET /api/admin/customers/:restaurantId/:phone/orders
// Order history for one customer — powers the "view history" action on
// the Customers page.
const getCustomerOrderHistory = asyncHandler(async (req, res) => {
  const { restaurantId, phone } = req.params;

  const customer = await Customer.findOne({ restaurantId, phone });
  if (!customer) throw new ApiError(404, "Customer not found");

  const orders = await Order.find({ restaurantId, customerPhone: phone })
    .sort({ placedAt: -1 })
    .limit(100)
    .lean();

  res.json({ customer, orders });
});

module.exports = { listCustomers, exportCustomers, getCustomerStats, getCustomerOrderHistory };
