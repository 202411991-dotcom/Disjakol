create extension if not exists pgcrypto;

create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  slug text not null unique,
  created_at timestamptz not null default now(),
  constraint categories_name_nonempty check (length(trim(name)) > 0)
);

insert into public.categories (name, slug) values
  ('Nature', 'nature'), ('Education', 'education'), ('Travel', 'travel'), ('Music', 'music'),
  ('Gaming', 'gaming'), ('Food', 'food'), ('Fitness', 'fitness'), ('Tech', 'tech')
on conflict (slug) do nothing;

create table if not exists public.videos (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text not null default '',
  category_id uuid references public.categories(id) on delete set null,
  thumbnail_url text,
  duration_seconds integer,
  status text not null default 'draft',
  created_by uuid not null references auth.users(id) on delete restrict,
  source_sha256 text,
  request_idempotency_key text not null unique,
  views bigint not null default 0,
  published_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint videos_title_nonempty check (length(trim(title)) > 0),
  constraint videos_status_check check (status in ('draft', 'processing', 'published', 'archived')),
  constraint videos_duration_nonnegative check (duration_seconds is null or duration_seconds >= 0),
  constraint videos_views_nonnegative check (views >= 0)
);

create table if not exists public.video_provider_assets (
  id uuid primary key default gen_random_uuid(),
  video_id uuid not null references public.videos(id) on delete cascade,
  provider text not null,
  file_code text,
  player_url text,
  thumbnail_url text,
  upload_status text not null default 'queued',
  encoding_status text not null default 'pending',
  is_playable boolean not null default false,
  quality_data jsonb not null default '[]'::jsonb,
  encoding_details jsonb not null default '[]'::jsonb,
  provider_status text,
  last_checked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint video_provider_name_check check (provider in ('lulustream', 'doodstream')),
  constraint provider_upload_status_check check (upload_status in ('queued', 'uploading', 'uploaded', 'failed')),
  constraint provider_encoding_status_check check (encoding_status in ('pending', 'processing', 'ready', 'failed', 'unknown')),
  constraint provider_quality_array check (jsonb_typeof(quality_data) = 'array'),
  constraint provider_encoding_details_array check (jsonb_typeof(encoding_details) = 'array'),
  constraint provider_video_unique unique (video_id, provider),
  constraint playable_needs_player_url check (not is_playable or player_url is not null)
);

create table if not exists public.upload_jobs (
  id uuid primary key default gen_random_uuid(),
  video_id uuid not null references public.videos(id) on delete cascade,
  provider text not null,
  job_status text not null default 'queued',
  attempt_count integer not null default 0,
  idempotency_key text not null unique,
  source_path text,
  original_filename text not null,
  error_message text,
  started_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint upload_job_provider_check check (provider in ('lulustream', 'doodstream')),
  constraint upload_job_status_check check (job_status in ('queued', 'processing', 'retrying', 'completed', 'failed')),
  constraint upload_job_attempts_nonnegative check (attempt_count >= 0),
  constraint upload_job_video_provider_unique unique (video_id, provider)
);

create index if not exists videos_public_created_idx on public.videos (created_at desc) where status = 'published';
create index if not exists videos_category_idx on public.videos (category_id);
create index if not exists videos_status_idx on public.videos (status, updated_at desc);
create index if not exists provider_assets_video_idx on public.video_provider_assets (video_id);
create index if not exists provider_assets_monitor_idx on public.video_provider_assets (encoding_status, updated_at) where file_code is not null;
create index if not exists upload_jobs_queue_idx on public.upload_jobs (job_status, created_at);
create index if not exists upload_jobs_video_idx on public.upload_jobs (video_id);

create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists videos_set_updated_at on public.videos;
create trigger videos_set_updated_at before update on public.videos
for each row execute function public.set_updated_at();
drop trigger if exists provider_assets_set_updated_at on public.video_provider_assets;
create trigger provider_assets_set_updated_at before update on public.video_provider_assets
for each row execute function public.set_updated_at();
drop trigger if exists upload_jobs_set_updated_at on public.upload_jobs;
create trigger upload_jobs_set_updated_at before update on public.upload_jobs
for each row execute function public.set_updated_at();

