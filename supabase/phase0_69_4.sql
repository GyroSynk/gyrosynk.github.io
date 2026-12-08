-- Phase 0.69.4: Starter Node Usage Tracking & Monitoring
create table if not exists public.starter_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  usage_date date not null default current_date,
  turn_count integer not null default 0,
  updated_at timestamptz not null default now(),
  primary key (user_id, usage_date)
);

alter table public.starter_usage enable row level security;

drop policy if exists "starter_usage_select_own" on public.starter_usage;
create policy "starter_usage_select_own"
  on public.starter_usage for select
  to authenticated
  using (auth.uid() = user_id);
