import { env } from "cloudflare:workers";

export function isShopManager(userId: string | null, email: string | null) {
  const ownerEmail = env.LEE_LENS_MANAGER_EMAIL?.trim().toLowerCase();
  return Boolean(userId && ownerEmail && email?.trim().toLowerCase() === ownerEmail);
}

export function checkSalesRequest(request: Request) {
  if (request.method === "GET" || request.headers.get("origin") === new URL(request.url).origin) {
    return null;
  }
  return Response.json({ error: "Yêu cầu phải được gửi từ trang bán hàng." }, { status: 403 });
}

export function checkManagerRequest(request: Request) {
  const userId = request.headers.get("oai-authenticated-user-id");
  const email = request.headers.get("oai-authenticated-user-email");
  const sameOrigin = request.method === "GET" ||
    request.headers.get("origin") === new URL(request.url).origin;
  if (isShopManager(userId, email) && sameOrigin) return null;
  return Response.json({error: "Cần quyền quản lý shop."}, {
    status: userId ? 403 : 401, headers: {"Cache-Control": "private, no-store"},
  });
}
