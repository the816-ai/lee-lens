import { z } from "zod";

const id = z.number().int().positive();
const amount = z.number().int();
const item = z.object({
  id, product: z.string(), detail: z.string(), quantity: amount,
  unitPrice: amount, discount: amount, lineTotal: amount,
}).strict();
const order = z.object({
  id, orderCode: z.string(), customerName: z.string(), phone: z.string(),
  address: z.string(), salesChannel: z.string(), paymentMethod: z.string(),
  status: z.string(), subtotal: amount, discount: amount, shippingFee: amount,
  total: amount, paid: amount, debt: amount, note: z.string(),
  createdAt: z.string(), revision: amount, deletedAt: z.string().nullable(),
  items: z.array(item),
}).strict();
const version = z.object({
  id, orderId: id, operationId: z.string(), phase: z.string(),
  snapshot: z.record(z.unknown()), createdAt: z.string(),
}).strict();
export const backupSchema = z.object({
  format: z.literal("lee-lens-backup-v1"), siteId: z.string().min(1),
  exportedAt: z.string().min(1), orders: z.array(order), versions: z.array(version),
}).strict();

type Backup = z.infer<typeof backupSchema>;
type InsertBatch = { query: string; value: string };

// Each bound JSON array stays below D1's statement-size limit. All inserts
// are submitted in one transaction, including the empty-destination guard.
function inserts(table: string, fields: string[], rows: object[]): InsertBatch[] {
  const columns = fields.map(key => key.replace(/[A-Z]/g, letter => "_" + letter.toLowerCase()));
  const values = fields.map(key => "json_extract(value, '$." + key + "')");
  const query = "INSERT INTO " + table + " (" + columns.join(",") + ") SELECT "
    + values.join(",") + " FROM json_each(?)";
  const batches: InsertBatch[] = [];
  const encoder = new TextEncoder();
  let group: string[] = [];
  let size = 2;
  for (const row of rows) {
    const json = JSON.stringify(row);
    const bytes = encoder.encode(json).length + 1;
    if (size + bytes > 48_000 && group.length) {
      batches.push({query, value: "[" + group.join(",") + "]"});
      group = [];
      size = 2;
    }
    group.push(json);
    size += bytes;
  }
  if (group.length) batches.push({query, value: "[" + group.join(",") + "]"});
  return batches;
}

export function restoreStatements(backup: Backup): InsertBatch[] {
  return [
    {
      query: `INSERT INTO restore_info(id, site_id, exported_at)
        SELECT 1, CASE WHEN EXISTS (SELECT 1 FROM orders) THEN NULL ELSE json_extract(?1, '$.siteId') END,
        json_extract(?1, '$.exportedAt')`,
      value: JSON.stringify({ siteId: backup.siteId, exportedAt: backup.exportedAt }),
    },
    ...inserts("orders", Object.keys(order.shape).filter(k => k !== "items"),
      backup.orders.map(({items: _items, ...row}) => row)),
    ...inserts("order_items", ["orderId", ...Object.keys(item.shape)],
      backup.orders.flatMap(o => o.items.map(i => ({ ...i, orderId: o.id })))),
    ...inserts("order_versions", Object.keys(version.shape), backup.versions),
  ];
}
