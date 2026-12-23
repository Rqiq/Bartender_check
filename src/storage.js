import crypto from "node:crypto";
import { supabase } from "./db.js";

export async function downloadAndStorePhoto(bot, fileId, { venueId, shiftId, itemId }) {
  const link = await bot.telegram.getFileLink(fileId);
  const res = await fetch(link.href);
  if (!res.ok) throw new Error("Не удалось скачать фото из Telegram");

  const buffer = Buffer.from(await res.arrayBuffer());
  const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");

  const { data: dup } = await supabase
    .from("shift_reports")
    .select("id")
    .eq("shift_id", shiftId)
    .eq("photo_sha256", sha256)
    .neq("item_id", itemId)
    .maybeSingle();

  const datePrefix = new Date().toISOString().slice(0, 10);
  const path = `venue_${venueId}/${datePrefix}/shift_${shiftId}/item_${itemId}_${Date.now()}.jpg`;

  const { error } = await supabase.storage
    .from("shift-photos")
    .upload(path, buffer, { contentType: "image/jpeg", upsert: true });

  if (error) throw error;

  const { data: signed } = await supabase.storage
    .from("shift-photos")
    .createSignedUrl(path, 60 * 60 * 24 * 7);

  return { path, sha256, isDuplicateInShift: Boolean(dup), signedUrl: signed?.signedUrl };
}
