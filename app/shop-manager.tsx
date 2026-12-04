"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toBlob } from "html-to-image";
import {
  BarChart3,
  Check,
  CircleDollarSign,
  Eye,
  History,
  PackagePlus,
  Pencil,
  Printer,
  Plus,
  Search,
  ShoppingBag,
  Trash2,
  Users,
  Image as ImageIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Toaster } from "@/components/ui/sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

import { lensProducts, products } from "@/lib/products";
import { calculateOrderTotals, sumAmounts } from "@/lib/order-totals";
import { paidForStatus, settlesBalance } from "@/lib/payment";

const statuses = [
  "Chưa thanh toán",
  "Đã thanh toán",
  "Đang giao",
  "Hoàn thành",
  "Hủy đơn",
];
type Item = {
  id?: number;
  product: string;
  detail: string;
  quantity: number;
  unitPrice: number;
  discount: number;
};
type Order = {
  id: number;
  revision: number;
  orderCode: string;
  customerName: string;
  phone: string;
  address: string;
  salesChannel: string;
  paymentMethod: string;
  status: string;
  subtotal: number;
  discount: number;
  shippingFee: number;
  total: number;
  paid: number;
  debt: number;
  note: string;
  createdAt: string;
  completedAt?: string | null;
  items: (Item & { id: number; lineTotal: number })[];
};
const money = (value: number | string) =>
  typeof value === "number" && !Number.isSafeInteger(value) ? "—" :
  new Intl.NumberFormat("vi-VN", {
    style: "currency",
    currency: "VND",
    maximumFractionDigits: 0,
  }).format(typeof value === "string" ? BigInt(value) : value);
const VIETNAM_TIME_ZONE = "Asia/Ho_Chi_Minh";
const parseOrderDate = (value: string) => {
  const hasTimeZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  return new Date(hasTimeZone ? value : `${value.replace(" ", "T")}Z`);
};
const vietnamMonthKey = (value: Date) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: VIETNAM_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
  }).formatToParts(value);
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  return `${year}-${month}`;
};
const vietnamDate = (value: string) =>
  parseOrderDate(value).toLocaleDateString("vi-VN", {
    timeZone: VIETNAM_TIME_ZONE,
  });
function formatReportMonth(month: string) {
  const [year, number] = month.split("-");
  return `Tháng ${Number(number)} năm ${year}`;
}
const vietnamDateTime = (value: string) =>
  parseOrderDate(value).toLocaleString("vi-VN", {
    timeZone: VIETNAM_TIME_ZONE,
    hour12: false,
  });
const blankItem = (): Item => ({
  product: "Lens",
  detail: "",
  quantity: 1,
  unitPrice: 0,
  discount: 0,
});

