import { Telegraf, Markup } from "telegraf";
import { supabase, MANAGER_IDS } from "./db.js";
import { downloadAndStorePhoto } from "./storage.js";

export const bot = new Telegraf(process.env.BOT_TOKEN);

async function logAudit(venueId, userId, action, details = {}) {
  await supabase.from("audit_logs").insert({ venue_id: venueId, user_id: userId, action, details });
}

async function getSession(telegramId) {
  const { data } = await supabase
    .from("bot_sessions")
    .select("payload")
    .eq("telegram_id", telegramId)
    .maybeSingle();
  return data?.payload || null;
}

async function setSession(telegramId, payload) {
  await supabase
    .from("bot_sessions")
    .upsert({ telegram_id: telegramId, payload, updated_at: new Date().toISOString() });
}

async function clearSession(telegramId) {
  await supabase.from("bot_sessions").delete().eq("telegram_id", telegramId);
}

async function ensureUser(ctx) {
  const id = ctx.from.id;
  const fullName = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username;
  let { data: user } = await supabase.from("users").select("*").eq("telegram_id", id).maybeSingle();

  if (!user) {
    const role = MANAGER_IDS.has(id) ? "manager" : "pending";
    const { data: created } = await supabase
      .from("users")
      .insert({ telegram_id: id, full_name: fullName, role })
      .select("*")
      .single();
    user = created;
  }
  return user;
}

function isManager(user) {
  return user.role === "manager" || MANAGER_IDS.has(user.telegram_id);
}

function mainMenu(user) {
  const rows = [
    ["🟢 Открыть смену", "📋 Дневной чек-лист"],
    ["🔄 Передать смену", "📍 Выбрать бар"],
  ];
  if (isManager(user)) {
    rows.push(["🛠 Редактор чек-листов", "👁 Контроль смен"]);
  }
  return Markup.keyboard(rows).resize();
}

async function getActiveShift(venueId) {
  const { data } = await supabase
    .from("shifts")
    .select("*")
    .eq("venue_id", venueId)
    .neq("status", "CLOSED")
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data;
}

async function notifyManagers(text, photoFileId = null) {
  for (const mgrId of MANAGER_IDS) {
    if (photoFileId) {
      await bot.telegram.sendPhoto(mgrId, photoFileId, { caption: text }).catch(() => {});
    } else {
      await bot.telegram.sendMessage(mgrId, text).catch(() => {});
    }
  }
}

bot.start(async (ctx) => {
  const user = await ensureUser(ctx);
  if (user.role === "pending") {
    return ctx.reply(`Доступ закрыт. Ваш ID: ${ctx.from.id}. Передайте его управляющему.`);
  }
  if (!user.venue_id) {
    return sendVenuePicker(ctx);
  }
  return ctx.reply("Панель контроля смен активирована.", mainMenu(user));
});

async function sendVenuePicker(ctx) {
  const { data: venues } = await supabase.from("venues").select("*").order("id");
  const buttons = (venues || []).map((v) => [Markup.button.callback(v.name, `set_venue:${v.id}`)]);
  return ctx.reply("Выберите бар / точку:", Markup.inlineKeyboard(buttons));
}

bot.hears("📍 Выбрать бар", async (ctx) => {
  const user = await ensureUser(ctx);
  if (user.role === "pending") return;
  return sendVenuePicker(ctx);
});

bot.action(/^set_venue:(\d+)$/, async (ctx) => {
  const venueId = Number(ctx.match[1]);
  await supabase.from("users").update({ venue_id: venueId }).eq("telegram_id", ctx.from.id);
  const user = await ensureUser(ctx);
  await ctx.answerCbQuery("Точка выбрана");
  await ctx.reply("Точка сохранена.", mainMenu(user));
});

bot.command("approve", async (ctx) => {
  const user = await ensureUser(ctx);
  if (!isManager(user)) return;
  const [, tgId, venueId] = ctx.message.text.split(" ");
  if (!Number(tgId) || !Number(venueId)) {
    return ctx.reply("Формат: /approve 123456789 1");
  }
  await supabase
    .from("users")
    .upsert({ telegram_id: Number(tgId), role: "bartender", venue_id: Number(venueId) });
  return ctx.reply(`Сотрудник ${tgId} активирован для точки #${venueId}.`);
});

