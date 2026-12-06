-- 2026-12-05 — RPC admin para gravar a posição da liga de um jogador.
-- Migration aplicada em PROD: definir_posicao_liga_admin
create or replace function public.definir_posicao_liga(_player uuid, _pos text, _fonte text default 'manual')
 returns text
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if not public.has_role('admin') then
    raise exception 'Apenas o admin pode definir a posição.';
  end if;
  if _pos is null or _pos <> all (array['PG','SG','SF','PF','C','PG/SG','SG/SF','SF/PF','PF/C']) then
    raise exception 'Posição inválida: %.', _pos;
  end if;
  update public.players
     set posicao_liga = _pos, posicao_liga_fonte = coalesce(nullif(btrim(_fonte), ''), 'manual'),
         posicao_liga_em = now(), updated_at = now()
   where id = _player;
  if not found then raise exception 'Jogador % inexistente.', _player; end if;
  return _pos;
end;
$function$;
revoke all on function public.definir_posicao_liga(uuid, text, text) from public, anon;
grant execute on function public.definir_posicao_liga(uuid, text, text) to authenticated, service_role;
