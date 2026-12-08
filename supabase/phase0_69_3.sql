-- Phase 0.69.3: Per-Room Node Weight Splits
alter table public.rooms
  add column if not exists node_weights jsonb not null default '{}'::jsonb;
