import { checkSalesRequest } from "../../../lib/shop-access";
import { and, desc, eq, getTableColumns, isNull, sql } from "drizzle-orm";
import { getDb } from "../../../db";
import { orderItems, orders, versions } from "../../../db/schema";

import { z } from "zod";

type ItemInput = {
  product?: string;
  detail?: string;
  quantity?: number;
  unitPrice?: number;
  discount?: number;
};
function message(error: unknown) {
  const text =
    error instanceof Error ? error.message : "Không thể xử lý dữ liệu";
  return text.includes("no such table")
    ? "Kho dữ liệu đang được khởi tạo. Vui lòng thử lại sau ít phút."
    : text;
}

export async function GET(request: Request) {
  const denied = checkSalesRequest(request);
  if (denied) return denied;
  try {
    const db = getDb();
    const historyId = new URL(request.url).searchParams.get("history");
    if (historyId !== null) {
      const history = await db.select().from(versions)
        .where(eq(versions.orderId, Number(historyId))).orderBy(desc(versions.id));
      return Response.json({ history }, { headers: { "Cache-Control": "private, no-store" } });
    }
    const stamp = await db.get<{ latestOrder: number; latestChange: number }>(sql`
      SELECT COALESCE((SELECT MAX(id) FROM orders), 0) AS latestOrder,
             COALESCE((SELECT MAX(id) FROM order_versions), 0) AS latestChange
    `);
    const headers = {
      ETag: `W/"orders-${stamp.latestOrder}-${stamp.latestChange}"`,
      "Cache-Control": "private, no-store",
    };
    if (request.headers.get("If-None-Match") === headers.ETag) {
      return new Response(null, { status: 304, headers });
    }
    const [rows, items] = await db.batch([db.select()
      .from(orders)
      .where(isNull(orders.deletedAt))
      .orderBy(desc(orders.createdAt), desc(orders.id)),
      db.select().from(orderItems).orderBy(orderItems.id),
    ]);
    return Response.json(
      {
        orders: rows.map((row) => ({
          ...row,
          items: items.filter((item) => item.orderId === row.id),
        })),
      },
      { headers },
    );
  } catch (error) {
    return Response.json({ error: message(error) }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const denied = checkSalesRequest(request);
  if (denied) return denied;
  try {
    const payload = (await request.json()) as {
      customerName?: string;
      phone?: string;
      address?: string;
      salesChannel?: string;
      paymentMethod?: string;
      status?: string;
      discount?: number;
      shippingFee?: number;
      paid?: number;
      note?: string;
      items?: ItemInput[];
    };
    const customerName = payload.customerName?.trim() ?? "";
    const cleanItems = (payload.items ?? []).filter(
      (item) =>
        item.product &&
        Number(item.quantity) > 0 &&
        Number(item.unitPrice) >= 0,
    );
    if (!customerName)
      return Response.json(
        { error: "Vui lòng nhập tên khách hàng." },
        { status: 400 },
      );
    if (!cleanItems.length)
      return Response.json(
        { error: "Vui lòng thêm ít nhất một sản phẩm." },
        { status: 400 },
      );
    const subtotal = cleanItems.reduce(
      (sum, item) =>
        sum +
        Math.max(
          0,
          Number(item.quantity) * Number(item.unitPrice) -
            Number(item.discount ?? 0),
        ),
      0,
    );
    const discount = Math.max(0, Number(payload.discount ?? 0));
    const shippingFee = Math.max(0, Number(payload.shippingFee ?? 0));
    const total = Math.max(0, subtotal - discount + shippingFee);
    const paid = Math.max(0, Number(payload.paid ?? 0));
    const debt = Math.max(0, total - paid);
    const db = getDb();
    const orderCode = `DH-${new Date().toISOString().slice(2, 10).replaceAll("-", "")}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const insertOrder = db
      .insert(orders)
      .values({
        orderCode,
        customerName,
        phone: payload.phone?.trim() ?? "",
        address: payload.address?.trim() ?? "",
        salesChannel: payload.salesChannel ?? "Facebook",
        paymentMethod: payload.paymentMethod ?? "Chuyển khoản",
        status:
          payload.status?.trim() ||
          (debt > 0 ? "Chưa thanh toán" : "Đã thanh toán"),
        subtotal,
        discount,
        shippingFee,
        total,
        paid,
        debt,
        note: payload.note?.trim() ?? "",
      })
      .returning();
    const insertItems = cleanItems.map((item) =>
      db.insert(orderItems).values({
        orderId: sql`(SELECT id FROM orders WHERE order_code = ${orderCode})`,
        product: item.product!,
        detail: item.detail?.trim() ?? "",
        quantity: Number(item.quantity),
        unitPrice: Number(item.unitPrice),
        discount: Number(item.discount ?? 0),
        lineTotal: Math.max(
          0,
          Number(item.quantity) * Number(item.unitPrice) -
            Number(item.discount ?? 0),
        ),
      }),
    );
    const [[order]] = await db.batch([insertOrder, ...insertItems]);
    return Response.json({ order }, { status: 201 });
  } catch (error) {
    return Response.json({ error: message(error) }, { status: 500 });
  }
}

const nonnegative = z.number().int().nonnegative();
const orderKey = z.number().int().positive();
const statuses = z.enum(["Chưa thanh toán", "Đã thanh toán", "Đang giao", "Hoàn thành", "Hủy đơn"]);
const editSchema = z.object({
  id: orderKey, revision: orderKey, customerName: z.string().trim().min(1),
  phone: z.string(), address: z.string(), salesChannel: z.string(),
  paymentMethod: z.string(), status: statuses, discount: nonnegative,
  shippingFee: nonnegative, paid: nonnegative, note: z.string(),
  items: z.array(z.object({
    id: orderKey.optional(), product: z.string().trim().min(1), detail: z.string(),
    quantity: orderKey, unitPrice: nonnegative, discount: nonnegative,
  })).min(1),
});

// A missing or stale order yields NULL for the required snapshot column.
// D1 then rolls back the entire batch, including both audit entries.
function snapshot(id: number, revision: number, phase: "before" | "after", operationId: string) {
  const pairs = (columns: ReturnType<typeof getTableColumns>) => sql.join(
    Object.entries(columns).map(([key, column]) => sql`${key}, ${column}`), sql`, `,
  );
  const { orderId: _parent, ...itemColumns } = getTableColumns(orderItems);
  const items = sql`(SELECT json_group_array(json(item)) FROM (
    SELECT json_object(${pairs(itemColumns)}) AS item FROM ${orderItems}
    WHERE ${orderItems.orderId} = ${orders.id} ORDER BY ${orderItems.id}
  ))`;
  return getDb().insert(versions).values({
    orderId: id, operationId, phase, createdAt: new Date().toISOString(),
    snapshot: sql`(SELECT json_object(${pairs(getTableColumns(orders))}, 'items', json(${items}))
      FROM ${orders} WHERE ${orders.id} = ${id} AND ${orders.revision} = ${revision}
      ${phase === "before" ? sql`AND ${orders.deletedAt} IS NULL` : sql``})`,
  });
}
function mutationError(error: unknown) {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : "";
  if ((String(error) + cause).includes("order_versions.snapshot"))
    return Response.json({error: "Đơn đã thay đổi. Hãy mở lại đơn mới nhất trước khi sửa."}, {status: 409});
  return Response.json({error: "Không lưu được thay đổi. Hãy tải lại lịch sử rồi thử lại."}, {status: 500});
}

export async function PUT(request: Request) {
  const denied = checkSalesRequest(request);
  if (denied) return denied;
  const parsed = editSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({error: "Kiểm tra tên khách, sản phẩm, số lượng và số tiền."}, {status: 400});
  const {id, revision, items, ...fields} = parsed.data;
  const db = getDb();
  const op = crypto.randomUUID();
  const lines = items.map(item => ({
    ...item, orderId: id, lineTotal: Math.max(0, item.quantity * item.unitPrice - item.discount),
  }));
  const subtotal = lines.reduce((sum, line) => sum + line.lineTotal, 0);
  const total = Math.max(0, subtotal - fields.discount + fields.shippingFee);
  try {
    const existing = await db.select({id: orderItems.id}).from(orderItems).where(eq(orderItems.orderId, id));
    const validIds = new Set(existing.map(line => line.id));
    if (lines.some(line => line.id !== undefined && !validIds.delete(line.id)))
      return Response.json({error: "Dòng sản phẩm đã thay đổi. Hãy mở lại đơn."}, {status: 409});
    const [, updated] = await db.batch([
      snapshot(id, revision, "before", op),
      db.update(orders).set({...fields, subtotal, total, debt: Math.max(0, total - fields.paid), revision: revision + 1})
        .where(eq(orders.id, id)).returning(),
      db.delete(orderItems).where(eq(orderItems.orderId, id)),
      ...lines.map(line => db.insert(orderItems).values(line)),
      snapshot(id, revision + 1, "after", op),
    ]);
    return Response.json({order: updated[0]});
  } catch (e) { return mutationError(e); }
}

export async function PATCH(request: Request) {
  const denied = checkSalesRequest(request);
  if (denied) return denied;
  const parsed = z.object({id: orderKey, revision: orderKey.optional(), status: statuses.optional(),
    paid: nonnegative.optional()}).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({error: "Trạng thái hoặc số tiền không hợp lệ."}, {status: 400});
  const {id, status, paid} = parsed.data;
  const db = getDb();
  const [current] = await db.select().from(orders).where(and(eq(orders.id, id), isNull(orders.deletedAt)));
  if (!current) return Response.json({error: "Không tìm thấy đơn hàng."}, {status: 404});
  const revision = parsed.data.revision ?? current.revision;
  const op = crypto.randomUUID();
  try {
    const [, updated] = await db.batch([
      snapshot(id, revision, "before", op),
      db.update(orders).set({ status, paid, debt: Math.max(0, current.total - (paid ?? current.paid)), revision: revision + 1 })
        .where(eq(orders.id, id)).returning(),
      snapshot(id, revision + 1, "after", op),
    ]);
    return Response.json({order: updated[0]});
  } catch (e) { return mutationError(e); }
}

export async function DELETE(request: Request) {
  const denied = checkSalesRequest(request);
  if (denied) return denied;
  const params = new URL(request.url).searchParams;
  const id = Number(params.get("id"));
  if (!Number.isSafeInteger(id) || id <= 0) return Response.json({error: "Mã đơn không hợp lệ."}, {status: 400});
  const db = getDb();
  const [current] = await db.select().from(orders).where(and(eq(orders.id, id), isNull(orders.deletedAt)));
  if (!current) return Response.json({error: "Không tìm thấy đơn hàng."}, {status: 404});
  if (current.status !== "Hủy đơn") return Response.json({error: "Chỉ có thể xóa đơn đã hủy."}, {status: 409});
  const revision = Number(params.get("revision") ?? current.revision);
  if (revision !== current.revision) return Response.json({error: "Đơn đã thay đổi. Hãy mở lại lịch sử."}, {status: 409});
  const op = crypto.randomUUID();
  try {
    await db.batch([
      snapshot(id, revision, "before", op),
      db.update(orders).set({ deletedAt: new Date().toISOString(), revision: revision + 1 })
        .where(and(eq(orders.id, id), eq(orders.status, "Hủy đơn"), isNull(orders.deletedAt))),
      snapshot(id, revision + 1, "after", op),
    ]);
    return Response.json({deleted: true, id});
  } catch (e) { return mutationError(e); }
}
