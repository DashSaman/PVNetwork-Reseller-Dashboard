import { db } from "@/lib/db";

/** تنظیمات برند کلی سامانه */
export async function getSystemBrand(): Promise<string> {
  const s = await db.setting.findUnique({ where: { key: "systemBrand" } });
  return s?.value || "PvNetWork";
}

export async function setSystemBrand(name: string): Promise<void> {
  const v = name.trim().slice(0, 60) || "PvNetWork";
  await db.setting.upsert({ where: { key: "systemBrand" }, create: { key: "systemBrand", value: v }, update: { value: v } });
}
