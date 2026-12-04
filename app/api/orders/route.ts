import { checkSalesRequest } from "../../../lib/shop-access";
import { calculateOrderTotals } from "../../../lib/order-totals";
import { orderBalance, paidForStatus } from "../../../lib/payment";
import { and, desc, eq, getTableColumns, isNull, sql } from "drizzle-orm";
import { getDb } from "../../../db";
import { orderItems, orders, versions } from "../../../db/schema";

import { z } from "zod";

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
      ETag: `W/"orders-v3-${stamp.latestOrder}-${stamp.latestChange}"`,
      "Cache-Control": "private, no-store",
    };
    if (request.headers.get("If-None-Match") === headers.ETag) {
      return new Response(null, { status: 304, headers });
    }
    const status = sql<string>`trim(json_extract(${versions.snapshot}, '$.status'))`;
    const history = db.select({
      id: versions.id, orderId: versions.orderId, phase: versions.phase, at: versions.createdAt,
      status: status.as("recorded_status"),
      previous: sql<string | null>`lag(${status}) over (partition by ${versions.orderId} order by ${versions.id})`.as("previous_status"),
    }).from(versions).as("status_history");
    const [rows, items, completions] = await db.batch([db.select()
      .from(orders)
      .where(isNull(orders.deletedAt))
      .orderBy(desc(orders.createdAt), desc(orders.id)),
      db.select().from(orderItems).orderBy(orderItems.id),
      db.select({orderId: history.orderId, at: history.at}).from(history)
        .where(and(eq(history.phase, "after"), eq(history.status, "Hoàn thành"),
          sql`${history.previous} IS NOT 'Hoàn thành'`))
        .orderBy(history.id),
    ]);
    const latestCompletion = new Map(completions.map(event => [event.orderId, event.at]));
    return Response.json(
      {
        orders: rows.map((row) => ({
          ...row,
          ...orderBalance(row),
          completedAt: row.status.trim() === "Hoàn thành" ? latestCompletion.get(row.id) ?? row.createdAt : null,
          items: items.filter((item) => item.orderId === row.id),
        })),
      },
      { headers },
    );
  } catch (error) {
    return Response.json({ error: message(error) }, { status: 500 });
  }
}

const nonnegative = z.number().int().nonnegative().safe();
const orderKey = z.number().int().positive().safe();
const statuses = z.enum(["Chưa thanh toán", "Đã thanh toán", "Đang giao", "Hoàn thành", "Hủy đơn"]);
const itemSchema = z.object({
  product: z.string().trim().min(1), detail: z.string().default(""),
  quantity: orderKey, unitPrice: nonnegative, discount: nonnegative.default(0),
});
const createSchema = z.object({
  customerName: z.string().trim().min(1), phone: z.string().trim().default(""),
  address: z.string().trim().default(""), salesChannel: z.string().default("Facebook"),
  paymentMethod: z.string().default("Chuyển khoản"), status: statuses.optional(),
  discount: nonnegative.default(0), shippingFee: nonnegative.default(0),
  paid: nonnegative.default(0), note: z.string().trim().default(""),
  items: z.array(itemSchema).min(1),
});
const editSchema = createSchema.extend({
  id: orderKey, revision: orderKey, status: statuses, phone: z.string(), address: z.string(),
  salesChannel: z.string(), paymentMethod: z.string(), discount: nonnegative, shippingFee: nonnegative,
  paid: nonnegative, note: z.string(), items: z.array(itemSchema.extend({ id: orderKey.optional() })).min(1),
});

