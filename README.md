# Hotel Bar Shift Bot

Telegram-бот для контроля смен барменов в премиум-отеле (Node.js, Telegraf, Supabase, Vercel).

## Быстрая загрузка в GitHub

1. Распакуйте архив и откройте папку `hotel-bar-shift-bot`.
2. Выполните:
   ```bash
   git init
   git add .
   git commit -m "Initial hotel bar shift bot"
   git branch -M main
   git remote add origin https://github.com/<ВАШ_АККАУНТ>/hotel-bar-shift-bot.git
   git push -u origin main
   ```

## Настройка Supabase и Vercel

1. В Supabase выполните `supabase/schema.sql` в SQL Editor.
2. Создайте приватный bucket `shift-photos` в Storage.
3. Импортируйте репозиторий в Vercel и задайте переменные из `.env.example`.
4. Зарегистрируйте webhook:
   ```bash
   curl -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
     -H "Content-Type: application/json" \
     -d '{"url":"https://<PROJECT>.vercel.app/api/webhook","secret_token":"<WEBHOOK_SECRET>"}'
   ```
