import { checkManagerRequest } from "../../../lib/shop-access";
import { env } from "cloudflare:workers";
import { getDb } from "../../../db";
import { orders, orderItems, versions, restoreInfo } from "../../../db/schema";
import { backupSchema, restoreStatements } from "../../../lib/order-backup";

export async function GET(request: Request) {
  const denied = checkManagerRequest(request);
  if (denied) return denied;
  const db = getDb();
  const [rows, items, history, meta] = await db.batch([
    db.select().from(orders).orderBy(orders.id),
    db.select().from(orderItems).orderBy(orderItems.id),
    db.select().from(versions).orderBy(versions.id),
    db.select().from(restoreInfo).limit(1),
  ]);
  return Response.json({
    format: "lee-lens-backup-v1", siteId: meta[0]?.siteId ?? "lee-lens",
    exportedAt: new Date().toISOString(),
    orders: rows.map(row => ({
      ...row, items: items.filter(i => i.orderId === row.id).map(({orderId: _orderId, ...i}) => i),
    })),
    versions: history,
  }, { headers: { "Cache-Control": "private, no-store", "Content-Disposition": 'attachment; filename="Lee-Lens-backup.json"' } });
}

export async function POST(request: Request) {
  const denied = checkManagerRequest(request);
  if (denied) return denied;
  if (request.headers.get("origin") !== new URL(request.url).origin)
    return Response.json({error: "Yêu cầu nhập phải đến từ trang shop."}, {status: 403});
  const result = backupSchema.safeParse(await request.json().catch(() => null));
  if (!result.success)
    return Response.json({error: "Tệp sao lưu sai định dạng. Chưa nhập dữ liệu."}, {status: 400});
  const db = env.DB;
  if (!db) throw new Error("Thiếu cơ sở dữ liệu của shop.");
  try {
    await db.batch(restoreStatements(result.data).map(({query, value}) => db.prepare(query).bind(value)));
    return Response.json({ imported: true });
  } catch {
    return Response.json({error: "Không thể nhập. Shop cần trống và các mã trong tệp phải hợp lệ. Giao dịch đã được hoàn tác."}, {status: 409});
  }
}
