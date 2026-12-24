"use client";

import React, { useEffect, useState } from "react";
import { Users, UserPlus, Repeat, X, Clock, Search, ChevronLeft, ChevronRight, ArrowUp, ArrowDown, ArrowUpDown, Download } from "lucide-react";
import { PageHeader, Card, SecondaryButton, Modal, Badge, adminColors } from "@/components/admin/ui";
import {
  fetchCustomers,
  fetchCustomerExport,
  fetchCustomerStats,
  fetchCustomerOrderHistory,
  TopCustomer,
  CustomerStats,
  CustomerPage,
  CustomerListParams,
  CustomerSortField,
  RecentOrder,
} from "@/lib/admin-api";

const RESTAURANT_ID = "maxibrew"; // TODO: make dynamic if you support multiple restaurants
const bodyFont = "var(--font-body, 'Inter', system-ui, sans-serif)";
const RANK_MEDALS = ["🥇", "🥈", "🥉"];
const PAGE_SIZES = [25, 50, 100];
const SEARCH_DEBOUNCE_MS = 300;

const COLUMNS: { label: string; sortKey?: CustomerSortField }[] = [
  { label: "Rank" },
  { label: "Customer" },
  { label: "Phone" },
  { label: "Orders", sortKey: "totalOrders" },
  { label: "Avg. Order", sortKey: "averageOrderValue" },
  { label: "First Visit", sortKey: "firstVisit" },
  { label: "Last Visit", sortKey: "lastVisit" },
  { label: "Total Spent", sortKey: "totalSpent" },
  { label: "" },
];

// First, last, the current page and its neighbours; "gap" marks skipped pages.
function pageNumbers(current: number, total: number): (number | "gap")[] {
  const pages = [...new Set([1, current - 1, current, current + 1, total])]
    .filter((p) => p >= 1 && p <= total)
    .sort((a, b) => a - b);

  return pages.flatMap((p, i) => {
    const missing = i === 0 ? 0 : p - pages[i - 1] - 1;
    if (missing === 0) return [p];
    // Show a single skipped page as its number rather than an ellipsis.
    return missing === 1 ? [p - 1, p] : ["gap" as const, p];
  });
}

const STATUS_COLOR: Record<string, string> = {
  pending: adminColors.warning,
  preparing: adminColors.warning,
  ready: adminColors.success,
  completed: adminColors.success,
  cancelled: adminColors.danger,
};

function StatBlock({ icon: Icon, value, label, color }: { icon: React.ElementType; value: number | string; label: string; color: string }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
      <Icon size={18} color={color} />
      <div>
        <div style={{ fontFamily: bodyFont, fontSize: 18, fontWeight: 800, color: adminColors.text }}>{value}</div>
        <div style={{ fontFamily: bodyFont, fontSize: 11, color: adminColors.textSecondary }}>{label}</div>
      </div>
    </div>
  );
}