bot.hears("🛠 Редактор чек-листов", async (ctx) => {
  const user = await ensureUser(ctx);
  if (!isManager(user)) return;
  return sendEditorList(ctx, user.venue_id || 1);
});

async function sendEditorList(ctx, venueId) {
  const { data: items } = await supabase
    .from("checklist_items")
    .select("*")
    .eq("venue_id", venueId)
    .order("stage")
    .order("id");

  const rows = (items || []).map((i) => [
    Markup.button.callback(
      `${i.is_active ? "🟢" : "⚫"} [${i.stage}] ${i.title}${i.require_photo ? " 📷" : ""}`,
      `edit_item:${i.id}`
    ),
  ]);
  rows.push([
    Markup.button.callback("➕ Opening 📷", `add_prompt:${venueId}:opening:1`),
    Markup.button.callback("➕ Daytime 📷", `add_prompt:${venueId}:daytime:1`),
  ]);
  rows.push([Markup.button.callback("➕ Handover 📷", `add_prompt:${venueId}:handover:1`)]);

  return ctx.reply(`Редактор чек-листов (точка #${venueId}):`, Markup.inlineKeyboard(rows));
}

bot.action(/^add_prompt:(\d+):(opening|daytime|handover):([01])$/, async (ctx) => {
  const [, venueId, stage, reqPhoto] = ctx.match;
  await setSession(ctx.from.id, {
    mode: "add_item",
    venueId: Number(venueId),
    stage,
    requirePhoto: reqPhoto === "1",
  });
  await ctx.answerCbQuery();
  return ctx.reply(`Введите название пункта для этапа ${stage} (обязательное фото: ${reqPhoto === "1" ? "ДА" : "НЕТ"}):`);
});

bot.action(/^edit_item:(\d+)$/, async (ctx) => {
  const itemId = Number(ctx.match[1]);
  const { data: item } = await supabase.from("checklist_items").select("*").eq("id", itemId).single();
  if (!item) return ctx.answerCbQuery("Не найдено");

  return ctx.editMessageText(
    `Пункт #${item.id}: ${item.title}\nЭтап: ${item.stage} | Фото: ${item.require_photo ? "ДА" : "НЕТ"} | Статус: ${item.is_active ? "Активен" : "Выключен"}`,
    Markup.inlineKeyboard([
      [Markup.button.callback("🔄 Переключить фото", `toggle_photo:${item.id}`)],
      [Markup.button.callback(item.is_active ? "🗑 Выключить" : "✅ Включить", `toggle_active:${item.id}`)],
      [Markup.button.callback("✏️ Переименовать", `rename_prompt:${item.id}`)],
      [Markup.button.callback("⬅️ Назад", `editor_back:${item.venue_id}`)],
    ])
  );
});

bot.action(/^toggle_photo:(\d+)$/, async (ctx) => {
  const itemId = Number(ctx.match[1]);
  const { data: item } = await supabase.from("checklist_items").select("*").eq("id", itemId).single();
  await supabase.from("checklist_items").update({ require_photo: !item.require_photo }).eq("id", itemId);
  await ctx.answerCbQuery("Обновлено");
  return sendEditorList(ctx, item.venue_id);
});

bot.action(/^toggle_active:(\d+)$/, async (ctx) => {
  const itemId = Number(ctx.match[1]);
  const { data: item } = await supabase.from("checklist_items").select("*").eq("id", itemId).single();
  await supabase.from("checklist_items").update({ is_active: !item.is_active }).eq("id", itemId);
  await ctx.answerCbQuery("Обновлено");
  return sendEditorList(ctx, item.venue_id);
});

bot.action(/^rename_prompt:(\d+)$/, async (ctx) => {
  await setSession(ctx.from.id, { mode: "rename_item", itemId: Number(ctx.match[1]) });
  await ctx.answerCbQuery();
  return ctx.reply("Введите новый текст пункта:");
});

