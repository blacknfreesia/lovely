-- =========================================================
--  러블리 · Supabase 스키마
--  ---------------------------------------------------------
--  Supabase 대시보드 → SQL Editor 에 이 파일 전체를 붙여 실행하세요.
--  여러 번 실행해도 안전하도록 작성했습니다.
--
--  구성
--   1. 확장 모듈 (pgcrypto: 4자리 비밀번호 해시)
--   2. 공개 게시판  lovely_posts / lovely_comments / lovely_likes
--   3. 공개 게시판 RPC (비밀번호 확인·좋아요 포함)
--   4. 비밀 공간    lovely_allowed_users / lovely_secret_posts / lovely_settings
--   4-2. 추억 앨범 · 프로젝트 · 연습 링크 테이블
--   5. 비밀 공간 RLS (초대된 두 사람만)
--   5-2. 추억 앨범 사진 Storage 버킷과 정책
--   6. 권한 정리
-- =========================================================

-- ─────────────────────────────────────────────
-- 1. 확장 모듈
-- ─────────────────────────────────────────────
create extension if not exists pgcrypto with schema extensions;

-- ─────────────────────────────────────────────
-- 2. 공개 게시판 테이블
--    · 비밀번호는 pgcrypto bcrypt 해시로만 저장합니다.
--    · 아래 테이블들은 RLS + 권한 회수로 직접 접근을 막고,
--      모두 security definer RPC를 통해서만 읽고 씁니다.
-- ─────────────────────────────────────────────
create table if not exists public.lovely_posts (
  id            uuid primary key default gen_random_uuid(),
  nickname      text not null check (char_length(nickname) between 1 and 20),
  content       text not null check (char_length(content) between 1 and 2000),
  password_hash text not null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create index if not exists lovely_posts_created_idx
  on public.lovely_posts (created_at desc);

create table if not exists public.lovely_comments (
  id            uuid primary key default gen_random_uuid(),
  post_id       uuid not null references public.lovely_posts (id) on delete cascade,
  nickname      text not null check (char_length(nickname) between 1 and 20),
  content       text not null check (char_length(content) between 1 and 500),
  password_hash text not null,
  created_at    timestamptz not null default now()
);

create index if not exists lovely_comments_post_idx
  on public.lovely_comments (post_id, created_at);

create table if not exists public.lovely_likes (
  post_id    uuid not null references public.lovely_posts (id) on delete cascade,
  visitor_id text not null check (char_length(visitor_id) between 8 and 64),
  created_at timestamptz not null default now(),
  primary key (post_id, visitor_id)
);

-- updated_at 자동 갱신
create or replace function public.lovely_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists lovely_posts_touch on public.lovely_posts;
create trigger lovely_posts_touch
  before update on public.lovely_posts
  for each row execute function public.lovely_touch_updated_at();

-- ─────────────────────────────────────────────
-- 3. 공개 게시판 RPC
-- ─────────────────────────────────────────────
create or replace function public.lovely_create_post(
  p_nickname text,
  p_content  text,
  p_password text
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_id uuid;
begin
  p_nickname := btrim(coalesce(p_nickname, ''));
  p_content  := btrim(coalesce(p_content, ''));

  if char_length(p_nickname) < 1 or char_length(p_nickname) > 20 then
    raise exception '닉네임은 1~20자로 입력해 주세요.';
  end if;
  if char_length(p_content) < 1 or char_length(p_content) > 2000 then
    raise exception '내용은 1~2000자로 입력해 주세요.';
  end if;
  if p_password is null or p_password !~ '^[0-9]{4}$' then
    raise exception '비밀번호는 숫자 4자리예요.';
  end if;

  insert into public.lovely_posts (nickname, content, password_hash)
  values (p_nickname, p_content, extensions.crypt(p_password, extensions.gen_salt('bf')))
  returning id into v_id;

  return v_id;
end;
$$;

create or replace function public.lovely_update_post(
  p_id       uuid,
  p_password text,
  p_nickname text,
  p_content  text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text;
begin
  p_nickname := btrim(coalesce(p_nickname, ''));
  p_content  := btrim(coalesce(p_content, ''));

  if char_length(p_nickname) < 1 or char_length(p_nickname) > 20 then
    raise exception '닉네임은 1~20자로 입력해 주세요.';
  end if;
  if char_length(p_content) < 1 or char_length(p_content) > 2000 then
    raise exception '내용은 1~2000자로 입력해 주세요.';
  end if;

  select password_hash into v_hash
    from public.lovely_posts
   where id = p_id;

  if v_hash is null then
    return false;
  end if;
  if extensions.crypt(p_password, v_hash) <> v_hash then
    return false;
  end if;

  update public.lovely_posts
     set nickname = p_nickname,
         content = p_content,
         updated_at = now()
   where id = p_id;

  return true;
end;
$$;

create or replace function public.lovely_delete_post(
  p_id       uuid,
  p_password text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  delete from public.lovely_posts
   where id = p_id
     and password_hash = extensions.crypt(p_password, password_hash);

  return found;
end;
$$;

create or replace function public.lovely_list_posts(
  p_limit   integer default 30,
  p_offset  integer default 0,
  p_visitor text default null
)
returns table (
  id            uuid,
  nickname      text,
  content       text,
  like_count    integer,
  comment_count integer,
  created_at    timestamptz,
  updated_at    timestamptz,
  liked_by_me   boolean
)
language sql
security definer
stable
set search_path = public, extensions
as $$
  select
    p.id,
    p.nickname,
    p.content,
    (select count(*)::integer from public.lovely_likes l where l.post_id = p.id) as like_count,
    (select count(*)::integer from public.lovely_comments c where c.post_id = p.id) as comment_count,
    p.created_at,
    p.updated_at,
    coalesce((
      select true
        from public.lovely_likes l
       where l.post_id = p.id
         and p_visitor is not null
         and l.visitor_id = p_visitor
       limit 1
    ), false) as liked_by_me
  from public.lovely_posts p
  order by p.created_at desc
  limit greatest(1, least(coalesce(p_limit, 30), 50))
  offset greatest(coalesce(p_offset, 0), 0);
$$;

create or replace function public.lovely_list_comments(p_post_id uuid)
returns table (
  id         uuid,
  nickname   text,
  content    text,
  created_at timestamptz
)
language sql
security definer
stable
set search_path = public, extensions
as $$
  select c.id, c.nickname, c.content, c.created_at
    from public.lovely_comments c
   where c.post_id = p_post_id
   order by c.created_at asc
   limit 200;
$$;

create or replace function public.lovely_create_comment(
  p_post_id  uuid,
  p_nickname text,
  p_content  text,
  p_password text
)
returns uuid
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_id uuid;
begin
  p_nickname := btrim(coalesce(p_nickname, ''));
  p_content  := btrim(coalesce(p_content, ''));

  if not exists (select 1 from public.lovely_posts where id = p_post_id) then
    raise exception '글을 찾을 수 없어요. 새로고침해 주세요.';
  end if;
  if char_length(p_nickname) < 1 or char_length(p_nickname) > 20 then
    raise exception '닉네임은 1~20자로 입력해 주세요.';
  end if;
  if char_length(p_content) < 1 or char_length(p_content) > 500 then
    raise exception '댓글은 1~500자로 입력해 주세요.';
  end if;
  if p_password is null or p_password !~ '^[0-9]{4}$' then
    raise exception '비밀번호는 숫자 4자리예요.';
  end if;

  insert into public.lovely_comments (post_id, nickname, content, password_hash)
  values (p_post_id, p_nickname, p_content, extensions.crypt(p_password, extensions.gen_salt('bf')))
  returning id into v_id;

  return v_id;
end;
$$;

create or replace function public.lovely_delete_comment(
  p_id       uuid,
  p_password text
)
returns boolean
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  delete from public.lovely_comments
   where id = p_id
     and password_hash = extensions.crypt(p_password, password_hash);

  return found;
end;
$$;

create or replace function public.lovely_toggle_like(
  p_post_id uuid,
  p_visitor text
)
returns table (
  liked      boolean,
  like_count integer
)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_liked boolean;
  v_count integer;
begin
  if p_visitor is null or char_length(p_visitor) < 8 or char_length(p_visitor) > 64 then
    raise exception '방문자 정보가 올바르지 않아요.';
  end if;
  if not exists (select 1 from public.lovely_posts where id = p_post_id) then
    raise exception '글을 찾을 수 없어요. 새로고침해 주세요.';
  end if;

  if exists (
    select 1 from public.lovely_likes
     where post_id = p_post_id and visitor_id = p_visitor
  ) then
    delete from public.lovely_likes
     where post_id = p_post_id and visitor_id = p_visitor;
    v_liked := false;
  else
    insert into public.lovely_likes (post_id, visitor_id)
    values (p_post_id, p_visitor);
    v_liked := true;
  end if;

  select count(*)::integer into v_count
    from public.lovely_likes
   where post_id = p_post_id;

  return query select v_liked, v_count;
end;
$$;

-- ─────────────────────────────────────────────
-- 4. 비밀 공간 테이블
-- ─────────────────────────────────────────────
create table if not exists public.lovely_allowed_users (
  email        text primary key,
  display_name text,
  created_at   timestamptz not null default now()
);

-- 예시 (실행 전에 본인과 상대의 이메일로 바꾸세요):
-- insert into public.lovely_allowed_users (email, display_name)
-- values ('you@example.com', '나'), ('partner@example.com', '상대')
-- on conflict (email) do nothing;
--
-- ⚠️ 앱에서 가입(Sign up)한 뒤, 위 표에 이메일이 있어야 비밀 공간이 열립니다.
--    Supabase Auth에서 두 계정을 직접 만들고 Confirm email을 꺼 두는 방법을 권장합니다.

create table if not exists public.lovely_secret_posts (
  id          uuid primary key default gen_random_uuid(),
  author_id   uuid not null default auth.uid() references auth.users (id) on delete cascade,
  author_name text not null default '',
  kind        text not null default 'letter' check (kind in ('letter', 'note')),
  content     text not null check (char_length(content) between 1 and 4000),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists lovely_secret_posts_created_idx
  on public.lovely_secret_posts (created_at desc);

drop trigger if exists lovely_secret_posts_touch on public.lovely_secret_posts;
create trigger lovely_secret_posts_touch
  before update on public.lovely_secret_posts
  for each row execute function public.lovely_touch_updated_at();

create table if not exists public.lovely_settings (
  id         integer primary key default 1 check (id = 1),
  title      text not null default '우리의 첫날',
  start_date date,
  updated_at timestamptz not null default now()
);

insert into public.lovely_settings (id, title)
values (1, '우리의 첫날')
on conflict (id) do nothing;

-- ─────────────────────────────────────────────
-- 4-2. 비밀 공간 · 추억 앨범 / 프로젝트 · 연습실
--      · 사진 파일은 Storage 버킷 lovely-memories(비공개)에 두고,
--        테이블에는 파일 경로만 저장합니다.
--      · 프로젝트와 연습 링크는 두 사람이 함께 고칩니다(체크·추가·삭제).
-- ─────────────────────────────────────────────
create table if not exists public.lovely_memories (
  id           uuid primary key default gen_random_uuid(),
  author_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  author_name  text not null default '',
  storage_path text not null check (char_length(storage_path) between 1 and 300),
  taken_on     date,
  caption      text not null default '' check (char_length(caption) <= 200),
  created_at   timestamptz not null default now()
);

create index if not exists lovely_memories_taken_idx
  on public.lovely_memories (taken_on desc nulls last, created_at desc);

create table if not exists public.lovely_projects (
  id           uuid primary key default gen_random_uuid(),
  title        text not null check (char_length(title) between 1 and 80),
  category     text not null default '' check (char_length(category) <= 20),
  period_start date,
  period_end   date,
  is_done      boolean not null default false,
  created_by   uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint lovely_projects_period_check
    check (period_start is null or period_end is null or period_start <= period_end)
);

create index if not exists lovely_projects_created_idx
  on public.lovely_projects (created_at desc);

drop trigger if exists lovely_projects_touch on public.lovely_projects;
create trigger lovely_projects_touch
  before update on public.lovely_projects
  for each row execute function public.lovely_touch_updated_at();

create table if not exists public.lovely_practice_links (
  id         uuid primary key default gen_random_uuid(),
  title      text not null check (char_length(title) between 1 and 80),
  url        text not null check (
               char_length(url) between 8 and 500
               and (url like 'http://%' or url like 'https://%')
             ),
  created_by uuid not null default auth.uid() references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create index if not exists lovely_practice_links_created_idx
  on public.lovely_practice_links (created_at desc);

-- ─────────────────────────────────────────────
-- 5. 비밀 공간 RLS
--    auth.jwt()의 이메일이 lovely_allowed_users에 있을 때만 허용
-- ─────────────────────────────────────────────
create or replace function public.lovely_is_allowed()
returns boolean
language sql
stable
security definer
set search_path = public, auth
as $$
  select exists (
    select 1
      from public.lovely_allowed_users a
     where lower(a.email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

alter table public.lovely_allowed_users enable row level security;
-- 정책을 만들지 않아 anon/authenticated의 직접 접근은 모두 차단됩니다.
-- (lovely_is_allowed 함수만 security definer로 읽습니다.)

alter table public.lovely_secret_posts enable row level security;

drop policy if exists "lovely_secret_read" on public.lovely_secret_posts;
create policy "lovely_secret_read"
  on public.lovely_secret_posts
  for select
  to authenticated
  using ((select public.lovely_is_allowed()));

drop policy if exists "lovely_secret_insert" on public.lovely_secret_posts;
create policy "lovely_secret_insert"
  on public.lovely_secret_posts
  for insert
  to authenticated
  with check (
    (select public.lovely_is_allowed())
    and author_id = auth.uid()
  );

drop policy if exists "lovely_secret_update" on public.lovely_secret_posts;
create policy "lovely_secret_update"
  on public.lovely_secret_posts
  for update
  to authenticated
  using (
    (select public.lovely_is_allowed())
    and author_id = auth.uid()
  )
  with check (
    (select public.lovely_is_allowed())
    and author_id = auth.uid()
  );

drop policy if exists "lovely_secret_delete" on public.lovely_secret_posts;
create policy "lovely_secret_delete"
  on public.lovely_secret_posts
  for delete
  to authenticated
  using (
    (select public.lovely_is_allowed())
    and author_id = auth.uid()
  );

alter table public.lovely_settings enable row level security;

drop policy if exists "lovely_settings_read" on public.lovely_settings;
create policy "lovely_settings_read"
  on public.lovely_settings
  for select
  to authenticated
  using ((select public.lovely_is_allowed()));

drop policy if exists "lovely_settings_insert" on public.lovely_settings;
create policy "lovely_settings_insert"
  on public.lovely_settings
  for insert
  to authenticated
  with check (
    (select public.lovely_is_allowed())
    and id = 1
  );

drop policy if exists "lovely_settings_update" on public.lovely_settings;
create policy "lovely_settings_update"
  on public.lovely_settings
  for update
  to authenticated
  using (
    (select public.lovely_is_allowed())
    and id = 1
  )
  with check (
    (select public.lovely_is_allowed())
    and id = 1
  );

-- 공개 게시판 테이블도 RLS를 켜 두고 정책 없이 막습니다.
alter table public.lovely_posts enable row level security;
alter table public.lovely_comments enable row level security;
alter table public.lovely_likes enable row level security;

-- 추억 앨범 · 프로젝트 · 연습 링크: 초대된 두 사람이 함께 읽고 씁니다.
alter table public.lovely_memories enable row level security;
alter table public.lovely_projects enable row level security;
alter table public.lovely_practice_links enable row level security;

drop policy if exists "lovely_memories_read" on public.lovely_memories;
create policy "lovely_memories_read"
  on public.lovely_memories
  for select
  to authenticated
  using ((select public.lovely_is_allowed()));

drop policy if exists "lovely_memories_insert" on public.lovely_memories;
create policy "lovely_memories_insert"
  on public.lovely_memories
  for insert
  to authenticated
  with check (
    (select public.lovely_is_allowed())
    and author_id = auth.uid()
  );

drop policy if exists "lovely_memories_update" on public.lovely_memories;
create policy "lovely_memories_update"
  on public.lovely_memories
  for update
  to authenticated
  using ((select public.lovely_is_allowed()))
  with check ((select public.lovely_is_allowed()));

drop policy if exists "lovely_memories_delete" on public.lovely_memories;
create policy "lovely_memories_delete"
  on public.lovely_memories
  for delete
  to authenticated
  using ((select public.lovely_is_allowed()));

drop policy if exists "lovely_projects_read" on public.lovely_projects;
create policy "lovely_projects_read"
  on public.lovely_projects
  for select
  to authenticated
  using ((select public.lovely_is_allowed()));

drop policy if exists "lovely_projects_insert" on public.lovely_projects;
create policy "lovely_projects_insert"
  on public.lovely_projects
  for insert
  to authenticated
  with check (
    (select public.lovely_is_allowed())
    and created_by = auth.uid()
  );

drop policy if exists "lovely_projects_update" on public.lovely_projects;
create policy "lovely_projects_update"
  on public.lovely_projects
  for update
  to authenticated
  using ((select public.lovely_is_allowed()))
  with check ((select public.lovely_is_allowed()));

drop policy if exists "lovely_projects_delete" on public.lovely_projects;
create policy "lovely_projects_delete"
  on public.lovely_projects
  for delete
  to authenticated
  using ((select public.lovely_is_allowed()));

drop policy if exists "lovely_links_read" on public.lovely_practice_links;
create policy "lovely_links_read"
  on public.lovely_practice_links
  for select
  to authenticated
  using ((select public.lovely_is_allowed()));

drop policy if exists "lovely_links_insert" on public.lovely_practice_links;
create policy "lovely_links_insert"
  on public.lovely_practice_links
  for insert
  to authenticated
  with check (
    (select public.lovely_is_allowed())
    and created_by = auth.uid()
  );

drop policy if exists "lovely_links_update" on public.lovely_practice_links;
create policy "lovely_links_update"
  on public.lovely_practice_links
  for update
  to authenticated
  using ((select public.lovely_is_allowed()))
  with check ((select public.lovely_is_allowed()));

drop policy if exists "lovely_links_delete" on public.lovely_practice_links;
create policy "lovely_links_delete"
  on public.lovely_practice_links
  for delete
  to authenticated
  using ((select public.lovely_is_allowed()));

-- ─────────────────────────────────────────────
-- 5-2. 추억 앨범 사진 저장소 (Supabase Storage)
--      버킷은 비공개이고, 파일 경로는 <로그인 사용자 id>/<파일명>입니다.
--      앱은 매번 1시간짜리 서명 URL을 만들어 화면에 보여 줍니다.
-- ─────────────────────────────────────────────
insert into storage.buckets (id, name, public)
values ('lovely-memories', 'lovely-memories', false)
on conflict (id) do update set public = false;

drop policy if exists "lovely_memories_storage_read" on storage.objects;
create policy "lovely_memories_storage_read"
  on storage.objects
  for select
  to authenticated
  using (
    bucket_id = 'lovely-memories'
    and (select public.lovely_is_allowed())
  );

drop policy if exists "lovely_memories_storage_insert" on storage.objects;
create policy "lovely_memories_storage_insert"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'lovely-memories'
    and (select public.lovely_is_allowed())
    and auth.uid()::text = (storage.foldername(name))[1]
  );

drop policy if exists "lovely_memories_storage_delete" on storage.objects;
create policy "lovely_memories_storage_delete"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'lovely-memories'
    and (select public.lovely_is_allowed())
  );

-- ─────────────────────────────────────────────
-- 6. 권한 정리
--    공개 게시판은 RPC로만, 비밀 공간은 로그인 사용자만.
-- ─────────────────────────────────────────────
revoke all on table public.lovely_posts from anon, authenticated;
revoke all on table public.lovely_comments from anon, authenticated;
revoke all on table public.lovely_likes from anon, authenticated;
revoke all on table public.lovely_allowed_users from anon, authenticated;

grant select, insert, update, delete on table public.lovely_secret_posts to authenticated;
grant select, insert, update on table public.lovely_settings to authenticated;
grant select, insert, update, delete on table public.lovely_memories to authenticated;
grant select, insert, update, delete on table public.lovely_projects to authenticated;
grant select, insert, update, delete on table public.lovely_practice_links to authenticated;

revoke all on table public.lovely_memories from anon;
revoke all on table public.lovely_projects from anon;
revoke all on table public.lovely_practice_links from anon;

revoke all on function public.lovely_create_post(text, text, text) from public;
revoke all on function public.lovely_update_post(uuid, text, text, text) from public;
revoke all on function public.lovely_delete_post(uuid, text) from public;
revoke all on function public.lovely_list_posts(integer, integer, text) from public;
revoke all on function public.lovely_list_comments(uuid) from public;
revoke all on function public.lovely_create_comment(uuid, text, text, text) from public;
revoke all on function public.lovely_delete_comment(uuid, text) from public;
revoke all on function public.lovely_toggle_like(uuid, text) from public;
revoke all on function public.lovely_is_allowed() from public;

grant execute on function public.lovely_create_post(text, text, text) to anon, authenticated;
grant execute on function public.lovely_update_post(uuid, text, text, text) to anon, authenticated;
grant execute on function public.lovely_delete_post(uuid, text) to anon, authenticated;
grant execute on function public.lovely_list_posts(integer, integer, text) to anon, authenticated;
grant execute on function public.lovely_list_comments(uuid) to anon, authenticated;
grant execute on function public.lovely_create_comment(uuid, text, text, text) to anon, authenticated;
grant execute on function public.lovely_delete_comment(uuid, text) to anon, authenticated;
grant execute on function public.lovely_toggle_like(uuid, text) to anon, authenticated;
grant execute on function public.lovely_is_allowed() to authenticated;

-- ─────────────────────────────────────────────
-- 선택 사항: 실시간 새로고침을 쓰고 싶다면 아래 주석을 해제하세요.
-- (대시보드 Database → Replication 에서도 테이블을 켜야 합니다.)
-- ─────────────────────────────────────────────
-- alter publication supabase_realtime add table public.lovely_posts;
-- alter publication supabase_realtime add table public.lovely_comments;
-- alter publication supabase_realtime add table public.lovely_secret_posts;
