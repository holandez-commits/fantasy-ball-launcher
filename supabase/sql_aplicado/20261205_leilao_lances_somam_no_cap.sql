-- 2026-12-05 — Leilão de FA: os lances ativos da semana dividem o cap disponível.
-- Antes: cada lance era comparado sozinho com o cap (2 vagas e $2M livres permitiam 2 lances de $2M).
-- Agora: lance + soma dos OUTROS lances ativos do time na semana <= cap disponível.
-- Reduzir um lance ativo já existente é sempre permitido. dar_lance_novo herda a regra (chama dar_lance).
-- Migration aplicada em PROD: leilao_lances_somam_no_cap
CREATE OR REPLACE FUNCTION public.dar_lance(_player_id uuid, _salary_offer bigint, _week integer)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_gm        uuid := public.current_gm_id();
  v_team      uuid := public.current_team_id();
  v_season_id uuid;
  v_start     integer;
  v_open      boolean;
  v_avail     bigint;
  v_bid       uuid;
  v_old       bigint;
  v_old_status text;
  v_slots     integer;
  v_used      integer;
  v_outros    bigint;
begin
  if v_team is null then
    raise exception 'Você não tem um time ativo (não é GM?).';
  end if;

  select id, start_year into v_season_id, v_start from public.seasons where is_current = true;

  select is_open into v_open from public.market_state where season_id = v_season_id;
  if coalesce(v_open, false) then
    raise exception 'Mercado aberto — lances de free agent estão fechados agora.';
  end if;

  if _salary_offer < 750000 then
    raise exception 'Lance mínimo é 750.000.';
  end if;

  if not exists (select 1 from public.players where id = _player_id) then
    raise exception 'Jogador % inexistente.', _player_id;
  end if;

  if exists (select 1 from public.roster_entries re
             join public.seasons s on s.start_year = re.season
             where s.id = v_season_id and re.player_id = _player_id) then
    raise exception 'Jogador está em elenco nesta temporada (não é free agent).';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('lance:' || v_team::text, 0));

  select available into v_avail from public.team_cap_usage(v_season_id) where team_id = v_team;
  v_avail := coalesce(v_avail, 0);

  -- lance já existente neste jogador (para permitir editar/reduzir)
  select id, salary_offer, status into v_bid, v_old, v_old_status from public.free_agent_bids
  where season_id = v_season_id and week_number = _week and player_id = _player_id and team_id = v_team;

  -- soma dos OUTROS lances ativos do time na semana: o cap é um só e é dividido entre os lances
  v_outros := coalesce((select sum(b.salary_offer) from public.free_agent_bids b
                        where b.team_id = v_team and b.season_id = v_season_id
                          and b.week_number = _week and b.status = 'active'
                          and b.player_id is distinct from _player_id), 0);

  -- reduzir um lance ativo já existente é sempre permitido; qualquer outra coisa precisa caber
  if not (v_bid is not null and v_old_status = 'active' and _salary_offer <= v_old) then
    if _salary_offer + v_outros > v_avail then
      raise exception 'Lance % acima do seu cap disponível: você tem % de cap e já comprometeu % em outros lances ativos (sobram % para este lance).',
        _salary_offer, v_avail, v_outros, greatest(0, v_avail - v_outros);
    end if;
  end if;

  v_slots := greatest(0, 15 - (select count(*) from public.roster_entries re
                               where re.team_id = v_team and re.season = v_start
                                 and re.status <> 'injured_reserve'));
  v_used := (select count(*) from public.free_agent_bids b
             where b.team_id = v_team and b.season_id = v_season_id
               and b.week_number = _week and b.status = 'active'
               and b.player_id <> _player_id);
  if v_used >= v_slots then
    if v_slots = 0 then
      raise exception 'Seu time está com 15 jogadores ativos: sem vaga, sem lances disponíveis.';
    end if;
    raise exception 'Limite de lances atingido: seu time tem % vaga(s) livre(s) e já tem % lance(s) ativo(s). Retire um lance para dar outro.', v_slots, v_used;
  end if;

  if v_bid is not null then
    update public.free_agent_bids
       set salary_offer = _salary_offer, status = 'active', gm_id = v_gm
     where id = v_bid;
  else
    insert into public.free_agent_bids (season_id, week_number, player_id, team_id, gm_id, salary_offer)
    values (v_season_id, _week, _player_id, v_team, v_gm, _salary_offer)
    returning id into v_bid;
  end if;

  return v_bid;
end;
$function$;
