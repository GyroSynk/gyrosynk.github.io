-- GyroSynk Phase 0.65: Room Context / Charter
alter table public.rooms
  add column if not exists room_context text not null default '';

notify pgrst, 'reload schema';