function CustomerHistoryModal({ customer, onClose }: { customer: TopCustomer; onClose: () => void }) {
  const [orders, setOrders] = useState<RecentOrder[] | null>(null);

  useEffect(() => {
    fetchCustomerOrderHistory(RESTAURANT_ID, customer.phone)
      .then((data) => setOrders(data.orders))
      .catch(() => setOrders([]));
  }, [customer.phone]);

  return (
    <Modal title={`${customer.name} — Order History`} onClose={onClose}>
      <div style={{ display: "flex", gap: 20, flexWrap: "wrap" }}>
        <div>
          <div style={{ fontFamily: bodyFont, fontSize: 11, fontWeight: 700, color: adminColors.textSecondary, textTransform: "uppercase" }}>Total Spent</div>
          <div style={{ fontFamily: bodyFont, fontSize: 16, fontWeight: 800, color: adminColors.text }}>₹ {customer.totalSpent.toLocaleString("en-IN")}</div>
        </div>
        <div>
          <div style={{ fontFamily: bodyFont, fontSize: 11, fontWeight: 700, color: adminColors.textSecondary, textTransform: "uppercase" }}>Total Orders</div>
          <div style={{ fontFamily: bodyFont, fontSize: 16, fontWeight: 800, color: adminColors.text }}>{customer.totalOrders}</div>
        </div>
        <div>
          <div style={{ fontFamily: bodyFont, fontSize: 11, fontWeight: 700, color: adminColors.textSecondary, textTransform: "uppercase" }}>Avg. Order</div>
          <div style={{ fontFamily: bodyFont, fontSize: 16, fontWeight: 800, color: adminColors.text }}>₹ {customer.averageOrderValue}</div>
        </div>
      </div>

      <div>
        <div style={{ fontFamily: bodyFont, fontSize: 11, fontWeight: 700, color: adminColors.textSecondary, textTransform: "uppercase", marginBottom: 10 }}>
          Recent Orders
        </div>
        {orders === null ? (
          <p style={{ fontFamily: bodyFont, fontSize: 13, color: adminColors.textSecondary }}>Loading…</p>
        ) : orders.length === 0 ? (
          <p style={{ fontFamily: bodyFont, fontSize: 13, color: adminColors.textSecondary }}>No orders found.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {orders.map((o) => (
              <div key={o.orderId} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                <div>
                  <div style={{ fontFamily: bodyFont, fontSize: 13, fontWeight: 700, color: adminColors.text }}>#{o.orderId}</div>
                  <div style={{ fontFamily: bodyFont, fontSize: 11, color: adminColors.textSecondary, display: "flex", alignItems: "center", gap: 4 }}>
                    <Clock size={11} /> {new Date(o.placedAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}
                  </div>
                </div>
                <Badge color={STATUS_COLOR[o.status] ?? adminColors.textSecondary}>{o.status}</Badge>
                <div style={{ fontFamily: bodyFont, fontSize: 13, fontWeight: 700, color: adminColors.text }}>₹ {o.totalAmount}</div>
              </div>
            ))}
          </div>
        )}
      </div>

      <SecondaryButton onClick={onClose}>
        <X size={13} /> Close
      </SecondaryButton>
    </Modal>
  );
}

export default function AdminCustomersPage() {
  const [params, setParams] = useState<CustomerListParams>({
    page: 1,
    limit: 50,
    search: "",
    sortBy: "totalSpent",
    sortDir: "desc",
  });
  const [searchInput, setSearchInput] = useState("");
  const [reload, setReload] = useState(0);
  const [result, setResult] = useState<{ key: string; data: CustomerPage | null; error: string | null }>({
    key: "",
    data: null,
    error: null,
  });
  const [stats, setStats] = useState<CustomerStats | null>(null);
  const [statsError, setStatsError] = useState(false);
  const [selected, setSelected] = useState<TopCustomer | null>(null);

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);

  // Downloads all customers, whatever the current search, sort or page.
  const exportToExcel = async () => {
    setExporting(true);
    setExportError(null);
    try {
      const rows = await fetchCustomerExport(RESTAURANT_ID);
      const XLSX = await import("xlsx");
      const sheet = XLSX.utils.aoa_to_sheet([
        ["Rank", "Name", "Phone Number", "Orders", "Total Spent (₹)"],
        // Phone stays a string so Excel doesn't reformat it as a number.
        ...rows.map((c) => [c.rank, c.name, String(c.phone), c.totalOrders, c.totalSpent]),
      ]);
      sheet["!cols"] = [{ wch: 8 }, { wch: 28 }, { wch: 18 }, { wch: 10 }, { wch: 18 }];
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, sheet, "Customers");
      XLSX.writeFile(book, `customers-${new Date().toLocaleDateString("en-CA")}.xlsx`);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setExporting(false);
    }
  };

  const requestKey = JSON.stringify([params, reload]);
  const loading = result.key !== requestKey;
  const data = result.data;
  const error = loading ? null : result.error;

  useEffect(() => {
    const controller = new AbortController();
    fetchCustomers(RESTAURANT_ID, params, controller.signal)
      .then((page) => {
        if (!controller.signal.aborted) setResult({ key: requestKey, data: page, error: null });
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setResult({ key: requestKey, data: null, error: err.message });
      });
    // Aborting drops late responses, so an old search can't overwrite a newer one.
    return () => controller.abort();
  }, [params, requestKey]);

  // Stats cover all customers, so they don't depend on page, sort or search.
  useEffect(() => {
    fetchCustomerStats(RESTAURANT_ID)
      .then((s) => {
        setStats(s);
        setStatsError(false);
      })
      .catch(() => setStatsError(true));
  }, [reload]);

  useEffect(() => {
    const search = searchInput.trim();
    const timer = setTimeout(() => {
      setParams((p) => (p.search === search ? p : { ...p, search, page: 1 }));
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const toggleSort = (sortBy: CustomerSortField) =>
    setParams((p) => ({
      ...p,
      page: 1,
      sortBy,
      sortDir: p.sortBy === sortBy && p.sortDir === "desc" ? "asc" : "desc",
    }));

  const goToPage = (page: number) => setParams((p) => ({ ...p, page }));

  const customers = data?.customers ?? [];
  const pagination = data?.pagination;
  const rangeStart = pagination && pagination.total > 0 ? (pagination.page - 1) * pagination.limit + 1 : 0;
  const rangeEnd = pagination ? rangeStart + customers.length - 1 : 0;
  const statValue = (value: number | undefined) => value ?? (statsError ? "—" : 0);

  return (
    <div>
      <PageHeader
        title="Customers"
        description="Who's ordering, how often, and how much they spend"
        action={
          <SecondaryButton onClick={exportToExcel} disabled={exporting}>
            <Download size={13} /> {exporting ? "Preparing…" : "Export to Excel"}
          </SecondaryButton>
        }
      />

      {exportError && (
        <p role="alert" style={{ ...textStyle, color: adminColors.danger }}>Couldn’t export customers: {exportError}</p>
      )}

      {/* ---- Customer Analytics ---- */}
      <Card style={{ marginBottom: 20 }}>
        <div style={{ display: "flex", gap: 28, flexWrap: "wrap" }}>
          <StatBlock icon={Users} value={statValue(stats?.totalCustomers)} label="Total Customers" color={adminColors.primary} />
          <StatBlock icon={UserPlus} value={statValue(stats?.newCustomers)} label="New (30 days)" color={adminColors.success} />
          <StatBlock icon={Repeat} value={statValue(stats?.repeatCustomers)} label="Repeat Customers" color={adminColors.warning} />
        </div>
      </Card>

      {/* ---- Search & page size ---- */}
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", justifyContent: "space-between", marginBottom: 12 }}>
        <div style={{ ...controlStyle, display: "flex", alignItems: "center", gap: 8, flex: "1 1 220px", maxWidth: 340 }}>
          <Search size={14} color={adminColors.textSecondary} />
          <input
            type="search"
            aria-label="Search customers by name or phone"
            placeholder="Search by name or phone"
            maxLength={100}
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            style={{ flex: 1, minWidth: 0, border: "none", outline: "none", fontFamily: bodyFont, fontSize: 13, color: adminColors.text }}
          />
        </div>
        <label style={{ ...textStyle, display: "flex", alignItems: "center", gap: 8 }}>
          Per page
          <select
            value={params.limit}
            onChange={(e) => setParams((p) => ({ ...p, limit: Number(e.target.value), page: 1 }))}
            style={{ ...controlStyle, color: adminColors.text }}
          >
            {PAGE_SIZES.map((size) => (
              <option key={size} value={size}>{size}</option>
            ))}
          </select>
        </label>
      </div>

      {loading && <p role="status" style={textStyle}>Loading…</p>}

      {error && (
        <Card>
          <div role="alert" style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
            <span style={{ ...textStyle, color: adminColors.danger }}>Couldn’t load customers: {error}</span>
            <SecondaryButton onClick={() => setReload((n) => n + 1)}>Retry</SecondaryButton>
          </div>
        </Card>
      )}

      {!loading && !error && customers.length === 0 && (
        <Card>
          <p style={{ ...textStyle, margin: 0 }}>
            {params.search
              ? `No customers match “${params.search}”.`
              : "No customer data yet — customers who share their name & phone at checkout will appear here."}
          </p>
        </Card>
      )}

      {!error && pagination && customers.length > 0 && (
        <div aria-busy={loading} style={{ opacity: loading ? 0.6 : 1 }}>
          <Card style={{ padding: 0 }}>
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <thead>
                  <tr style={{ textAlign: "left" }}>
                    {COLUMNS.map(({ label, sortKey }) => {
                      const active = sortKey === params.sortBy;
                      const SortIcon = !active ? ArrowUpDown : params.sortDir === "asc" ? ArrowUp : ArrowDown;
                      return (
                        <th
                          key={label}
                          aria-sort={active ? (params.sortDir === "asc" ? "ascending" : "descending") : undefined}
                          style={headerStyle}
                        >
                          {sortKey ? (
                            <button type="button" onClick={() => toggleSort(sortKey)} style={sortButtonStyle}>
                              {label}
                              <SortIcon size={11} opacity={active ? 1 : 0.45} />
                            </button>
                          ) : (
                            label
                          )}
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {customers.map((c) => (
                    <tr key={c.id}>
                      <td style={cellStyle}>{c.rank === null ? "—" : RANK_MEDALS[c.rank - 1] ?? `#${c.rank}`}</td>
                      <td style={{ ...cellStyle, fontWeight: 700 }}>{c.name}</td>
                      <td style={cellStyle}>{c.phone}</td>
                      <td style={cellStyle}>{c.totalOrders}</td>
                      <td style={cellStyle}>₹ {c.averageOrderValue}</td>
                      <td style={cellStyle}>{new Date(c.firstVisit).toLocaleDateString()}</td>
                      <td style={cellStyle}>{new Date(c.lastVisit).toLocaleDateString()}</td>
                      <td style={{ ...cellStyle, fontWeight: 800, color: adminColors.primary }}>₹ {c.totalSpent.toLocaleString("en-IN")}</td>
                      <td style={cellStyle}>
                        <SecondaryButton onClick={() => setSelected(c)}>History</SecondaryButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap", padding: "12px 16px" }}>
              <span style={textStyle}>
                Showing {rangeStart}–{rangeEnd} of {pagination.total} customers
              </span>
              <nav aria-label="Customer pages" style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                <SecondaryButton disabled={loading || pagination.page <= 1} onClick={() => goToPage(pagination.page - 1)}>
                  <ChevronLeft size={13} /> Previous
                </SecondaryButton>
                {pageNumbers(pagination.page, pagination.totalPages).map((p, i) =>
                  p === "gap" ? (
                    <span key={`gap-${i}`} style={textStyle}>…</span>
                  ) : (
                    <button
                      key={p}
                      type="button"
                      aria-current={p === pagination.page ? "page" : undefined}
                      disabled={loading}
                      onClick={() => goToPage(p)}
                      style={{
                        ...controlStyle,
                        minWidth: 36,
                        cursor: "pointer",
                        fontWeight: 600,
                        background: p === pagination.page ? adminColors.primary : "#FFFFFF",
                        color: p === pagination.page ? "#FFFFFF" : adminColors.text,
                      }}
                    >
                      {p}
                    </button>
                  )
                )}
                <SecondaryButton disabled={loading || pagination.page >= pagination.totalPages} onClick={() => goToPage(pagination.page + 1)}>
                  Next <ChevronRight size={13} />
                </SecondaryButton>
              </nav>
            </div>
          </Card>
        </div>
      )}

      {selected && <CustomerHistoryModal customer={selected} onClose={() => setSelected(null)} />}
    </div>
  );
}

const textStyle: React.CSSProperties = {
  fontFamily: bodyFont,
  fontSize: 13,
  color: adminColors.textSecondary,
};

const controlStyle: React.CSSProperties = {
  fontFamily: bodyFont,
  fontSize: 13,
  padding: "8px 12px",
  borderRadius: 10,
  border: `1px solid ${adminColors.border}`,
  background: "#FFFFFF",
};

const headerStyle: React.CSSProperties = {
  fontFamily: bodyFont,
  fontSize: 11,
  fontWeight: 700,
  color: adminColors.textSecondary,
  textTransform: "uppercase",
  letterSpacing: "0.04em",
  padding: "12px 16px",
  borderBottom: `1px solid ${adminColors.border}`,
};

const sortButtonStyle: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  padding: 0,
  border: "none",
  background: "none",
  font: "inherit",
  color: "inherit",
  textTransform: "inherit",
  letterSpacing: "inherit",
  whiteSpace: "nowrap",
  cursor: "pointer",
};

const cellStyle: React.CSSProperties = {
  fontFamily: bodyFont,
  fontSize: 13,
  color: adminColors.text,
  padding: "12px 16px",
  borderBottom: `1px solid ${adminColors.border}`,
};