export async function POST(request: Request) {
  const denied = checkSalesRequest(request);
  if (denied) return denied;
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const path = parsed.error.issues[0].path;
    const error = path[0] === "items" && typeof path[1] === "number"
      ? `Dòng sản phẩm ${path[1] + 1}: kiểm tra tên, số lượng nguyên dương và số tiền.`
      : "Kiểm tra tên khách, sản phẩm và số tiền trước khi lưu.";
    return Response.json({error}, {status: 400});
  }
  const key = request.headers.get("Idempotency-Key");
  if (key !== null && !/^\d{6}-[A-F0-9]{16}$/.test(key))
    return Response.json({error: "Mã lần lưu không hợp lệ."}, {status: 400});
  const {items, ...fields} = parsed.data;
  const calculated = calculateOrderTotals(items, fields.discount, fields.shippingFee);
  if (!calculated) return Response.json({error: "Số tiền vượt giới hạn tính chính xác."}, {status: 400});
  const {lines, subtotal, total} = calculated;
  const status = fields.status ?? (fields.paid >= total ? "Đã thanh toán" : "Chưa thanh toán");
  const paid = paidForStatus(status, total, fields.paid);
  const orderCode = "DH-" + (key ?? `${new Date().toISOString().slice(2, 10).replaceAll("-", "")}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`);
  const values = {...fields, status, orderCode, subtotal, total, paid, debt: Math.max(0, total - paid)};
  const db = getDb();
  const byCode = eq(orders.orderCode, orderCode);
  const orderId = sql`(SELECT id FROM orders WHERE order_code = ${orderCode})`;
  const readItems = () => db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(orderItems.id);
  try {
    const results = await db.batch([
      db.insert(orders).values(values).returning(),
      ...lines.map(line => db.insert(orderItems).values({...line, orderId})),
      readItems(),
    ]);
    return Response.json({order: {...results[0][0], items: results.at(-1)}}, {status: 201});
  } catch (error) {
    // The unique order code also serializes simultaneous retries in D1.
    if (key) {
      const [[existing], storedLines] = await db.batch([db.select().from(orders).where(byCode), readItems()]);
      if (existing) {
        const sameOrder = Object.entries(values).every(([field, value]) =>
          existing[field as keyof typeof values] === value);
        const sameLines = storedLines.length === lines.length && lines.every((line, i) =>
          Object.entries(line).every(([field, value]) => storedLines[i][field as keyof typeof line] === value));
        if (existing.revision === 1 && !existing.deletedAt && sameOrder && sameLines)
          return Response.json({order: {...existing, items: storedLines}});
        return Response.json({error: `Đơn ${orderCode} đã được lưu trước đó. Kiểm tra Lịch sử trước khi tạo đơn khác.`, alreadySaved: true}, {status: 409});
      }
    }
    return Response.json({error: message(error)}, {status: 500});
  }
}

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
  const calculated = calculateOrderTotals(items, fields.discount, fields.shippingFee);
  if (!calculated) return Response.json({error: "Số tiền vượt giới hạn tính chính xác."}, {status: 400});
  const {lines, subtotal, total} = calculated;
  const paid = paidForStatus(fields.status, total, fields.paid);
  try {
    const existing = await db.select({id: orderItems.id}).from(orderItems).where(eq(orderItems.orderId, id));
    const validIds = new Set(existing.map(line => line.id));
    if (lines.some(line => line.id !== undefined && !validIds.delete(line.id)))
      return Response.json({error: "Dòng sản phẩm đã thay đổi. Hãy mở lại đơn."}, {status: 409});
    const [, updated] = await db.batch([
      snapshot(id, revision, "before", op),
      db.update(orders).set({...fields, subtotal, total, paid, debt: Math.max(0, total - paid), revision: revision + 1})
        .where(eq(orders.id, id)).returning(),
      db.delete(orderItems).where(eq(orderItems.orderId, id)),
      ...lines.map(line => db.insert(orderItems).values({...line, orderId: id})),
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
  const received = paid ?? orderBalance(current).paid;
  const nextPaid = paidForStatus(status ?? current.status, current.total, received);
  const op = crypto.randomUUID();
  try {
    const [, updated] = await db.batch([
      snapshot(id, revision, "before", op),
      db.update(orders).set({ status, paid: nextPaid, debt: Math.max(0, current.total - nextPaid), revision: revision + 1 })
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