bot.action(/^editor_back:(\d+)$/, async (ctx) => {
  await ctx.answerCbQuery();
  return sendEditorList(ctx, Number(ctx.match[1]));
});

bot.hears("🟢 Открыть смену", async (ctx) => {
  const user = await ensureUser(ctx);
  if (user.role === "pending" || !user.venue_id) return;

  let shift = await getActiveShift(user.venue_id);
  if (!shift) {
    const { data } = await supabase
      .from("shifts")
      .insert({ venue_id: user.venue_id, opened_by: user.telegram_id, status: "OPENING" })
      .select("*")
      .single();
    shift = data;
    await logAudit(user.venue_id, user.telegram_id, "SHIFT_CREATED", { shiftId: shift.id });
  }
  return sendStageChecklist(ctx, shift, "opening");
});

bot.hears("📋 Дневной чек-лист", async (ctx) => {
  const user = await ensureUser(ctx);
  if (user.role === "pending" || !user.venue_id) return;
  const shift = await getActiveShift(user.venue_id);
  if (!shift) return ctx.reply("Сначала откройте смену.");
  return sendStageChecklist(ctx, shift, "daytime");
});

async function sendStageChecklist(ctx, shift, stage) {
  const { data: items } = await supabase
    .from("checklist_items")
    .select("*")
    .eq("venue_id", shift.venue_id)
    .eq("stage", stage)
    .eq("is_active", true)
    .order("sort_order")
    .order("id");

  const { data: reports } = await supabase
    .from("shift_reports")
    .select("item_id, photo_path")
    .eq("shift_id", shift.id);

  const reportMap = new Map((reports || []).map((r) => [r.item_id, r]));
  const buttons = (items || []).map((item) => {
    const rep = reportMap.get(item.id);
    const ok = rep && (!item.require_photo || rep.photo_path);
    return [Markup.button.callback(`${ok ? "✅" : "⬜"} ${item.title}${item.require_photo ? " 📷" : ""}`, `do:${shift.id}:${item.id}`)];
  });

  if (stage === "opening") {
    buttons.push([Markup.button.callback("🚀 Подтвердить открытие", `finish_open:${shift.id}`)]);
  }
  return ctx.reply(`Смена #${shift.id} | Этап: ${stage}`, Markup.inlineKeyboard(buttons));
}

bot.action(/^do:(\d+):(\d+)$/, async (ctx) => {
  const shiftId = Number(ctx.match[1]);
  const itemId = Number(ctx.match[2]);
  const { data: item } = await supabase.from("checklist_items").select("*").eq("id", itemId).single();

  if (item.require_photo) {
    await setSession(ctx.from.id, { mode: "await_photo", shiftId, itemId });
    await ctx.answerCbQuery();
    return ctx.reply(`Сделайте свежее фото камерой (без пересылки) для: "${item.title}"`);
  }

  await supabase.from("shift_reports").upsert({
    shift_id: shiftId,
    item_id: itemId,
    user_id: ctx.from.id,
  });
  await ctx.answerCbQuery("Отмечено");
  const { data: shift } = await supabase.from("shifts").select("*").eq("id", shiftId).single();
  return sendStageChecklist(ctx, shift, item.stage);
});

bot.on("photo", async (ctx) => {
  const session = await getSession(ctx.from.id);
  if (!session || session.mode !== "await_photo") {
    return ctx.reply("Сначала выберите пункт чек-листа с иконкой 📷.");
  }

  if (ctx.message.forward_origin || ctx.message.forward_date) {
    await notifyManagers(`🚨 Попытка переслать фото в смену #${session.shiftId} от ID ${ctx.from.id}`);
    return ctx.reply("❌ Пересланные фото запрещены. Сделайте фото заново камерой.");
  }

  const { data: shift } = await supabase.from("shifts").select("*").eq("id", session.shiftId).single();
  const { data: item } = await supabase.from("checklist_items").select("*").eq("id", session.itemId).single();
  const best = ctx.message.photo[ctx.message.photo.length - 1];

  const stored = await downloadAndStorePhoto(bot, best.file_id, {
    venueId: shift.venue_id,
    shiftId: shift.id,
    itemId: item.id,
  });

  if (stored.isDuplicateInShift) {
    await notifyManagers(`⚠️ Дубликат фото в смене #${shift.id} по пункту "${item.title}" от ID ${ctx.from.id}`);
  }

  await supabase.from("shift_reports").upsert({
    shift_id: shift.id,
    item_id: item.id,
    user_id: ctx.from.id,
    photo_path: stored.path,
    photo_sha256: stored.sha256,
    is_forwarded: false,
  });

  await clearSession(ctx.from.id);
  await notifyManagers(
    `📸 Точка #${shift.venue_id} | Смена #${shift.id} | ${item.stage}: ${item.title}\nID: ${ctx.from.id}${stored.isDuplicateInShift ? "\n⚠️ ДУБЛИКАТ ФОТО" : ""}`,
    best.file_id
  );
  await ctx.reply(`Фото принято и сохранено в архив (${stored.path}).`);
  return sendStageChecklist(ctx, shift, item.stage);
});