export default function ShopManager({ canManageBackups }: { canManageBackups: boolean }) {
  const [tab, setTab] = useState("sale");
  const [editing, setEditing] = useState<Order | null>(null);
  const [historyOrder, setHistoryOrder] = useState<Order | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [allMonths, setAllMonths] = useState(true);
  const [reportMonth, setReportMonth] = useState("");
  const [restoring, setRestoring] = useState(false);
  const [invoiceId, setInvoiceId] = useState<number | null>(null);
  const invoiceOrder = orders.find(order => order.id === invoiceId);
  const [syncState, setSyncState] = useState<"loading" | "ok" | "failed">("loading");
  const createKey = useRef("");
  const submitLock = useRef(false);
  const [pendingStatuses, setPendingStatuses] = useState<Set<number>>(() => new Set());
  const [creatingInvoiceImage, setCreatingInvoiceImage] = useState(false);
  const invoiceRef = useRef<HTMLDivElement>(null);
  const [selectedMonth, setSelectedMonth] = useState(() => {
    return vietnamMonthKey(new Date());
  });
  const [customer, setCustomer] = useState({
    name: "",
    phone: "",
    address: "",
  });
  const [meta, setMeta] = useState({
    salesChannel: "Facebook",
    paymentMethod: "Chuyển khoản",
    status: "Chưa thanh toán",
    discount: 0,
    shippingFee: 0,
    paid: 0,
    note: "",
  });
  const [items, setItems] = useState<Item[]>([blankItem()]);
  const draft = useRef<{customer: typeof customer; meta: typeof meta; items: Item[]} | null>(null);

  const ordersRequest = useRef<AbortController | null>(null);
  const ordersTag = useRef("");
  const loadOrders = useCallback(async (background = false) => {
    if (background && ordersRequest.current) return;
    ordersRequest.current?.abort();
    const controller = new AbortController();
    ordersRequest.current = controller;
    const timeout = window.setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch("/api/orders", {
        cache: "no-store",
        signal: controller.signal,
        headers: ordersTag.current ? { "If-None-Match": ordersTag.current } : {},
      });
      if (controller.signal.aborted) return;
      if (response.status === 304) {
        setSyncState("ok");
        return;
      }
      const data = await response.json() as { error?: string; orders: Order[] };
      if (!response.ok) throw new Error(data.error);
      if (controller.signal.aborted) return;
      ordersTag.current = response.headers.get("ETag") ?? "";
      setOrders(data.orders);
      setSyncState("ok");
    } catch (error) {
      if (ordersRequest.current !== controller) return;
      setSyncState("failed");
      if (!background) toast.error(
        error instanceof Error ? error.message : "Không tải được đơn hàng",
      );
    } finally {
      window.clearTimeout(timeout);
      if (ordersRequest.current === controller) {
        ordersRequest.current = null;
        setLoading(false);
      }
    }
  }, []);
  useEffect(() => {
    void loadOrders();
    const refresh = () => {
      if (document.visibilityState === "visible" && navigator.onLine) void loadOrders(true);
    };
    const offline = () => {
      ordersRequest.current?.abort();
      setSyncState("failed");
    };
    window.addEventListener("offline", offline);
    const timer = window.setInterval(refresh, 5000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("offline", offline);
      window.removeEventListener("focus", refresh);
      ordersRequest.current?.abort();
      ordersRequest.current = null;
    };
  }, [loadOrders]);
  const calculated = useMemo(() => calculateOrderTotals(items, meta.discount, meta.shippingFee),
    [items, meta.discount, meta.shippingFee]);
  const subtotal = calculated?.subtotal ?? NaN;
  const total = calculated?.total ?? NaN;
  const paid = paidForStatus(meta.status, total, meta.paid);
  const debt = Math.max(0, total - paid);
  const validAmounts = !!calculated && Number.isSafeInteger(meta.paid) && meta.paid >= 0;
  const ordersByMonth = useMemo(() => {
    const groups = new Map<string, Order[]>();
    for (const order of orders) {
      const key = vietnamMonthKey(parseOrderDate(order.createdAt));
      const group = groups.get(key);
      if (group) group.push(order);
      else groups.set(key, [order]);
    }
    return groups;
  }, [orders]);
  const currentMonth = vietnamMonthKey(new Date());
  const periodOrders = reportMonth ? ordersByMonth.get(reportMonth) ?? [] : orders;
  const completedOrders = useMemo(() => orders
    .filter(order => order.status.trim() === "Hoàn thành")
    .map(order => ({ ...order, completionDate: parseOrderDate(order.completedAt ?? order.createdAt) }))
    .sort((a, b) => b.completionDate.getTime() - a.completionDate.getTime() || b.id - a.id), [orders]);
  const monthOrders = reportMonth
    ? completedOrders.filter(order => vietnamMonthKey(order.completionDate) === reportMonth)
    : completedOrders;
  const monthRevenue = sumAmounts(monthOrders, order => order.total);
  const monthPaid = sumAmounts(monthOrders, order => order.paid);
  const totalDebt = sumAmounts(periodOrders.filter(order => !["Hoàn thành", "Hủy đơn"].includes(order.status.trim())), order => order.debt);
  const unreconciled = monthOrders.filter(order => order.debt > 0);
  const historyOrders = allMonths ? orders : ordersByMonth.get(selectedMonth) ?? [];
  const reportPeriods = [
    { value: "", label: "Tất cả các tháng" },
    { value: currentMonth, label: "Tháng hiện tại" },
    ...Array.from(new Set([...ordersByMonth.keys(), ...completedOrders.map(order => vietnamMonthKey(order.completionDate))])).sort().reverse()
      .filter(month => month !== currentMonth)
      .map(month => ({ value: month, label: month.split("-").reverse().join("/") })),
  ];
  const filtered = historyOrders.filter((order) =>
    `${order.orderCode} ${order.customerName} ${order.phone}`
      .toLowerCase()
      .includes(search.toLowerCase()),
  );
  async function restoreBackup(file: File) {
    setRestoring(true);
    try {
      const response = await fetch("/api/backup", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: file,
      });
      if (!response.ok) {
        const data = await response.json() as { error?: string };
        throw new Error(data.error ?? "Không nhập được bản sao lưu.");
      }
      await loadOrders();
      toast.success("Đã nhập bản sao lưu.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Không nhập được bản sao lưu.");
    } finally {
      setRestoring(false);
    }
  }
  useEffect(() => {
    const context = (
      document as unknown as {
        modelContext?: {
          registerTool: (
            tool: unknown,
            options?: { signal: AbortSignal },
          ) => void | Promise<void>;
        };
      }
    ).modelContext;
    if (!context?.registerTool) return;
    const lifecycle = new AbortController();
    void Promise.resolve(
      context.registerTool(
        {
          name: "read_sales_summary",
          title: "Xem tổng quan bán hàng",
          description:
            "Đọc doanh thu và số đơn hoàn thành trong kỳ đang xem. Công nợ lấy từ đơn chưa hoàn thành và chưa hủy.",
          inputSchema: {
            type: "object",
            properties: {},
            additionalProperties: false,
          },
          annotations: { readOnlyHint: true, untrustedContentHint: false },
          execute: async () => ({
            monthRevenue,
            monthPaid,
            monthOrders: monthOrders.length,
            totalDebt,
            selectedMonth: reportMonth || "all",
          }),
        },
        { signal: lifecycle.signal },
      ),
    ).catch(() => undefined);
    return () => lifecycle.abort();
  }, [monthRevenue, monthPaid, monthOrders.length, totalDebt, reportMonth]);
  const updateItem = (index: number, patch: Partial<Item>) =>
    setItems((old) =>
      old.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  const reset = () => {
    setCustomer({ name: "", phone: "", address: "" });
    setMeta({
      salesChannel: "Facebook",
      paymentMethod: "Chuyển khoản",
      status: "Chưa thanh toán",
      discount: 0,
      shippingFee: 0,
      paid: 0,
      note: "",
    });
    setItems([blankItem()]);
  };
  function startEdit(order: Order) {
    draft.current = { customer, meta, items };
    setEditing(order);
    setCustomer({name: order.customerName, address: order.address, phone: order.phone});
    const {salesChannel, paymentMethod, status, discount, shippingFee, paid, note} = order;
    setMeta({salesChannel, paymentMethod, status, discount, shippingFee, paid, note});
    setItems(order.items.map(item => ({...item})));
    setTab("sale");
  }
  function finishEdit() {
    if (draft.current) {
      setCustomer(draft.current.customer);
      setMeta(draft.current.meta);
      setItems(draft.current.items);
      draft.current = null;
    }
    setEditing(null);
    setTab("history");
  }
  function resetCreateKey() {
    createKey.current = "";
    try { sessionStorage.removeItem("lee-lens-pending-create"); } catch { /* Storage is optional. */ }
  }
  const saveOrder = async () => {
    if (submitLock.current || !validAmounts) return;
    submitLock.current = true;
    setSaving(true);
    try {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (!editing) {
        if (!createKey.current) {
          try { createKey.current = sessionStorage.getItem("lee-lens-pending-create") ?? ""; } catch { /* Private browsing. */ }
          if (!createKey.current) {
            const date = new Date().toISOString().slice(2, 10).replaceAll("-", "");
            const random = Array.from(crypto.getRandomValues(new Uint8Array(8)), b => b.toString(16).padStart(2, "0")).join("");
            createKey.current = date + "-" + random.toUpperCase();
            try { sessionStorage.setItem("lee-lens-pending-create", createKey.current); } catch { /* Retry in this tab. */ }
          }
        }
        headers["Idempotency-Key"] = createKey.current;
      }
      const response = await fetch("/api/orders", {
        method: editing ? "PUT" : "POST",
        headers,
        body: JSON.stringify({
          ...(editing && {id: editing.id, revision: editing.revision}),
          customerName: customer.name,
          phone: customer.phone,
          address: customer.address,
          ...meta,
          paid,
          items,
        }),
      });
      const data = await response.json() as { error?: string; order: Order; alreadySaved?: boolean };
      if (!editing && data.alreadySaved) {
        resetCreateKey();
        setTab("history");
      }
      if (response.status === 409) await loadOrders();
      if (!response.ok) throw new Error(data.error);
      if (editing) {
        toast.success(`Đã cập nhật đơn ${data.order.orderCode}`);
        finishEdit();
        await loadOrders();
        return;
      }
      resetCreateKey();
      setOrders(current => [data.order, ...current.filter(order => order.id !== data.order.id)]);
      setInvoiceId(data.order.id);
      toast.success(`Đã lưu đơn ${data.order.orderCode}`);
      reset();
      await loadOrders();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Không lưu được đơn hàng",
      );
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  };
  const updateOrderStatus = async (orderToUpdate: Order, status: string) => {
    const {id, revision} = orderToUpdate;
    setPendingStatuses(current => new Set(current).add(id));
    try {
      const response = await fetch("/api/orders", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, revision, status }),
      });
      const data = await response.json() as { error?: string; order: Order };
      if (!response.ok) throw new Error(data.error);
      setOrders((current) =>
        current.map((order) =>
          order.id === id
            ? {
                ...order,
                revision: data.order.revision,
                status: data.order.status,
                paid: data.order.paid,
                debt: data.order.debt,
              }
            : order,
        ),
      );
      toast.success(
        status.trim() === "Hoàn thành"
          ? "Đã hoàn thành đơn — doanh thu đã cập nhật"
          : "Đã cập nhật trạng thái đơn",
      );
      await loadOrders();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Không cập nhật được đơn hàng",
      );
      await loadOrders();
    } finally {
      setPendingStatuses(current => {
        const remaining = new Set(current);
        remaining.delete(id);
        return remaining;
      });
    }
  };
  const deleteOrder = async ({id, orderCode, revision}: Order) => {
    try {
      const response = await fetch(`/api/orders?id=${id}&revision=${revision}`, {
        method: "DELETE",
      });
      const data = await response.json() as { error?: string };
      if (!response.ok) throw new Error(data.error);
      toast.success(`Đã xóa đơn ${orderCode}`);
      await loadOrders();
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Không xóa được đơn hàng",
      );
      await loadOrders();
    }
  };
  const copyInvoiceImage = async (order: Order) => {
    const invoice = invoiceRef.current;
    if (!invoice) return;
    setCreatingInvoiceImage(true);
    try {
      const renderImage = async () => {
        await document.fonts.ready;
        const blob = await toBlob(invoice, {
          backgroundColor: "#ffffff",
          pixelRatio: 2,
          width: invoice.offsetWidth,
          height: invoice.scrollHeight,
        });
        if (!blob || !blob.size) throw new Error("Không tạo được ảnh hóa đơn");
        return blob;
      };
      const image = renderImage();
      if (navigator.clipboard?.write && "ClipboardItem" in window) {
        try {
          await navigator.clipboard.write([new ClipboardItem({ "image/png": image })]);
          toast.success("Đã sao chép ảnh hóa đơn");
          return;
        } catch {
          // Browsers can deny clipboard access even when the API exists.
        }
      }
      const imageUrl = URL.createObjectURL(await image);
      const link = document.createElement("a");
      link.href = imageUrl;
      link.download = `Lee-Lens-${order.orderCode}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(imageUrl), 60000);
      toast.success("Đã tải ảnh hóa đơn");
    } catch {
      toast.error("Không thể tạo ảnh hóa đơn. Vui lòng thử lại.");
    } finally {
      setCreatingInvoiceImage(false);
    }
  };

  return (
    <main className="app-shell min-h-screen text-slate-950">
      <header className="topbar sticky top-0 z-30">
        <div className="mx-auto flex max-w-[1500px] items-center justify-between px-4 py-3.5 md:px-8">
          <div className="flex items-center gap-3.5">
            <span className="brand-mark grid size-11 place-items-center text-white">
              <Eye size={23} />
            </span>
            <div>
              <div className="flex items-baseline gap-2">
                <h1 className="text-xl font-black tracking-[-0.04em]">
                  LEE LENS
                </h1>
                <span className="brand-chip hidden sm:inline-flex">STUDIO</span>
              </div>
              <p className="mt-0.5 text-xs font-semibold tracking-wide text-slate-500">
                Bán hàng &amp; doanh thu
              </p>
            </div>
          </div>
          <div role="status" className="sync-pill flex items-center gap-2 px-2 py-2 text-xs font-bold sm:px-3.5 sm:text-sm">
            <span className={`size-2 rounded-full ${syncState === "ok" ? "bg-emerald-500" : "bg-amber-500"}`} />
            {syncState === "ok" ? "Dữ liệu đã đồng bộ" : syncState === "loading" ? "Đang tải đơn…" : "Chưa đồng bộ được"}
          </div>
        </div>
      </header>
      <div className="content-shell mx-auto max-w-[1440px] px-4 py-6 md:px-8 md:py-8">
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList className="nav-tabs mb-6 grid h-auto w-full grid-cols-3 p-1.5 md:w-[560px]">
            <TabsTrigger value="sale" className="gap-2 rounded-xl py-3">
              <ShoppingBag size={17} />
              {editing ? "Sửa đơn" : "Tạo đơn"}
            </TabsTrigger>
            <TabsTrigger value="history" disabled={!!editing} className="gap-2 rounded-xl py-3">
              <History size={17} />
              Lịch sử
            </TabsTrigger>
            <TabsTrigger value="dashboard" disabled={!!editing} className="gap-2 rounded-xl py-3">
              <BarChart3 size={17} />
              Doanh thu
            </TabsTrigger>
          </TabsList>
          <TabsContent value="sale">
            {editing && <div className="panel mb-4 flex items-center justify-between gap-3 p-4">
              <h2 className="font-bold">Sửa đơn {editing.orderCode}</h2>
              <Button variant="outline" disabled={saving} onClick={finishEdit}>Hủy chỉnh sửa</Button>
            </div>}
            <div className="sale-layout grid gap-5 xl:grid-cols-[minmax(0,1fr)_360px]">
              <section className="space-y-5">
                <div className="customer-card panel">
                  <div className="section-title">
                    <span className="section-icon">
                      <Users size={18} />
                    </span>
                    <div>
                      <h2>Thông tin khách hàng</h2>
                    </div>
                  </div>
                  <div className="customer-grid grid gap-4 md:grid-cols-3">
                    <Field label="Tên khách hàng *">
                      <Input
                        value={customer.name}
                        onChange={(e) =>
                          setCustomer({ ...customer, name: e.target.value })
                        }
                        placeholder="Nguyễn Thị Mai"
                      />
                    </Field>
                    <Field label="Số điện thoại">
                      <Input
                        value={customer.phone}
                        onChange={(e) =>
                          setCustomer({ ...customer, phone: e.target.value })
                        }
                        placeholder="09xxxxxxxx"
                        inputMode="tel"
                      />
                    </Field>
                    <Field label="Địa chỉ">
                      <Input
                        value={customer.address}
                        onChange={(e) =>
                          setCustomer({ ...customer, address: e.target.value })
                        }
                        placeholder="Địa chỉ giao hàng"
                      />
                    </Field>
                  </div>
                </div>
                <div className="product-card panel overflow-hidden p-0">
                  <div className="product-toolbar section-title border-b border-slate-200/80 px-5 py-4">
                    <span className="section-icon">
                      <PackagePlus size={18} />
                    </span>
                    <div>
                      <h2>Sản phẩm</h2>
                    </div>
                    <Button
                      className="add-item-btn ml-auto"
                      size="sm"
                      variant="outline"
                      onClick={() => setItems([...items, blankItem()])}
                    >
                      <Plus size={16} />
                      Thêm sản phẩm
                    </Button>
                  </div>
                  <div className="product-table-head product-head hidden items-center gap-3 px-5 py-3 text-xs font-extrabold uppercase tracking-[0.08em] text-slate-500 md:grid">
                    <span>Sản phẩm</span>
                    <span>Độ cận</span>
                    <span>SL</span>
                    <span>Đơn giá</span>
                    <span>Giảm giá</span>
                    <span />
                  </div>
                  <div className="divide-y divide-slate-100">
                    {items.map((item, index) => (
                      <div
                        key={index}
                        className="product-row grid items-start gap-3 px-5 py-5"
                      >
                        <div className="product-cell" data-label="Sản phẩm">
                          <select
                            className="control"
                            value={item.product}
                            onChange={(e) =>
                              updateItem(index, {
                                product: e.target.value,
                                detail:
                                  lensProducts.includes(e.target.value) ? item.detail : "",
                              })
                            }
                          >
                            {!products.includes(item.product) && <option>{item.product}</option>}
                            {products.map((product) => (
                              <option key={product}>{product}</option>
                            ))}
                          </select>
                        </div>
                        <div className="product-cell" data-label="Độ cận">
                          <Input
                            type="text"
                            inputMode="decimal"
                            value={item.detail}
                            disabled={!lensProducts.includes(item.product)}
                            onChange={(e) =>
                              updateItem(index, { detail: e.target.value })
                            }
                            placeholder={
                              lensProducts.includes(item.product)
                                ? "VD: -2.00"
                                : "Không áp dụng"
                            }
                            aria-label={`Độ cận sản phẩm ${index + 1}`}
                          />
                        </div>
                        <div className="product-cell" data-label="Số lượng">
                          <Input
                            type="number"
                            min="1"
                            value={item.quantity}
                            onChange={(e) =>
                              updateItem(index, {
                                quantity: Number(e.target.value),
                              })
                            }
                          />
                        </div>
                        <div className="product-cell" data-label="Đơn giá">
                          <Input
                            type="number"
                            min="0"
                            value={item.unitPrice || ""}
                            onChange={(e) =>
                              updateItem(index, {
                                unitPrice: Number(e.target.value),
                              })
                            }
                            placeholder="0"
                          />
                        </div>
                        <div className="product-cell" data-label="Giảm giá">
                          <Input
                            type="number"
                            min="0"
                            value={item.discount || ""}
                            onChange={(e) =>
                              updateItem(index, {
                                discount: Number(e.target.value),
                              })
                            }
                            placeholder="0"
                          />
                        </div>
                        <Button
                          aria-label="Xóa sản phẩm"
                          variant="ghost"
                          size="icon"
                          className="product-delete delete-btn text-slate-400 hover:text-red-600"
                          disabled={items.length === 1}
                          onClick={() =>
                            setItems(items.filter((_, i) => i !== index))
                          }
                        >
                          <Trash2 size={18} />
                        </Button>
                        <div className="product-row-total line-total">
                          <span>Thành tiền</span>
                          <strong>
                            {money(calculated?.lines[index].lineTotal ?? NaN)}
                          </strong>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </section>
              <aside className="payment-card receipt-card panel h-fit xl:sticky xl:top-28">
                <div className="section-title">
                  <span className="section-icon warm">
                    <CircleDollarSign size={19} />
                  </span>
                  <div>
                    <h2>Thanh toán</h2>
                  </div>
                </div>
                <div className="space-y-4">
                  <div className="payment-grid grid gap-3 sm:grid-cols-2">
                    <SelectField
                      label="Kênh bán"
                      value={meta.salesChannel}
                      onChange={(value) =>
                        setMeta({ ...meta, salesChannel: value })
                      }
                      options={[
                        "Facebook",
                        "TikTok",
                        "Shopee",
                        "Cửa hàng",
                        "Khác",
                      ]}
                    />
                    <SelectField
                      label="Phương thức"
                      value={meta.paymentMethod}
                      onChange={(value) =>
                        setMeta({ ...meta, paymentMethod: value })
                      }
                      options={["Tiền mặt", "Chuyển khoản", "COD"]}
                    />
                  </div>
                  <div className="payment-grid grid gap-3 sm:grid-cols-2">
                    <div className="sm:col-span-2">
                      <SelectField
                        label="Trạng thái thanh toán"
                        value={meta.status}
                        onChange={(value) => setMeta({ ...meta, status: value })}
                        options={editing ? statuses : ["Chưa thanh toán", "Đã thanh toán"]}
                      />
                    </div>
                  </div>
                  <div className="payment-grid grid gap-3 sm:grid-cols-2">
                    <NumberField
                      label="Giảm giá"
                      value={meta.discount}
                      onChange={(value) =>
                        setMeta({ ...meta, discount: value })
                      }
                    />
                    <NumberField
                      label="Phí ship"
                      value={meta.shippingFee}
                      onChange={(value) =>
                        setMeta({ ...meta, shippingFee: value })
                      }
                    />
                  </div>
                  <div className="receipt-lines my-4 space-y-2.5 py-4 text-sm">
                    <Row label="Tiền hàng" value={money(subtotal)} />
                    <Row label="Giảm giá" value={`-${money(meta.discount)}`} />
                    <Row
                      label="Phí giao hàng"
                      value={money(meta.shippingFee)}
                    />
                  </div>
                  <div className="total-card p-5 text-white">
                    <p className="text-sm font-semibold text-blue-100">
                      Khách cần thanh toán
                    </p>
                    <p className="mt-1.5 text-3xl font-black tracking-[-0.04em]">
                      {money(total)}
                    </p>
                    <div className="lens-orbit" />
                  </div>
                  <NumberField
                    label="Đã cọc / đã trả"
                    value={Number.isFinite(paid) ? paid : meta.paid}
                    onChange={(value) => setMeta({ ...meta, paid: value })}
                  />
                  <div className="debt-row">
                    <Row
                      label={debt === 0 ? "Đã thanh toán đủ" : "Còn thiếu"}
                      value={money(debt)}
                      alert={debt > 0}
                    />
                  </div>
                  {editing && <Field label="Ghi chú"><Input value={meta.note} onChange={e => setMeta({...meta, note: e.target.value})} /></Field>}
                  {!validAmounts && <p role="alert">Kiểm tra số lượng nguyên dương và số tiền nguyên theo đồng trong giới hạn tính chính xác.</p>}
                  <Button
                    className="save-order-btn mt-1 h-13 w-full text-base font-extrabold"
                    onClick={saveOrder}
                    disabled={saving || !validAmounts}
                  >
                    {saving ? (
                      "Đang lưu đơn..."
                    ) : (
                      <>
                        <Check size={19} />
                        {editing ? "Lưu thay đổi" : "Lưu đơn & tạo hóa đơn"}
                      </>
                    )}
                  </Button>
                </div>
              </aside>
            </div>
          </TabsContent>
          <TabsContent value="history">
            {canManageBackups && <section className="panel mb-4 flex flex-wrap items-center gap-4 p-5">
              <h2 className="font-bold">Sao lưu &amp; phục hồi</h2>
              <a className="underline" href="/api/backup" download="Lee-Lens-backup.json">Tải bản sao lưu</a>
              {orders.length === 0 && !loading && (
                <label className="flex flex-wrap items-center gap-2">
                  {restoring ? "Đang nhập…" : "Nhập bản sao lưu vào shop trống"}
                  <input type="file" accept=".json,application/json" disabled={restoring}
                    onChange={event => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = "";
                      if (file) void restoreBackup(file);
                    }} />
                </label>
              )}
            </section>}
            <section className="panel overflow-hidden p-0">
              <div className="history-head flex flex-col gap-3 border-b border-slate-200/80 p-6 md:flex-row md:items-center md:justify-between">
                <div>
                  <p className="eyebrow">Đơn hàng</p>
                  <h2 className="text-2xl font-black tracking-tight">
                    Lịch sử bán hàng
                  </h2>
                  <p className="mt-1 text-sm font-medium text-slate-500">
                    {historyOrders.length} đơn · {allMonths ? "Tất cả các tháng" : formatReportMonth(selectedMonth)}
                  </p>
                </div>
                <div className="history-filters flex flex-col gap-2 sm:flex-row">
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={allMonths} onChange={e => setAllMonths(e.target.checked)} />
                    Tất cả các tháng
                  </label>
                  <Input
                    type="month"
                    className="month-input"
                    disabled={allMonths}
                    value={selectedMonth}
                    onChange={(e) => setSelectedMonth(e.target.value)}
                    aria-label="Chọn tháng xem lịch sử"
                  />
                  <div className="relative">
                    <Search
                      className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400"
                      size={18}
                    />
                    <Input
                      className="search-input w-full pl-11 md:w-72"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Tìm mã đơn, tên hoặc SĐT"
                    />
                  </div>
                </div>
              </div>
              <div className="history-table-wrap overflow-x-auto">
                <table className="orders-table w-full min-w-[980px] text-left">
                  <thead>
                    <tr className="text-xs uppercase tracking-[0.08em] text-slate-500">
                      <Th>Mã đơn</Th>
                      <Th>Khách hàng</Th>
                      <Th>Sản phẩm</Th>
                      <Th>Tổng tiền</Th>
                      <Th>Đã trả</Th>
                      <Th>Còn thiếu</Th>
                      <Th>Trạng thái</Th>
                      <Th>Ngày tạo</Th>
                      <Th>Thao tác</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {loading ? (
                      <tr>
                        <td
                          colSpan={9}
                          className="p-10 text-center text-slate-500"
                        >
                          Đang tải dữ liệu...
                        </td>
                      </tr>
                    ) : filtered.length === 0 ? (
                      <tr>
                        <td
                          colSpan={9}
                          className="p-10 text-center text-slate-500"
                        >
                          Chưa có đơn hàng phù hợp.
                        </td>
                      </tr>
                    ) : (
                      filtered.map((order) => (
                        <tr key={order.id} className="order-row">
                          <Td label="Mã đơn">
                            <span className="order-code">
                              {order.orderCode}
                            </span>
                          </Td>
                          <Td label="Khách hàng">
                            <p className="font-bold">{order.customerName}</p>
                            <p className="text-xs text-slate-500">
                              {order.phone || "Không có SĐT"}
                            </p>
                          </Td>
                          <Td label="Sản phẩm">
                            {order.items
                              .map(
                                (item) =>
                                  `${item.product}${
                                    lensProducts.includes(item.product) && item.detail
                                      ? ` (${item.detail})`
                                      : ""
                                  } ×${item.quantity}`,
                              )
                              .join(", ")}
                          </Td>
                          <Td label="Tổng tiền" strong>
                            {money(order.total)}
                          </Td>
                          <Td label="Đã trả">{money(order.paid)}</Td>
                          <Td label="Còn thiếu" alert={order.debt > 0}>
                            {money(order.debt)}
                            {settlesBalance(order.status) && order.debt > 0 && (
                              <small className="block">Cần đối chiếu số tiền đã thu trong mục Sửa đơn.</small>
                            )}
                          </Td>
                          <Td label="Trạng thái">
                            <select
                              className={`history-status-select ${order.status === "Hoàn thành" || order.status === "Đã thanh toán" ? "ok" : order.status === "Hủy đơn" ? "cancel" : "pending"}`}
                              disabled={pendingStatuses.has(order.id)}
                              value={order.status}
                              onChange={(event) =>
                                updateOrderStatus(order, event.target.value)
                              }
                              aria-label={`Trạng thái đơn ${order.orderCode}`}
                            >
                              {statuses.map((status) => (
                                <option key={status}>{status}</option>
                              ))}
                            </select>
                          </Td>
                          <Td label="Ngày tạo">
                            {vietnamDate(order.createdAt)}
                          </Td>
                          <Td label="Thao tác">
                            <div className="order-actions flex flex-col items-start gap-2">
                              <Button variant="outline" size="sm" onClick={() => startEdit(order)}>
                                <Pencil size={15} /> Sửa đơn
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                className="print-order-btn"
                                disabled={pendingStatuses.has(order.id)}
                                onClick={() => setInvoiceId(order.id)}
                              >
                                <Printer size={15} />
                                In đơn
                              </Button>
                              <Button variant="outline" size="sm" onClick={() => setHistoryOrder(order)}>
                                <History size={15} /> Lịch sử sửa
                              </Button>
                              {order.status === "Hủy đơn" && (
                                <AlertDialog>
                                  <AlertDialogTrigger asChild>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      className="delete-order-btn"
                                    >
                                      <Trash2 size={15} />
                                      Xóa đơn
                                    </Button>
                                  </AlertDialogTrigger>
                                  <AlertDialogContent>
                                    <AlertDialogHeader>
                                      <AlertDialogTitle>
                                        Xóa đơn {order.orderCode}?
                                      </AlertDialogTitle>
                                      <AlertDialogDescription>
                                        Đơn đã hủy sẽ được ẩn khỏi lịch sử bán hàng và vẫn có trong bản sao lưu.
                                      </AlertDialogDescription>
                                    </AlertDialogHeader>
                                    <AlertDialogFooter>
                                      <AlertDialogCancel>
                                        Giữ lại
                                      </AlertDialogCancel>
                                      <AlertDialogAction
                                        variant="destructive"
                                        onClick={() =>
                                          deleteOrder(order)
                                        }
                                      >
                                        Xóa đơn
                                      </AlertDialogAction>
                                    </AlertDialogFooter>
                                  </AlertDialogContent>
                                </AlertDialog>
                              )}
                            </div>
                          </Td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </TabsContent>
          <TabsContent value="dashboard">
            <div className="revenue-toolbar mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="eyebrow">{reportMonth ? "Báo cáo theo tháng" : "Báo cáo doanh thu"}</p>
                <h2 className="text-xl font-black">{reportMonth ? formatReportMonth(reportMonth) : "Tất cả các tháng"}</h2>
                <p className="mt-1 text-sm text-slate-500">
                  Doanh thu được tính vào tháng đơn chuyển sang Hoàn thành, theo giờ Việt Nam.
                </p>
              </div>
              <Input
                type="month"
                className="month-input"
                value={reportMonth}
                onChange={(e) => setReportMonth(e.target.value)}
                aria-label="Chọn tháng xem doanh thu"
              />
            </div>
            <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Kỳ báo cáo">
              {reportPeriods.map(period => (
                <button type="button" className="report-period" key={period.label}
                  aria-pressed={reportMonth === period.value}
                  onClick={() => setReportMonth(period.value)}>
                  {period.label}
                </button>
              ))}
            </div>
            <div className="grid gap-4 md:grid-cols-3">
              <Metric
                icon={<CircleDollarSign />}
                label="Doanh thu đơn hoàn thành"
                value={money(monthRevenue)}
                tone="blue"
              />
              <Metric
                icon={<ShoppingBag />}
                label="Đơn hoàn thành"
                value={`${monthOrders.length} đơn`}
                tone="green"
              />
              <Metric
                icon={<History />}
                label={reportMonth ? "Còn thiếu trong tháng" : "Tổng còn thiếu"}
                value={money(totalDebt)}
                tone="red"
              />
            </div>
            {unreconciled.length > 0 && <p className="mt-3 text-sm text-amber-800">
              {unreconciled.length} đơn hoàn thành trong kỳ còn ghi số dư {money(sumAmounts(unreconciled, order => order.debt))} cần đối chiếu với tiền đã thu.
            </p>}
            <div className="mt-5 grid gap-5 lg:grid-cols-[1fr_380px]">
              <section className="panel">
                <div className="section-title">
                  <BarChart3 size={20} />
                  <h2>Đơn hoàn thành{reportMonth ? " trong tháng" : ""} ({monthOrders.length})</h2>
                </div>
                <div className="space-y-3">
                  {monthOrders.map((order) => (
                    <div
                      key={order.id}
                      className="flex items-center gap-3 rounded-xl border border-slate-100 p-3"
                    >
                      <div className="grid size-10 place-items-center rounded-xl bg-blue-50 font-bold text-blue-700">
                        {order.customerName.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-semibold">
                          {order.customerName}
                        </p>
                        <p className="text-xs text-slate-500">
                          {order.orderCode} · Hoàn thành {order.completionDate.toLocaleDateString("vi-VN", {timeZone: VIETNAM_TIME_ZONE})}
                        </p>
                      </div>
                      <p className="font-extrabold">{money(order.total)}</p>
                    </div>
                  ))}
                  {!monthOrders.length && (
                    <p className="py-10 text-center text-slate-500">
                      {loading ? "Đang tải đơn hàng…" : "Chưa có đơn hoàn thành trong kỳ này."}
                    </p>
                  )}
                </div>
              </section>
              <section className="panel">
                <div className="section-title">
                  <ShoppingBag size={20} />
                  <h2>Cơ cấu sản phẩm</h2>
                </div>
                <ProductBreakdown orders={monthOrders} />
              </section>
            </div>
          </TabsContent>
        </Tabs>
      </div>
      <Dialog
        open={Boolean(invoiceOrder)}
        onOpenChange={(open) => !open && setInvoiceId(null)}
      >
        <DialogContent className="invoice-dialog max-h-[92vh] max-w-2xl overflow-y-auto p-0">
          <DialogHeader className="sr-only">
            <DialogTitle>Hóa đơn Lee Lens</DialogTitle>
            <DialogDescription>
              Xem, sao chép hoặc in hóa đơn gửi khách hàng.
            </DialogDescription>
          </DialogHeader>
          {invoiceOrder && (
            <div ref={invoiceRef} className="invoice-capture">
              <Invoice order={invoiceOrder} />
            </div>
          )}
          {invoiceOrder && (
            <DialogFooter className="invoice-actions border-t border-slate-200 bg-slate-50 p-4 sm:justify-between">
              <Button
                variant="outline"
                disabled={creatingInvoiceImage}
                onClick={() => copyInvoiceImage(invoiceOrder)}
              >
                <ImageIcon size={17} />
                {creatingInvoiceImage ? "Đang tạo ảnh..." : "Sao chép ảnh"}
              </Button>
              <Button onClick={() => window.print()}>
                <Printer size={17} />
                In hóa đơn
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
      {invoiceOrder && createPortal(
        <div className="invoice-paper"><Invoice order={invoiceOrder} /></div>,
        document.body,
      )}
      {historyOrder && <OrderHistory order={historyOrder} onClose={() => setHistoryOrder(null)} />}
      <Toaster richColors position="top-right" />
    </main>
  );
}

type HistoryEntry = {id: number; phase: string; createdAt: string; snapshot: Order & {deletedAt?: string | null}};

function OrderHistory({order, onClose}: {order: Order; onClose: () => void}) {
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/orders?history=${order.id}`, {cache: "no-store", signal: controller.signal});
        if (!response.ok) throw new Error("Không tải được lịch sử sửa.");
        const data = await response.json() as {history: HistoryEntry[]};
        setEntries(data.history);
      } catch {
        if (!controller.signal.aborted) setError("Không tải được lịch sử sửa.");
      }
    }
    void load();
    return () => controller.abort();
  }, [order.id]);
  return <Dialog open onOpenChange={open => {if (!open) onClose();}}>
    <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
      <DialogHeader><DialogTitle>Lịch sử sửa {order.orderCode}</DialogTitle>
        <DialogDescription>Các phiên bản đã lưu, mới nhất ở trên.</DialogDescription></DialogHeader>
      {error || (entries === null ? "Đang tải…" : entries.length === 0 && "Chưa có lịch sử sửa.")}
      {entries?.map(({id, phase, createdAt, snapshot: s}) => <details key={id} className="rounded-lg border p-3">
        <summary className="cursor-pointer font-semibold">{phase === "before" ? "Trước thay đổi" : "Sau thay đổi"} · {vietnamDateTime(createdAt)}</summary>
        <div className="mt-2 space-y-1 text-sm">
          <p>{s.customerName} · {s.phone} · {s.address}</p>
          <p>{s.deletedAt ? "Đã xóa" : s.status} · {s.salesChannel} · {s.paymentMethod}</p>
          {s.items.map((i, n) => <p key={n}>{i.product} {i.detail} × {i.quantity} · {money(i.unitPrice)} · Giảm {money(i.discount)}</p>)}
          <p>Giảm giá {money(s.discount)} · Phí ship {money(s.shippingFee)}</p>
          <p>Tổng {money(s.total)} · Đã trả {money(s.paid)} · Còn thiếu {money(s.debt)}</p>
          {s.note && <p>{s.note}</p>}
        </div>
      </details>)}
    </DialogContent>
  </Dialog>;
}

