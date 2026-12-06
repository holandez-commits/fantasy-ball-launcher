-- 2026-12-05 — Posição e link ESPN dos free agents.
-- Migration aplicada em PROD: fa_posicao_liga_e_busca_espn
-- 1) posição da liga guardada no jogador (preenchida aos poucos: Basketball Reference / manual)
alter table public.players
  add column if not exists posicao_liga text,
  add column if not exists posicao_liga_fonte text,
  add column if not exists posicao_liga_em timestamptz;

alter table public.players drop constraint if exists players_posicao_liga_check;
alter table public.players add constraint players_posicao_liga_check
  check (posicao_liga is null or posicao_liga = any (array['PG','SG','SF','PF','C','PG/SG','SG/SF','SF/PF','PF/C']));

-- 2) posicao_conhecida: mesma ordem de antes; posicao_liga entra como ÚLTIMO fallback
create or replace function public.posicao_conhecida(_player uuid)
 returns text
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select coalesce(
    (select re.position from public.roster_entries re
      where re.player_id = _player and re.position is not null
      order by re.season desc limit 1),
    (select t.email_snapshot->>'pos'
       from public.transactions t
       join public.transaction_items ti on ti.transaction_id = t.id and ti.asset_type = 'player'
      where t.type = 'release' and ti.player_id = _player and t.email_snapshot->>'pos' is not null
      order by t.created_at desc limit 1),
    (select w.position from public.weekly_rosters w
      where w.player_id = _player and w.position is not null
      order by w.created_at desc limit 1),
    (select p.posicao_liga from public.players p where p.id = _player)
  );
$function$;

-- 3) posição dos FAs para a lista do leilão (jogador fora de elenco na temporada atual)
create or replace function public.get_posicoes_fa()
 returns table(player_id uuid, posicao text)
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select p.id, public.posicao_conhecida(p.id)
  from public.players p
  where not p.is_pending
    and not exists (select 1 from public.roster_entries re
                    join public.seasons s on s.start_year = re.season and s.is_current
                    where re.player_id = p.id)
    and public.posicao_conhecida(p.id) is not null;
$function$;
revoke all on function public.get_posicoes_fa() from public;
grant execute on function public.get_posicoes_fa() to anon, authenticated, service_role;

-- 4) apoio à busca de espn_id (pg_net é assíncrono): guarda o pedido e o resultado
create table if not exists public.espn_busca (
  id bigserial primary key,
  player_id uuid not null references public.players(id) on delete cascade,
  consulta text not null,
  request_id bigint,
  status text not null default 'pedido',   -- pedido | aplicado | ambiguo | sem_resultado | conflito | erro
  espn_id text,
  candidatos jsonb,
  created_at timestamptz not null default now()
);
alter table public.espn_busca enable row level security;  -- sem policies: só service_role/SQL

-- Dados (feitos por SQL avulso, não repetir): espn_id preenchido via
-- site.web.api.espn.com/apis/common/v3/search?type=player (pg_net) só para nome normalizado idêntico,
-- resultado único e ID não usado por outro jogador. Conflitos (linhas duplicadas em players) ficaram sem link.