bot.action(/^finish_open:(\d+)$/, async (ctx) => {
  const shiftId = Number(ctx.match[1]);
  const { data: shift } = await supabase.from("shifts").select("*").eq("id", shiftId).single();
  const { data: reqItems } = await supabase
    .from("checklist_items")
    .select("*")
    .eq("venue_id", shift.venue_id)
    .eq("stage", "opening")
    .eq("is_active", true);

  const { data: reports } = await supabase.from("shift_reports").select("*").eq("shift_id", shiftId);
  const map = new Map((reports || []).map((r) => [r.item_id, r]));

  const missing = (reqItems || []).filter((i) => !map.get(i.id) || (i.require_photo && !map.get(i.id).photo_path));
  if (missing.length) {
    await ctx.answerCbQuery("Не все пункты закрыты", { show_alert: true });
    return ctx.reply("Открытие заблокировано:\n" + missing.map((m) => `• ${m.title}`).join("\n"));
  }

  await supabase.from("shifts").update({ status: "IN_SHIFT" }).eq("id", shiftId);
  await logAudit(shift.venue_id, ctx.from.id, "SHIFT_OPENED", { shiftId });
  await notifyManagers(`🟢 Точка #${shift.venue_id}: смена #${shiftId} открыта по чек-листу.`);
  await ctx.answerCbQuery("Смена открыта");
  return ctx.reply(`Смена #${shiftId} открыта.`);
});

bot.hears("🔄 Передать смену", async (ctx) => {
  const user = await ensureUser(ctx);
  if (user.role === "pending" || !user.venue_id) return;
  const shift = await getActiveShift(user.venue_id);
  if (!shift) return ctx.reply("Нет активной смены.");

  const { data: items } = await supabase
    .from("checklist_items")
    .select("*")
    .eq("venue_id", shift.venue_id)
    .eq("stage", "handover")
    .eq("is_active", true);
  const { data: reports } = await supabase.from("shift_reports").select("*").eq("shift_id", shift.id);
  const map = new Map((reports || []).map((r) => [r.item_id, r]));
  const missing = (items || []).filter((i) => !map.get(i.id) || (i.require_photo && !map.get(i.id).photo_path));

  if (missing.length) {
    await sendStageChecklist(ctx, shift, "handover");
    return ctx.reply("Сначала закройте чек-лист передачи смены с фото.");
  }

  await setSession(ctx.from.id, { mode: "handover_cash", shiftId: shift.id });
  return ctx.reply("Шаг 1/3. Укажите сумму в кассе (число):");
});

