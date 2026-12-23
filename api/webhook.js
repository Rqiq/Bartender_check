import { bot } from "../src/bot.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).send("Method Not Allowed");
  if (req.headers["x-telegram-bot-api-secret-token"] !== process.env.WEBHOOK_SECRET) {
    return res.status(401).send("Unauthorized");
  }
  await bot.handleUpdate(req.body);
  return res.status(200).json({ ok: true });
}
