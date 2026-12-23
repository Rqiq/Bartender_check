import { supabase, MANAGER_IDS } from "../src/db.js";
import { bot } from "../src/bot.js";

export default async function handler(req, res) {
  if (req.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) {
    return res.status(401).send("Unauthorized");
  }

  const now = new Date().toTimeString().slice(0, 5);
  const { data: venues } = await supabase.from("venues").select("*");

  for (const v of venues || []) {
    const { data: activeShift } = await supabase
      .from("shifts")
      .select("*")
      .eq("venue_id", v.id)
      .neq("status", "CLOSED")
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (!activeShift && now >= v.open_deadline_hhmm) {
      for (const mgrId of MANAGER_IDS) {
        await bot.telegram
          .sendMessage(mgrId, `⏰ Просрочка открытия: точка «${v.name}» не открыла смену к ${v.open_deadline_hhmm}.`)
          .catch(() => {});
      }
    }

    if (activeShift && now >= v.day_deadline_hhmm) {
      const { data: dayItems } = await supabase
        .from("checklist_items")
        .select("id")
        .eq("venue_id", v.id)
        .eq("stage", "daytime")
        .eq("is_active", true);
      const { data: reps } = await supabase.from("shift_reports").select("item_id").eq("shift_id", activeShift.id);
      const done = new Set((reps || []).map((r) => r.item_id));
      const left = (dayItems || []).filter((i) => !done.has(i.id)).length;
      if (left > 0) {
        for (const mgrId of MANAGER_IDS) {
          await bot.telegram
            .sendMessage(mgrId, `⚠️ Точка «${v.name}» (смена #${activeShift.id}): не закрыто дневных пунктов: ${left}.`)
            .catch(() => {});
        }
      }
    }
  }

  return res.status(200).json({ ok: true });
}