bot.on("text", async (ctx) => {
  const session = await getSession(ctx.from.id);
  if (!session) return;

  if (session.mode === "add_item") {
    await supabase.from("checklist_items").insert({
      venue_id: session.venueId,
      stage: session.stage,
      title: ctx.message.text.trim(),
      require_photo: session.requirePhoto,
    });
    await clearSession(ctx.from.id);
    return sendEditorList(ctx, session.venueId);
  }

  if (session.mode === "rename_item") {
    const { data: item } = await supabase
      .from("checklist_items")
      .update({ title: ctx.message.text.trim() })
      .eq("id", session.itemId)
      .select("*")
      .single();
    await clearSession(ctx.from.id);
    return sendEditorList(ctx, item.venue_id);
  }

  if (session.mode === "handover_cash") {
    const cash = Number(ctx.message.text.replace(",", "."));
    if (Number.isNaN(cash)) return ctx.reply("Введите корректное число.");
    await setSession(ctx.from.id, { ...session, mode: "handover_writeoff", cash });
    return ctx.reply("Шаг 2/3. Укажите списание / бой / порчу за смену (или «нет»):");
  }

  if (session.mode === "handover_writeoff") {
    await setSession(ctx.from.id, { ...session, mode: "handover_note", writeoff: ctx.message.text.trim() });
    return ctx.reply("Шаг 3/3. Комментарий по остаткам, льду и чистоте для следующей смены:");
  }

  if (session.mode === "handover_note") {
    const { data: shift } = await supabase
      .from("shifts")
      .update({
        status: "HANDOVER_PENDING",
        handover_at: new Date().toISOString(),
        cash_amount: session.cash,
        writeoff_summary: session.writeoff,
        handover_note: ctx.message.text.trim(),
      })
      .eq("id", session.shiftId)
      .select("*")
      .single();

    await clearSession(ctx.from.id);

    const { data: colleagues } = await supabase
      .from("users")
      .select("telegram_id")
      .eq("role", "bartender")
      .eq("venue_id", shift.venue_id)
      .neq("telegram_id", ctx.from.id);

    for (const c of colleagues || []) {
      await bot.telegram
        .sendMessage(
          c.telegram_id,
          `Приём смены #${shift.id} (точка #${shift.venue_id})\nКасса: ${shift.cash_amount}\nСписание: ${shift.writeoff_summary}\nКомментарий: ${shift.handover_note}`,
          Markup.inlineKeyboard([
            [Markup.button.callback("✅ Принять смену", `accept_handover:${shift.id}`)],
            [Markup.button.callback("⚠️ Отклонить", `reject_handover:${shift.id}`)],
          ])
        )
        .catch(() => {});
    }
    return ctx.reply("Запрос на передачу смены отправлен коллегам по точке.");
  }
});

bot.action(/^accept_handover:(\d+)$/, async (ctx) => {
  const shiftId = Number(ctx.match[1]);
  const { data: shift } = await supabase
    .from("shifts")
    .update({ status: "IN_SHIFT", handed_to: ctx.from.id })
    .eq("id", shiftId)
    .select("*")
    .single();
  await logAudit(shift.venue_id, ctx.from.id, "HANDOVER_ACCEPTED", { shiftId });
  await notifyManagers(`✅ Точка #${shift.venue_id}: смена #${shiftId} принята сотрудником ${ctx.from.id}.`);
  await ctx.answerCbQuery("Принято");
  return ctx.editMessageText(`Смена #${shiftId} принята.`);
});

bot.action(/^reject_handover:(\d+)$/, async (ctx) => {
  const shiftId = Number(ctx.match[1]);
  const { data: shift } = await supabase
    .from("shifts")
    .update({ status: "IN_SHIFT" })
    .eq("id", shiftId)
    .select("*")
    .single();
  await logAudit(shift.venue_id, ctx.from.id, "HANDOVER_REJECTED", { shiftId });
  await notifyManagers(`🚨 Точка #${shift.venue_id}: приём смены #${shiftId} ОТКЛОНЁН сотрудником ${ctx.from.id}.`);
  await ctx.answerCbQuery("Отклонено");
  return ctx.editMessageText(`Смена #${shiftId} возвращена на доработку.`);
});

bot.hears("👁 Контроль смен", async (ctx) => {
  const user = await ensureUser(ctx);
  if (!isManager(user)) return;
  const { data: shifts } = await supabase.from("shifts").select("*").order("id", { ascending: false }).limit(8);
  const lines = (shifts || []).map(
    (s) => `#${s.id} | точка ${s.venue_id} | ${s.status} | касса: ${s.cash_amount ?? "-"} | списание: ${s.writeoff_summary ?? "-"}`
  );
  return ctx.reply(lines.join("\n") || "Смен нет.");
});