function Invoice({ order }: { order: Order }) {
  const statusClass = {
    "Đã thanh toán": "invoice-paid",
    "Hoàn thành": "invoice-paid",
    "Chưa thanh toán": "invoice-due",
    "Hủy đơn": "invoice-due",
  }[order.status];
  return (
    <article className="invoice-print bg-white text-slate-900">
      <div className="invoice-accent" />
      <div className="invoice-body">
        <header className="invoice-header flex items-start justify-between gap-5">
          <div className="flex items-center gap-3">
            <span className="invoice-brand-mark grid size-11 place-items-center text-white">
              <Eye size={23} />
            </span>
            <div>
              <p className="invoice-brand-name">LEE LENS</p>
              <p className="invoice-subtitle">PHIẾU XÁC NHẬN ĐƠN HÀNG</p>
            </div>
          </div>
          <div className="invoice-code-block text-right">
            <p>MÃ ĐƠN HÀNG</p>
            <strong>{order.orderCode}</strong>
            <span>{vietnamDateTime(order.createdAt)}</span>
          </div>
        </header>

        <section className="invoice-meta-grid">
          <div className="invoice-info-card invoice-customer-card">
            <p className="invoice-section-label">THÔNG TIN KHÁCH HÀNG</p>
            <strong className="invoice-customer-name">
              {order.customerName}
            </strong>
            <div className="invoice-info-lines">
              <p>
                <span>Số điện thoại</span>
                <strong>{order.phone || "—"}</strong>
              </p>
              <p>
                <span>Địa chỉ</span>
                <strong>{order.address || "—"}</strong>
              </p>
            </div>
          </div>
          <div className="invoice-info-card">
            <p className="invoice-section-label">THANH TOÁN</p>
            <div className="invoice-info-lines">
              <p>
                <span>Phương thức</span>
                <strong>{order.paymentMethod}</strong>
              </p>
              <p>
                <span>Kênh bán</span>
                <strong>{order.salesChannel}</strong>
              </p>
              <p>
                <span>Trạng thái</span>
                <strong className={statusClass}>{order.status}</strong>
              </p>
            </div>
          </div>
        </section>

        <section className="invoice-products">
          <p className="invoice-section-label">CHI TIẾT SẢN PHẨM</p>
          <div className="invoice-items">
            <div className="invoice-item invoice-item-head">
              <span>Sản phẩm</span>
              <span>SL</span>
              <span>Đơn giá</span>
              <span>Giảm</span>
              <span>Thành tiền</span>
            </div>
            {order.items.map((item) => (
              <div className="invoice-item" key={item.id}>
                <div className="invoice-product-name">
                  <strong>{item.product}</strong>
                  {lensProducts.includes(item.product) && item.detail && (
                    <span>Độ cận: {item.detail}</span>
                  )}
                </div>
                <span>{item.quantity}</span>
                <span>{money(item.unitPrice)}</span>
                <span>
                  {item.discount > 0 ? `-${money(item.discount)}` : "—"}
                </span>
                <strong>{money(item.lineTotal)}</strong>
              </div>
            ))}
          </div>
        </section>

        <section className="invoice-bottom-grid">
          <div className="invoice-note">
            <p className="invoice-section-label">GHI CHÚ</p>
            <p>
              {order.note ||
                "Vui lòng kiểm tra thông tin đơn hàng trước khi nhận hàng."}
            </p>
          </div>
          <div className="invoice-summary">
            <Row label="Tiền hàng" value={money(order.subtotal)} />
            <Row
              label="Giảm giá đơn hàng"
              value={`-${money(order.discount)}`}
            />
            <Row label="Phí giao hàng" value={money(order.shippingFee)} />
            <div className="invoice-grand-total">
              <span>TỔNG THANH TOÁN</span>
              <strong>{money(order.total)}</strong>
            </div>
            <Row label="Đã cọc / đã trả" value={money(order.paid)} />
            <Row
              label="Còn thiếu"
              value={money(order.debt)}
              alert={order.debt > 0}
            />
          </div>
        </section>
        <footer className="invoice-footer">
          <strong>Cảm ơn bạn đã tin chọn Lee Lens!</strong>
          <span>Phiếu được tạo tự động theo thông tin đơn hàng đã lưu.</span>
        </footer>
      </div>
    </article>
  );
}

