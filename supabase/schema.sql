-- Слепок схемы базы данных проекта «Игры канала — Raizedow» (Supabase / Postgres)
-- Перед запуском в новом проекте замени <ADMIN_USER_UUID> на реальный UID из Authentication -> Users.
-- Секретные ключи (service_role / sb_secret_...) сюда не добавляются.

create table if not exists public.games (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  cover_url text,
  status text not null default 'planned'::text,
  rating numeric,
  verdict text,
  deaths integer not null default 0,
  is_dlc boolean not null default false,
  tags text[] not null default '{}'::text[],
  completed_at date,
  review_url text,
  requested_by text,
  reactions jsonb not null default '{"fire": 0, "clown": 0, "skull": 0, "sleep": 0}'::jsonb,
  created_at timestamp with time zone not null default now(),
  updated_at timestamp with time zone not null default now(),
  votes integer not null default 0,
  constraint games_deaths_check check (deaths >= 0),
  constraint games_rating_check check (rating >= 0::numeric and rating <= 10::numeric),
  constraint games_status_check check (
    status = any (array['playing'::text, 'completed'::text, 'planned'::text, 'paused'::text, 'dropped'::text, 'pending'::text])
  ),
  constraint games_votes_check check (votes >= 0)
);

create index if not exists idx_games_status on public.games using btree (status);
create index if not exists idx_games_title_lower on public.games using btree (lower(title));

-- Автообновление поля updated_at
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public
as $function$
begin
  new.updated_at = now();
  return new;
end;
$function$;

drop trigger if exists trg_games_updated_at on public.games;
create trigger trg_games_updated_at
  before update on public.games
  for each row
  execute function public.set_updated_at();

-- Row Level Security и минимально необходимые привилегии
alter table public.games enable row level security;

revoke all on table public.games from public, anon, authenticated;
grant select on table public.games to anon;
grant select, insert, update, delete on table public.games to authenticated;

drop policy if exists "Public can view approved games" on public.games;
create policy "Public can view approved games"
  on public.games
  as permissive
  for select
  to anon
  using (status <> 'pending'::text);

drop policy if exists "Admin full access" on public.games;
create policy "Admin full access"
  on public.games
  as permissive
  for all
  to authenticated
  using ((select auth.uid()) = '<ADMIN_USER_UUID>'::uuid)
  with check ((select auth.uid()) = '<ADMIN_USER_UUID>'::uuid);

-- RPC: голосование зрителей за следующую игру из статуса 'planned'
create or replace function public.switch_vote(
  p_new_game_id uuid default null::uuid,
  p_old_game_id uuid default null::uuid
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_old_votes integer := null;
  v_new_votes integer := null;
begin
  -- Снимаем старый голос, если юзер переголосовал или отменил выбор
  if p_old_game_id is not null and p_old_game_id is distinct from p_new_game_id then
    update public.games
    set votes = greatest(0, votes - 1)
    where id = p_old_game_id
      and status = 'planned'
    returning votes into v_old_votes;
  end if;

  -- Начисляем новый голос (строго для игр со статусом 'planned')
  if p_new_game_id is not null and p_new_game_id is distinct from p_old_game_id then
    update public.games
    set votes = votes + 1
    where id = p_new_game_id
      and status = 'planned'
    returning votes into v_new_votes;

    if v_new_votes is null then
      raise exception 'Game not found or not in planned status';
    end if;
  end if;

  return jsonb_build_object(
    'old_id', p_old_game_id,
    'old_votes', v_old_votes,
    'new_id', p_new_game_id,
    'new_votes', v_new_votes
  );
end;
$function$;

-- RPC: переключение реакций на публичных играх
create or replace function public.toggle_reaction(
  p_game_id uuid,
  p_reaction text,
  p_delta integer
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $function$
declare
  v_updated jsonb;
begin
  if p_reaction not in ('fire', 'skull', 'clown', 'sleep') then
    raise exception 'Invalid reaction key';
  end if;

  if p_delta not in (-1, 1) then
    raise exception 'Invalid delta';
  end if;

  update public.games
  set reactions = jsonb_set(
    reactions,
    array[p_reaction],
    to_jsonb(greatest(0, coalesce((reactions ->> p_reaction)::integer, 0) + p_delta)),
    true
  )
  where id = p_game_id
    and status <> 'pending'
  returning reactions into v_updated;

  if v_updated is null then
    raise exception 'Game not found or not public';
  end if;

  return v_updated;
end;
$function$;

grant execute on function public.switch_vote(uuid, uuid) to anon, authenticated;
grant execute on function public.toggle_reaction(uuid, text, integer) to anon, authenticated;
