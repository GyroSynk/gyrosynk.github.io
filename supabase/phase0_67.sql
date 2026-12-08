-- GyroSynk Phase 0.67: Expand BYOKey Providers (Groq, OpenRouter, Perplexity, DeepSeek)
do $$
declare
  c_name text;
begin
  select conname into c_name
  from pg_constraint
  where conrelid = 'public.augment_nodes'::regclass
    and contype = 'c'
    and pg_get_constraintdef(oid) ilike '%provider%';

  if c_name is not null then
    execute format('alter table public.augment_nodes drop constraint %I', c_name);
  end if;
end $$;

alter table public.augment_nodes
  add constraint augment_nodes_provider_check
  check (provider in ('gemini', 'openai', 'anthropic', 'groq', 'openrouter', 'perplexity', 'deepseek'));

notify pgrst, 'reload schema';