create or replace function public.is_video_admin()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(auth.jwt() -> 'app_metadata' ->> 'role' = 'admin', false)
      or coalesce((auth.jwt() -> 'app_metadata' -> 'roles') ? 'admin', false);
$$;

alter table public.categories enable row level security;
alter table public.videos enable row level security;
alter table public.video_provider_assets enable row level security;
alter table public.upload_jobs enable row level security;

drop policy if exists categories_public_read on public.categories;
create policy categories_public_read on public.categories for select to anon, authenticated using (true);
drop policy if exists categories_admin_manage on public.categories;
create policy categories_admin_manage on public.categories for all to authenticated using (public.is_video_admin()) with check (public.is_video_admin());

drop policy if exists videos_public_published_read on public.videos;
create policy videos_public_published_read on public.videos for select to anon, authenticated using (status = 'published');
drop policy if exists videos_admin_manage on public.videos;
create policy videos_admin_manage on public.videos for all to authenticated using (public.is_video_admin()) with check (public.is_video_admin());

drop policy if exists provider_assets_public_playable_read on public.video_provider_assets;
create policy provider_assets_public_playable_read on public.video_provider_assets for select to anon, authenticated
  using (is_playable and player_url is not null and exists (
    select 1 from public.videos v where v.id = video_id and v.status = 'published'
  ));
drop policy if exists provider_assets_admin_manage on public.video_provider_assets;
create policy provider_assets_admin_manage on public.video_provider_assets for all to authenticated using (public.is_video_admin()) with check (public.is_video_admin());

drop policy if exists upload_jobs_admin_manage on public.upload_jobs;
create policy upload_jobs_admin_manage on public.upload_jobs for all to authenticated using (public.is_video_admin()) with check (public.is_video_admin());

revoke all on public.videos, public.video_provider_assets, public.upload_jobs, public.categories from anon, authenticated;
grant select on public.videos, public.video_provider_assets, public.categories to anon, authenticated;
grant insert, update, delete on public.videos, public.video_provider_assets, public.upload_jobs, public.categories to authenticated;
grant all on public.videos, public.video_provider_assets, public.upload_jobs, public.categories to service_role;

create or replace function public.create_video_with_upload_jobs(
  p_video_id uuid,
  p_title text,
  p_description text,
  p_category_id uuid,
  p_created_by uuid,
  p_source_path text,
  p_original_filename text,
  p_source_sha256 text,
  p_idempotency_key text
) returns setof public.upload_jobs
language plpgsql security definer set search_path = '' as $$
declare
  v_existing_id uuid;
  v_provider text;
begin
  perform pg_advisory_xact_lock(hashtext(p_idempotency_key));
  select id into v_existing_id from public.videos where request_idempotency_key = p_idempotency_key;
  if v_existing_id is not null then
    return query select * from public.upload_jobs where video_id = v_existing_id order by provider;
    return;
  end if;

  insert into public.videos (id, title, description, category_id, status, created_by, source_sha256, request_idempotency_key)
  values (p_video_id, trim(p_title), coalesce(p_description, ''), p_category_id, 'draft', p_created_by, p_source_sha256, p_idempotency_key);

  foreach v_provider in array array['lulustream', 'doodstream'] loop
    insert into public.upload_jobs (video_id, provider, idempotency_key, source_path, original_filename)
    values (p_video_id, v_provider, p_idempotency_key || ':' || v_provider, p_source_path, p_original_filename);
    insert into public.video_provider_assets (video_id, provider)
    values (p_video_id, v_provider);
  end loop;
  return query select * from public.upload_jobs where video_id = p_video_id order by provider;
end;
$$;

