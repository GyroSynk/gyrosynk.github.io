-- GyroSynk Phase 0.63: Two-Key Human Consent for Node Room Sharing
alter table public.room_members
  add column if not exists shared_node_ids uuid[] not null default '{}';

drop policy if exists "Members can update own membership" on public.room_members;
create policy "Members can update own membership"
  on public.room_members for update
  to authenticated
  using (
    auth.uid() = user_id
    or lower(invited_email) = lower(coalesce(auth.jwt()->>'email', ''))
  )
  with check (
    auth.uid() = user_id
    or lower(invited_email) = lower(coalesce(auth.jwt()->>'email', ''))
  );

notify pgrst, 'reload schema';
