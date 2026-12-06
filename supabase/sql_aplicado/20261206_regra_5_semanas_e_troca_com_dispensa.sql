-- s25 (06/12/2026) — Regra das 5 semanas + troca com dispensa + piso de 50K do IR fora da temporada
-- APLICADO em PROD (wfmvjzwkffetqaqbvlib) via migrations do Supabase. Este arquivo guarda os objetos NOVOS
-- e descreve os patches em funções existentes. Texto integral das migrations: histórico do Supabase
-- (list_migrations): regra_5_semanas_bloqueio_dispensados, troca_com_dispensa, ir_fora_da_temporada_piso_50k,
-- get_dispensas_previa, get_troca_dispensas.

-- ===== 1. Regra das 5 semanas =====
-- tabelas: player_exits(player_id, team_id, season_id, week, kind release|trade, tx_id)
--          player_team_blocks(player_id, team_id, season_id, until_week, source_tx)  [RLS: só admin lê]
-- funções: semana_liga_atual() = max(roster_locks.week_number) da temporada corrente
--          jogador_bloqueado(player, team, week default null) -> until_week ou null (bloqueado enquanto until_week > semana)
--          checar_bloqueio(player, team, week) -> raise 'Regra das 5 semanas: ...'
--          get_bloqueios_time() -> (player_id, full_name, until_week, current_week) do time atual
-- trigger trg_registrar_saidas (AFTER INSERT/UPDATE OF status em transactions, quando vira 'executed', type release|trade):
--   * trade: grava player_exits do time de origem
--   * release: bloqueio de quem dispensou (semana+5) e de quem teve o jogador nas últimas 5 semanas (saída+5)
-- patches (regexp/replace sobre pg_get_functiondef):
--   dar_lance: perform checar_bloqueio(_player_id, v_team, _week) antes do advisory lock
--   leilao_resolver: and jogador_bloqueado(b.player_id, b.team_id, _week) is null no filtro de lances
--   propor_troca / simular_troca / executar_troca: bloqueio para quem RECEBE o jogador
--   consolidar_minimo_elencos: candidato não pode estar bloqueado para o time

-- ===== 2. Troca com dispensa =====
-- transaction_items.asset_type aceita 'release' (player_id + from_team_id; to_team_id nulo)
-- troca_projecao: soma a dispensa (sai salário, entra multa do ano via dispensa_efeito, -1 vaga)
-- propor_troca (reescrita): valida release (só time proponente, jogador ativo, fora da troca, sem repetição),
--   exige ao menos 1 item que não seja dispensa, valida cap 70M / 15 vagas / mínimo 12 de todos os times
-- simular_troca: rel CTE + validação do jogador da dispensa
-- executar_troca: após os itens, cria transação filha type=release (notes 'Dispensa anexada à troca <id>'),
--   executa executar_dispensa_core; qualquer falha reverte tudo e a troca fica 'failed'
-- trocas_motivo_invalido: invalida se o jogador da dispensa não está mais ativo no time

create or replace function public.get_dispensas_previa()
returns table(player_id uuid, salary bigint, multa bigint)
language sql stable security definer set search_path to 'public' as $$
  select re.player_id, ef.salary, ef.multa
  from public.roster_entries re
  join public.seasons s on s.is_current = true and s.start_year = re.season
  cross join lateral public.dispensa_efeito(re.id) ef
  where re.team_id = public.current_team_id() and re.status = 'active';
$$;
grant execute on function public.get_dispensas_previa() to authenticated;

create or replace function public.get_troca_dispensas(_tx_ids uuid[])
returns table(transaction_id uuid, player_id uuid, salary bigint, multa bigint)
language sql stable security definer set search_path to 'public' as $$
  select i.transaction_id, i.player_id, coalesce(ef.salary,0)::bigint, coalesce(ef.multa,0)::bigint
  from public.transaction_items i
  join public.transactions t on t.id = i.transaction_id
  join public.seasons s on s.id = t.season_id
  left join public.roster_entries re on re.player_id = i.player_id and re.team_id = i.from_team_id
    and re.season = s.start_year and re.status = 'active'
  left join lateral public.dispensa_efeito(re.id) ef on re.id is not null
  where i.asset_type = 'release' and i.transaction_id = any(_tx_ids)
    and (public.has_role('admin') or public.tx_involves_my_team(i.transaction_id));
$$;
grant execute on function public.get_troca_dispensas(uuid[]) to authenticated;

-- ===== 3. IR fora da temporada: piso de 50K =====
-- ir_cap_hit(salary) = least(salary, greatest(round(salary*0.2), 50000))
-- usado em team_cap_usage, simular_troca, troca_projecao, executar_ir, solicitar_ir, reativar_ir, trg_email_tx_executed
create or replace function public.ir_cap_hit(_salary bigint) returns bigint language sql immutable set search_path to 'public' as $$
  select least(coalesce(_salary,0), greatest(round(coalesce(_salary,0)*0.2)::bigint, 50000)); $$;
