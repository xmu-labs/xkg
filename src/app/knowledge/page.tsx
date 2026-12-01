import { redirect } from "next/navigation";

/**
 * The captures list moved to the home. Old links and bookmarks land there,
 * on the same tab (the old Inbox is the home's All).
 */
export default async function KnowledgePage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const { tab } = await searchParams;
  redirect(tab === "applied" || tab === "archived" ? `/?tab=${tab}` : "/");
}