function Field({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <label className="form-field block min-w-0 space-y-2">
      <span className="form-label block text-sm font-bold text-slate-700">
        {label}
      </span>
      <span className="form-control-wrap block min-w-0">{children}</span>
    </label>
  );
}
function SelectField({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: string[];
}) {
  return (
    <Field label={label}>
      <select
        className="control"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      >
        {!options.includes(value) && <option>{value}</option>}
        {options.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    </Field>
  );
}
function NumberField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <Field label={label}>
      <Input
        type="number"
        min="0"
        value={value || ""}
        onChange={(e) => onChange(Number(e.target.value))}
        placeholder="0"
      />
    </Field>
  );
}
function Row({
  label,
  value,
  alert = false,
}: {
  label: string;
  value: string;
  alert?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className={alert ? "font-bold text-red-600" : "text-slate-600"}>
        {label}
      </span>
      <strong className={alert ? "text-red-600" : "text-slate-950"}>
        {value}
      </strong>
    </div>
  );
}
function Th({ children }: { children: React.ReactNode }) {
  return <th className="px-5 py-3 font-bold">{children}</th>;
}
function Td({
  children,
  strong = false,
  alert = false,
  label,
}: {
  children: React.ReactNode;
  strong?: boolean;
  alert?: boolean;
  label?: string;
}) {
  return (
    <td
      data-label={label}
      className={`px-5 py-4 text-sm ${strong ? "font-extrabold" : ""} ${alert ? "font-bold text-red-600" : ""}`}
    >
      {children}
    </td>
  );
}
function Metric({
  icon,
  label,
  value,
  tone,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  tone: string;
}) {
  return (
    <div className={`metric ${tone}`}>
      <div className="metric-icon">{icon}</div>
      <div>
        <p>{label}</p>
        <strong>{value}</strong>
      </div>
    </div>
  );
}
function ProductBreakdown({ orders }: { orders: Order[] }) {
  const lines = orders.flatMap(order => order.items);
  const counts = products.map((product) => ({
    product,
    count: sumAmounts(lines.filter(item => item.product === product), item => item.quantity),
  }));
  const max = Math.max(1, ...counts.map(item => Number(item.count)));
  return (
    <div className="space-y-4">
      {counts.map((item) => (
        <div key={item.product}>
          <div className="mb-1.5 flex justify-between text-sm">
            <span className="font-semibold">{item.product}</span>
            <strong>{item.count}</strong>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-slate-100">
            <div
              className="h-full rounded-full bg-[#ef7f5a]"
              style={{ width: `${(Number(item.count) / max) * 100}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}
