create table if not exists venues (
  id bigserial primary key,
  name text not null,
  open_deadline_hhmm text not null default '11:00',
  day_deadline_hhmm text not null default '18:00'
);

create table if not exists users (
  telegram_id bigint primary key,
  full_name text,
  role text not null default 'pending', -- pending | bartender | manager
  venue_id bigint references venues(id),
  created_at timestamptz not null default now()
);

create table if not exists checklist_items (
  id bigserial primary key,
  venue_id bigint references venues(id),
  stage text not null, -- opening | daytime | handover
  title text not null,
  require_photo boolean not null default false,
  is_active boolean not null default true,
  sort_order int not null default 0
);

create table if not exists shifts (
  id bigserial primary key,
  venue_id bigint not null references venues(id),
  opened_by bigint not null references users(telegram_id),
  handed_to bigint references users(telegram_id),
  status text not null default 'OPENING', -- OPENING | IN_SHIFT | HANDOVER_PENDING | CLOSED
  opened_at timestamptz not null default now(),
  handover_at timestamptz,
  closed_at timestamptz,
  handover_note text,
  cash_amount numeric(12,2),
  writeoff_summary text,
  stock_notes text
);

create table if not exists shift_reports (
  id bigserial primary key,
  shift_id bigint not null references shifts(id) on delete cascade,
  item_id bigint not null references checklist_items(id),
  user_id bigint not null references users(telegram_id),
  photo_path text,
  photo_sha256 text,
  is_forwarded boolean not null default false,
  comment text,
  created_at timestamptz not null default now(),
  unique(shift_id, item_id)
);

create table if not exists bot_sessions (
  telegram_id bigint primary key,
  payload jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists audit_logs (
  id bigserial primary key,
  venue_id bigint references venues(id),
  user_id bigint,
  action text not null,
  details jsonb,
  created_at timestamptz not null default now()
);

insert into venues (name, open_deadline_hhmm, day_deadline_hhmm)
values ('Lobby Bar', '11:00', '18:00'), ('Rooftop / Pool Bar', '12:00', '19:00')
on conflict do nothing;
