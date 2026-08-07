-- 2학년 2반 캘린더: Supabase 데이터 구조
-- 사이트는 로그인 없이 열리며 방문자는 일정을 추가할 수 있습니다.
-- 관리자 세션만 일정을 수정하거나 삭제할 수 있습니다.

create extension if not exists pgcrypto;

create table if not exists public.class_student_accounts (
  student_id text primary key check (student_id ~ '^202(0[1-9]|1[0-9]|2[0-8])$' or student_id in ('권순범 선생님', '2-2 방문자')),
  password_hash text not null,
  is_active boolean not null default true,
  is_admin boolean not null default false,
  created_at timestamptz not null default now(),
  password_changed_at timestamptz not null default now()
);

create table if not exists public.class_student_sessions (
  token_hash text primary key,
  student_id text not null references public.class_student_accounts(student_id) on delete cascade,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null
);

create index if not exists class_student_sessions_student_idx
  on public.class_student_sessions(student_id);
create index if not exists class_student_sessions_expiry_idx
  on public.class_student_sessions(expires_at);

create table if not exists public.class_login_attempts (
  id bigint generated always as identity primary key,
  student_id text not null,
  ip_hash text not null,
  success boolean not null default false,
  attempted_at timestamptz not null default now()
);

create index if not exists class_login_attempts_guard_idx
  on public.class_login_attempts(student_id, ip_hash, attempted_at desc);

create table if not exists public.class_schedules (
  id uuid primary key default gen_random_uuid(),
  server_revision bigint generated always as identity unique,
  title text not null check (char_length(title) between 1 and 80),
  start_date date not null,
  end_date date not null check (end_date >= start_date),
  teacher text not null check (char_length(teacher) between 1 and 50),
  period text not null check (char_length(period) between 1 and 30),
  details text not null default '' check (char_length(details) <= 1000),
  supplies text not null default '' check (char_length(supplies) <= 300),
  subject text not null check (char_length(subject) between 1 and 30),
  created_by text not null references public.class_student_accounts(student_id),
  client_created_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists class_schedules_dates_idx
  on public.class_schedules(start_date, end_date);
create index if not exists class_schedules_revision_idx
  on public.class_schedules(server_revision);
create index if not exists class_schedules_created_by_idx
  on public.class_schedules(created_by);

create table if not exists public.class_schedule_backups (
  id bigint generated always as identity primary key,
  schedule_count integer not null,
  snapshot jsonb not null,
  reason text not null default 'overload',
  created_at timestamptz not null default now()
);

create index if not exists class_schedule_backups_created_at_idx
  on public.class_schedule_backups(created_at desc);

alter table public.class_student_accounts enable row level security;
alter table public.class_student_sessions enable row level security;
alter table public.class_login_attempts enable row level security;
alter table public.class_schedules enable row level security;
alter table public.class_schedule_backups enable row level security;

drop policy if exists "class accounts deny direct access" on public.class_student_accounts;
create policy "class accounts deny direct access" on public.class_student_accounts
  for all to anon, authenticated using (false) with check (false);
drop policy if exists "class sessions deny direct access" on public.class_student_sessions;
create policy "class sessions deny direct access" on public.class_student_sessions
  for all to anon, authenticated using (false) with check (false);
drop policy if exists "class login attempts deny direct access" on public.class_login_attempts;
create policy "class login attempts deny direct access" on public.class_login_attempts
  for all to anon, authenticated using (false) with check (false);
drop policy if exists "class schedules deny direct access" on public.class_schedules;
create policy "class schedules deny direct access" on public.class_schedules
  for all to anon, authenticated using (false) with check (false);
drop policy if exists "class backups deny direct access" on public.class_schedule_backups;
create policy "class backups deny direct access" on public.class_schedule_backups
  for all to anon, authenticated using (false) with check (false);

revoke all on table public.class_student_accounts from anon, authenticated;
revoke all on table public.class_student_sessions from anon, authenticated;
revoke all on table public.class_login_attempts from anon, authenticated;
revoke all on table public.class_schedules from anon, authenticated;
revoke all on table public.class_schedule_backups from anon, authenticated;
grant all on table public.class_student_accounts to service_role;
grant all on table public.class_student_sessions to service_role;
grant all on table public.class_login_attempts to service_role;
grant all on table public.class_schedules to service_role;
grant all on table public.class_schedule_backups to service_role;
grant usage, select on all sequences in schema public to service_role;

create or replace function public.class_check_password(p_student_id text, p_password text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.class_student_accounts
    where student_id = p_student_id
      and is_active = true
      and password_hash = extensions.crypt(p_password, password_hash)
  );
$$;

revoke all on function public.class_check_password(text, text) from public, anon, authenticated;
grant execute on function public.class_check_password(text, text) to service_role;

create or replace function public.class_backup_and_optimize()
returns table(backup_id bigint, backed_up_count integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_backup_id bigint;
  current_count integer;
begin
  select count(*)::integer into current_count
  from public.class_schedules;

  select id into new_backup_id
  from public.class_schedule_backups
  where created_at >= now() - interval '1 hour'
  order by created_at desc
  limit 1;

  if new_backup_id is null then
    insert into public.class_schedule_backups (schedule_count, snapshot)
    select current_count, coalesce(jsonb_agg(to_jsonb(s) order by s.server_revision), '[]'::jsonb)
    from public.class_schedules s
    returning id into new_backup_id;
  end if;

  delete from public.class_schedule_backups
  where id not in (
    select id from public.class_schedule_backups
    order by created_at desc
    limit 3
  );

  delete from public.class_student_sessions where expires_at <= now();
  delete from public.class_login_attempts where attempted_at < now() - interval '7 days';

  return query select new_backup_id, current_count;
end;
$$;

revoke all on function public.class_backup_and_optimize() from public, anon, authenticated;
grant execute on function public.class_backup_and_optimize() to service_role;

comment on table public.class_schedules is
  'Public class calendar: guests insert; admins update and delete. Server data is authoritative.';
comment on table public.class_schedule_backups is
  'Automatic overload snapshots. Only the three newest backups are retained.';
