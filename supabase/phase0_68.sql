-- GyroSynk Phase 0.68: Per-User Room Read Tracking for Unread Badges
create table if not exists public.room_reads (
  user_id uuid not null references auth.users(id) on delete cascade,
  room_id uuid not null references public.rooms(id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (user_id, room_id)
);

alter table public.room_reads enable row level security;

drop policy if exists "Users manage own room reads" on public.room_reads;
create policy "Users manage own room reads"
  on public.room_reads for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

grant select, insert, update on table public.room_reads to authenticated;
grant all on table public.room_reads to service_role;

notify pgrst, 'reload schema';
