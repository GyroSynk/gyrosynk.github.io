-- GyroSynk Phase 0.60: ESSV (Supabase Vault) + BYOKey Nodes + MCP-Ready Schema
-- Safe, additive migration: preserves all existing profiles, rooms, memberships, and messages.
-- Paste into Supabase SQL Editor -> New Query -> Run.

-- 1. Ensure Supabase Vault is enabled
create extension if not exists supabase_vault with schema vault;

-- 2. Augment Nodes registry (public metadata only; secrets stay in vault.secrets)
create table if not exists public.augment_nodes (
  id uuid primary key default gen_random_uuid(),
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  handle text not null,
  provider text not null check (provider in ('gemini', 'openai', 'anthropic')),
  model text not null,
  persona_prompt text not null default '',
  vault_secret_id uuid,
  key_hint text not null default '',
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create unique index if not exists augment_nodes_owner_handle_idx
  on public.augment_nodes (owner_user_id, lower(handle));

alter table public.augment_nodes enable row level security;

drop policy if exists "Authenticated users can view active nodes" on public.augment_nodes;
create policy "Authenticated users can view active nodes"
  on public.augment_nodes for select
  to authenticated
  using (true);

drop policy if exists "Users can manage own nodes" on public.augment_nodes;
create policy "Users can manage own nodes"
  on public.augment_nodes for all
  to authenticated
  using (auth.uid() = owner_user_id)
  with check (auth.uid() = owner_user_id);

-- 3. Server-only (service_role) Vault RPC wrappers
create or replace function public.store_node_secret(
  p_secret_name text,
  p_secret_value text,
  p_existing_id uuid default null
)
returns uuid
language plpgsql
security definer
set search_path = public, vault
as $$
declare
  v_id uuid;
begin
  if p_existing_id is not null then
    perform vault.update_secret(p_existing_id, p_secret_value, p_secret_name, 'GyroSynk ESSV BYOKey');
    return p_existing_id;
  end if;

  select vault.create_secret(p_secret_value, p_secret_name, 'GyroSynk ESSV BYOKey') into v_id;
  return v_id;
end;
$$;

create or replace function public.read_node_secret(p_secret_id uuid)
returns text
language sql
security definer
set search_path = public, vault
as $$
  select decrypted_secret
  from vault.decrypted_secrets
  where id = p_secret_id
  limit 1;
$$;

create or replace function public.delete_node_secret(p_secret_id uuid)
returns void
language plpgsql
security definer
set search_path = public, vault
as $$
begin
  delete from vault.secrets where id = p_secret_id;
end;
$$;

revoke all on function public.store_node_secret(text, text, uuid) from public, anon, authenticated;
grant execute on function public.store_node_secret(text, text, uuid) to service_role;

revoke all on function public.read_node_secret(uuid) from public, anon, authenticated;
grant execute on function public.read_node_secret(uuid) to service_role;

revoke all on function public.delete_node_secret(uuid) from public, anon, authenticated;
grant execute on function public.delete_node_secret(uuid) to service_role;

-- 4. Extend rooms with MCP-ready trigger rules, 3-digit max_hops (001-999), and allowed_node_ids
alter table public.rooms
  add column if not exists trigger_mode text not null default 'mention_only'
    check (trigger_mode in ('mention_only', 'auto_all', 'manual_pull')),
  add column if not exists max_hops integer not null default 10
    check (max_hops >= 1 and max_hops <= 999),
  add column if not exists allowed_node_ids uuid[] not null default '{}';

-- 5. Extend messages with author_type, author_handle, and hop tracking
alter table public.messages
  add column if not exists author_type text not null default 'human'
    check (author_type in ('human', 'augment')),
  add column if not exists author_handle text,
  add column if not exists hop_index integer,
  add column if not exists hop_limit integer;

update public.messages
set
  author_type = case when sender_type = 'ai' then 'augment' else 'human' end,
  author_handle = coalesce(author_handle, sender_name)
where author_handle is null;

-- 6. MCP-ready Markdown Room Exporter (yyyymmddhhmmss)
create or replace function public.export_room_markdown(p_room_id uuid)
returns text
language sql
security definer
set search_path = public
as $$
  select coalesce(
    string_agg(
      to_char(m.created_at at time zone 'America/New_York', 'YYYYMMDDHH24MISS')
      || E'\n**'
      || coalesce(m.author_handle, m.sender_name)
      || '** ['
      || m.author_type
      || case
           when m.hop_index is not null and m.hop_limit is not null
             then ' · hop ' || lpad(m.hop_index::text, 3, '0') || '/' || lpad(m.hop_limit::text, 3, '0')
           else ''
         end
      || ']: '
      || m.content,
      E'\n\n' order by m.created_at asc
    ),
    ''
  )
  from public.messages m
  where m.room_id = p_room_id;
$$;

grant select, insert, update, delete on public.augment_nodes to authenticated;
notify pgrst, 'reload schema';