create or replace function public.record_provider_upload(p_job_id uuid, p_file_code text, p_player_url text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_video_id uuid; v_provider text;
begin
  update public.upload_jobs set job_status = 'completed', error_message = null, completed_at = now(), source_path = null
    where id = p_job_id returning video_id, provider into v_video_id, v_provider;
  if v_video_id is null then raise exception 'upload job not found'; end if;
  update public.video_provider_assets set
    file_code = p_file_code,
    player_url = p_player_url,
    upload_status = 'uploaded',
    encoding_status = 'processing',
    is_playable = false,
    last_checked_at = now()
    where video_id = v_video_id and provider = v_provider;
end;
$$;

create or replace function public.fail_provider_upload(p_job_id uuid, p_error_message text, p_final boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare v_video_id uuid; v_provider text;
begin
  update public.upload_jobs set
    job_status = case when p_final then 'failed' else 'retrying' end,
    error_message = left(p_error_message, 500),
    completed_at = case when p_final then now() else null end
    where id = p_job_id returning video_id, provider into v_video_id, v_provider;
  if v_video_id is not null and p_final then
    update public.video_provider_assets set upload_status = 'failed', encoding_status = 'failed', is_playable = false
      where video_id = v_video_id and provider = v_provider;
  end if;
end;
$$;

create or replace function public.retry_provider_upload(p_job_id uuid)
returns setof public.upload_jobs language plpgsql security definer set search_path = '' as $$
begin
  return query update public.upload_jobs set job_status = 'queued', error_message = null, completed_at = null
    where id = p_job_id and job_status = 'failed' and source_path is not null
    returning *;
  update public.video_provider_assets a set upload_status = 'queued', encoding_status = 'pending'
  from public.upload_jobs j where j.id = p_job_id and a.video_id = j.video_id and a.provider = j.provider and j.job_status = 'queued';
end;
$$;

create or replace function public.set_provider_check(
  p_video_id uuid, p_provider text, p_can_play boolean, p_provider_status text, p_thumbnail_url text, p_duration_seconds integer, p_encoding_details jsonb
) returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.video_provider_assets set
    encoding_status = case when p_can_play then 'ready' else 'processing' end,
    is_playable = coalesce(p_can_play, false) and player_url is not null,
    provider_status = p_provider_status,
    thumbnail_url = coalesce(p_thumbnail_url, thumbnail_url),
    encoding_details = coalesce(p_encoding_details, '[]'::jsonb),
    last_checked_at = now()
    where video_id = p_video_id and provider = p_provider;
  update public.videos set
    thumbnail_url = coalesce(thumbnail_url, p_thumbnail_url),
    duration_seconds = coalesce(duration_seconds, p_duration_seconds)
    where id = p_video_id;
end;
$$;

create or replace function public.increment_video_view(p_video_id uuid)
returns void language sql security definer set search_path = '' as $$
  update public.videos set views = views + 1 where id = p_video_id and status = 'published';
$$;

create or replace function public.publish_video_if_playable(p_video_id uuid)
returns public.videos language plpgsql security definer set search_path = '' as $$
declare v_video public.videos;
begin
  update public.videos v set status = 'published', published_at = now()
    where v.id = p_video_id and v.status <> 'archived'
      and exists (select 1 from public.video_provider_assets a where a.video_id = v.id and a.is_playable and a.player_url is not null)
    returning v.* into v_video;
  return v_video;
end;
$$;

revoke all on function public.create_video_with_upload_jobs(uuid,text,text,uuid,uuid,text,text,text,text) from public, anon, authenticated;
revoke all on function public.record_provider_upload(uuid,text,text) from public, anon, authenticated;
revoke all on function public.fail_provider_upload(uuid,text,boolean) from public, anon, authenticated;
revoke all on function public.retry_provider_upload(uuid) from public, anon, authenticated;
revoke all on function public.set_provider_check(uuid,text,boolean,text,text,integer,jsonb) from public, anon, authenticated;
revoke all on function public.increment_video_view(uuid) from public, anon, authenticated;
revoke all on function public.publish_video_if_playable(uuid) from public, anon, authenticated;
grant execute on function public.create_video_with_upload_jobs(uuid,text,text,uuid,uuid,text,text,text,text) to service_role;
grant execute on function public.record_provider_upload(uuid,text,text) to service_role;
grant execute on function public.fail_provider_upload(uuid,text,boolean) to service_role;
grant execute on function public.retry_provider_upload(uuid) to service_role;
grant execute on function public.set_provider_check(uuid,text,boolean,text,text,integer,jsonb) to service_role;
grant execute on function public.increment_video_view(uuid) to service_role;
grant execute on function public.publish_video_if_playable(uuid) to service_role;
