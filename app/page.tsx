import ShopManager from "./shop-manager";
import { getChatGPTUser } from "./chatgpt-auth";
import { isShopManager } from "../lib/shop-access";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

export default async function SalesPage() {
  const user = await getChatGPTUser();
  const canManageBackups = Boolean(user && isShopManager(user.userId, user.email));
  return <ShopManager canManageBackups={canManageBackups} />;
}
