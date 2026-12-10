-- 10/12/2026 — exportar_elencos(): CSV de elencos (só GM/admin logado). Aplicado em PROD.
-- Retorna 1 linha por jogador (temporada atual, times ativos) + 1 linha 'Multa' por time (multas > 0),
-- com salário/multa por ano 26/27..30/31. anon sem acesso.
create or replace function public.exportar_elencos()
returns table(
  tipo text, time_nome text, conferencia text, jogador text, posicao text, status text, calouro boolean,
  sal_26_27 bigint, sal_27_28 bigint, sal_28_29 bigint, sal_29_30 bigint, sal_30_31 bigint
)
language plpgsql stable security definer set search_path = public as $$
begin
  if auth.uid() is null or not (public.has_role('gm'::app_role) or public.has_role('admin'::app_role)) then
    raise exception 'Acesso restrito a GMs logados';
  end if;
  return query
  select 'Jogador'::text, t.name, t.conference, p.full_name,
         coalesce(p.posicao_liga, re.position),
         case when re.status = 'injured_reserve'
              then case re.ir_type when 'partial' then 'Lesionado (parcial)' else 'Lesionado (fora da temporada)' end
              else 'Ativo' end,
         coalesce(re.contrato_calouro, false),
         (sum(c.salary) filter (where c.season_label = '26/27'))::bigint,
         (sum(c.salary) filter (where c.season_label = '27/28'))::bigint,
         (sum(c.salary) filter (where c.season_label = '28/29'))::bigint,
         (sum(c.salary) filter (where c.season_label = '29/30'))::bigint,
         (sum(c.salary) filter (where c.season_label = '30/31'))::bigint
  from roster_entries re
  join teams t on t.id = re.team_id and t.is_active
  join players p on p.id = re.player_id
  left join roster_contract_years c on c.roster_entry_id = re.id
  where re.season = (select start_year from seasons where is_current limit 1)
  group by t.name, t.conference, p.full_name, p.posicao_liga, re.position, re.status, re.ir_type, re.contrato_calouro
  union all
  select 'Multa'::text, t.name, t.conference, null::text, null::text, null::text, null::boolean,
         (sum(tp.amount) filter (where s.label = '26/27'))::bigint,
         (sum(tp.amount) filter (where s.label = '27/28'))::bigint,
         (sum(tp.amount) filter (where s.label = '28/29'))::bigint,
         (sum(tp.amount) filter (where s.label = '29/30'))::bigint,
         (sum(tp.amount) filter (where s.label = '30/31'))::bigint
  from team_penalties tp
  join teams t on t.id = tp.team_id and t.is_active
  join seasons s on s.id = tp.season_id
  where tp.amount > 0
  group by t.name, t.conference
  order by 1 desc, 2, 4;
end $$;
revoke all on function public.exportar_elencos() from public, anon;
grant execute on function public.exportar_elencos() to authenticated;
