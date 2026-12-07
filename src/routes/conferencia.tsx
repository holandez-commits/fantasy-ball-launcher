import { createFileRoute, Link } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useRequireAuth } from "@/lib/auth";
import { supabase } from "@/integrations/supabase/client";
import { callRpc } from "@/lib/market";
import { cn } from "@/lib/utils";
import { normalizeNick, parseExternalUrl, readConfrontoFromGviz, type ConfrontoOriented } from "@/lib/confronto-sheet";
import { fetchGviz, serverClient } from "@/lib/confronto-server";
import type { Payload } from "@/components/TimelineSemana";

// Página ESCONDIDA de conferência: planilha (como o /confronto lê hoje) × motor novo.
// Só leitura. Serve para acompanhar, dia a dia, se os dois batem antes de desvincular da planilha.

type PlayerSheet = { name: string; stats: number[] };
type SheetSide = { cats: number[]; players: PlayerSheet[] };
type SheetGame = {
  gameId: string;
  ok: boolean;
  reason?: string;
  homeScore?: number;
  awayScore?: number;
  tied?: number;
  home?: SheetSide;
  away?: SheetSide;
};

const lerPlanilhasFn = createServerFn({ method: "POST" })
  .inputValidator((ids: string[]) => ids)
  .handler(async ({ data: ids }): Promise<SheetGame[]> => {
    const sb = serverClient();
    const { data: games } = await sb
      .from("games")
      .select("id, external_url, home_team_id, away_team_id")
      .in("id", ids);
    const list = (games ?? []) as { id: string; external_url: string | null; home_team_id: string; away_team_id: string }[];
    const teamIds = [...new Set(list.flatMap((g) => [g.home_team_id, g.away_team_id]))];
    const { data: teams } = await sb.from("teams").select("id, sheet_nickname").in("id", teamIds);
    const nick = new Map<string, string>(
      ((teams ?? []) as { id: string; sheet_nickname: string | null }[]).map((t) => [t.id, t.sheet_nickname ?? ""]),
    );
    return Promise.all(
      list.map(async (g): Promise<SheetGame> => {
        try {
          const u = g.external_url ? parseExternalUrl(g.external_url) : null;
          if (!u) return { gameId: g.id, ok: false, reason: "sem planilha" };
          const text = await fetchGviz(u.docId, u.gid, false);
          const d = readConfrontoFromGviz(text, nick.get(g.home_team_id) ?? "", nick.get(g.away_team_id) ?? "");
          const side = (s: ConfrontoOriented["home"]): SheetSide => ({
            cats: s.categories.map((c) => Number(c.value)),
            players: s.players
              .filter((p) => p.name && p.played)
              .map((p) => ({
                name: p.name as string,
                stats: [p.pts, p.reb, p.ast, p.stl, p.blk, p.three_pm, p.turnovers].map((v) => v ?? 0),
              })),
          });
          return {
            gameId: g.id,
            ok: true,
            homeScore: d.homeScore,
            awayScore: d.awayScore,
            tied: d.tiedCategories,
            home: side(d.home),
            away: side(d.away),
          };
        } catch (e) {
          return { gameId: g.id, ok: false, reason: e instanceof Error ? e.message : String(e) };
        }
      }),
    );
  });

export const Route = createFileRoute("/conferencia")({
  head: () => ({ meta: [{ title: "Conferência planilha × motor — Liga Bola Presa" }] }),
  component: ConferenciaPage,
});

const CATS = ["PTS", "REB", "AST", "ROU", "TOC", "3PT", "TO"];
const CAT_ORDER: Record<string, number> = { pts: 0, reb: 1, ast: 2, stl: 3, blk: 4, "3pm": 5, tpm: 5, to: 6, tov: 6 };

type GameRow = { id: string; game_code: string | null; game_number_in_week: number | null; home: string; away: string; status: string };
type Engine = { semEsc: string[]; cats: { home: number[]; away: number[] }; homeScore: number; awayScore: number; players: { home: PlayerSheet[]; away: PlayerSheet[] } };
type Linha = { game: GameRow; sheet?: SheetGame; engine?: Engine | null };

function engineFrom(p: Payload): Engine {
  const home = Array(7).fill(0) as number[];
  const away = Array(7).fill(0) as number[];
  for (const c of p.placar) {
    const i = CAT_ORDER[c.category_key];
    if (i === undefined) continue;
    home[i] = Number(c.home_value);
    away[i] = Number(c.away_value);
  }
  const players = (lado: "home" | "away"): PlayerSheet[] =>
    p.slots
      .filter((s) => s.lado === lado && s.usado && p.jogadores[s.usado] && (s.fonte === "titular" || s.fonte === "reserva" || s.fonte === "reserva_provisorio"))
      .map((s) => ({
        name: p.jogadores[s.usado as string].nome,
        stats: [s.pts, s.reb, s.ast, s.stl, s.blk, s.tpm, s.tov],
      }));
  return {
    semEsc: p.sem_escalacao ?? [],
    cats: { home, away },
    homeScore: p.placar[0]?.home_score ?? 0,
    awayScore: p.placar[0]?.away_score ?? 0,
    players: { home: players("home"), away: players("away") },
  };
}

function diffJogadores(sheet: PlayerSheet[], eng: PlayerSheet[]) {
  const norm = (a: PlayerSheet[]) => new Map(a.map((p) => [normalizeNick(p.name), p]));
  const S = norm(sheet);
  const E = norm(eng);
  const out: { nome: string; tipo: "so_planilha" | "so_motor" | "stats"; s?: number[]; e?: number[] }[] = [];
  for (const [k, s] of S) {
    const e = E.get(k);
    if (!e) out.push({ nome: s.name, tipo: "so_planilha", s: s.stats });
    else if (s.stats.some((v, i) => v !== e.stats[i])) out.push({ nome: s.name, tipo: "stats", s: s.stats, e: e.stats });
  }
  for (const [k, e] of E) if (!S.has(k)) out.push({ nome: e.name, tipo: "so_motor", e: e.stats });
  return out;
}

function ConferenciaPage() {
  const { ready } = useRequireAuth();
  if (!ready) return null;
  return <Conteudo />;
}

function Conteudo() {
  const [week, setWeek] = useState<number | null>(null);
  const [linhas, setLinhas] = useState<Linha[]>([]);
  const [loading, setLoading] = useState(false);
  const [aberto, setAberto] = useState<string | null>(null);
  const [at, setAt] = useState<Date | null>(null);
  const seq = useRef(0);

  const carregar = useCallback(async (w: number | null) => {
    const my = ++seq.current;
    setLoading(true);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const sb = supabase as any;
    const { data: season } = await sb.from("seasons").select("id").eq("is_current", true).maybeSingle();
    if (!season) {
      setLoading(false);
      return;
    }
    let semana = w;
    if (semana === null) {
      const { data: pend } = await sb
        .from("games")
        .select("week_number")
        .eq("season_id", season.id)
        .eq("status", "scheduled")
        .eq("is_playoff", false)
        .order("week_number", { ascending: true })
        .limit(1);
      semana = pend?.[0]?.week_number ?? 1;
      setWeek(semana);
    }
    const { data: gs } = await sb
      .from("games")
      .select("id, game_code, game_number_in_week, status, home_team_id, away_team_id")
      .eq("season_id", season.id)
      .eq("week_number", semana)
      .order("game_number_in_week", { ascending: true });
    const { data: ts } = await sb.from("teams").select("id, name");
    const nome = new Map<string, string>((ts ?? []).map((t: { id: string; name: string }) => [t.id, t.name]));
    const base: Linha[] = (gs ?? []).map(
      (g: { id: string; game_code: string | null; game_number_in_week: number | null; status: string; home_team_id: string; away_team_id: string }) => ({
        game: {
          id: g.id,
          game_code: g.game_code,
          game_number_in_week: g.game_number_in_week,
          status: g.status,
          home: nome.get(g.home_team_id) ?? "?",
          away: nome.get(g.away_team_id) ?? "?",
        },
      }),
    );
    if (my !== seq.current) return;
    setLinhas(base);

    // planilhas em lotes de 6 + motor em paralelo limitado
    const ids = base.map((l) => l.game.id);
    const sheets = new Map<string, SheetGame>();
    for (let i = 0; i < ids.length; i += 6) {
      const r = await lerPlanilhasFn({ data: ids.slice(i, i + 6) });
      for (const s of r) sheets.set(s.gameId, s);
      if (my !== seq.current) return;
    }
    const engines = new Map<string, Engine | null>();
    let idx = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (idx < ids.length) {
          const id = ids[idx++];
          const { data } = await callRpc("app_confronto_projecao", { _game_id: id });
          engines.set(id, data ? engineFrom(data as Payload) : null);
        }
      }),
    );
    if (my !== seq.current) return;
    setLinhas(base.map((l) => ({ ...l, sheet: sheets.get(l.game.id), engine: engines.get(l.game.id) ?? null })));
    setAt(new Date());
    setLoading(false);
  }, []);

  useEffect(() => {
    void carregar(null);
  }, [carregar]);

  const comparaveis = linhas.filter((l) => l.sheet?.ok && l.engine && l.engine.semEsc.length === 0);
  const semEscCount = linhas.filter((l) => l.engine && l.engine.semEsc.length > 0).length;
  const iguais = (l: Linha) => {
    const s = l.sheet!;
    const e = l.engine!;
    const catsOk =
      s.home!.cats.every((v, i) => v === e.cats.home[i]) && s.away!.cats.every((v, i) => v === e.cats.away[i]);
    return catsOk && s.homeScore === e.homeScore && s.awayScore === e.awayScore;
  };
  const nIguais = comparaveis.filter(iguais).length;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6">
      <Link to="/" className="text-sm text-muted-foreground hover:underline">
        ← Início
      </Link>
      <h1 className="mt-1 font-display text-2xl font-medium">Conferência: planilha × motor</h1>
      <p className="mb-4 text-sm text-muted-foreground">
        Compara, por confronto, os números que o site lê da planilha com os que o motor novo calcula a partir dos jogos da
        NBA. Durante os jogos pequenas diferenças são normais (a planilha atualiza com atraso); vale mais olhar os
        confrontos encerrados.
      </p>

      <div className="mb-4 flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-2">
          Semana
          <select
            className="rounded border bg-background px-2 py-1"
            value={week ?? ""}
            onChange={(e) => {
              const w = Number(e.target.value);
              setWeek(w);
              void carregar(w);
            }}
          >
            {Array.from({ length: 24 }, (_, i) => i + 1).map((w) => (
              <option key={w} value={w}>
                {w}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="rounded border px-3 py-1 hover:bg-accent"
          onClick={() => void carregar(week)}
          disabled={loading}
        >
          {loading ? "Carregando…" : "Atualizar"}
        </button>
        <span className="text-muted-foreground">
          {comparaveis.length > 0 && (
            <>
              <strong className="text-foreground">{nIguais}</strong> de {comparaveis.length} confrontos idênticos
            </>
          )}
          {semEscCount > 0 && ` · ${semEscCount} sem escalação no site (fora da conta)`}
          {at ? ` · ${at.toLocaleTimeString("pt-BR")}` : ""}
        </span>
      </div>

      <div className="overflow-hidden rounded-lg border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
              <th className="px-3 py-2 text-left font-semibold">Jogo</th>
              <th className="px-3 py-2 text-left font-semibold">Confronto</th>
              <th className="px-3 py-2 text-center font-semibold">Planilha</th>
              <th className="px-3 py-2 text-center font-semibold">Motor</th>
              <th className="px-3 py-2 text-center font-semibold">Situação</th>
            </tr>
          </thead>
          <tbody>
            {linhas.map((l) => {
              const semEsc = !!l.engine && l.engine.semEsc.length > 0;
              const ok = l.sheet?.ok && l.engine && !semEsc;
              const igual = ok ? iguais(l) : false;
              return (
                <Fragment key={l.game.id}>
                  <tr
                    className={cn("cursor-pointer border-b hover:bg-accent/40", aberto === l.game.id && "bg-accent/30")}
                    onClick={() => setAberto(aberto === l.game.id ? null : l.game.id)}
                  >
                    <td className="px-3 py-2 text-muted-foreground">J{l.game.game_number_in_week ?? "?"}</td>
                    <td className="px-3 py-2">
                      {l.game.home} <span className="text-muted-foreground">×</span> {l.game.away}
                      <span className="ml-2 text-[10px] uppercase text-muted-foreground">{l.game.status}</span>
                    </td>
                    <td className="px-3 py-2 text-center tabular-nums">
                      {l.sheet?.ok ? `${l.sheet.homeScore} × ${l.sheet.awayScore}` : l.sheet ? "—" : "…"}
                    </td>
                    <td className="px-3 py-2 text-center tabular-nums">
                      {l.engine ? `${l.engine.homeScore} × ${l.engine.awayScore}` : l.sheet ? "—" : "…"}
                    </td>
                    <td className="px-3 py-2 text-center">
                      {semEsc ? (
                        <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground" title="O site não tem a escalação deste confronto (semanas 1–3 antigas); o motor não calcula.">
                          sem escalação no site
                        </span>
                      ) : !ok ? (
                        <span className="text-muted-foreground">{l.sheet && !l.sheet.ok ? l.sheet.reason ?? "sem dados" : "…"}</span>
                      ) : igual ? (
                        <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-xs text-emerald-700 dark:text-emerald-300">
                          ✔ idêntico
                        </span>
                      ) : (
                        <span className="rounded bg-red-500/15 px-1.5 py-0.5 text-xs text-red-700 dark:text-red-300">
                          ✖ diferente
                        </span>
                      )}
                    </td>
                  </tr>
                  {aberto === l.game.id && ok && <Detalhe l={l} />}
                </Fragment>
              );
            })}
            {linhas.length === 0 && (
              <tr>
                <td colSpan={5} className="px-3 py-6 text-center text-muted-foreground">
                  {loading ? "Carregando…" : "Nenhum confronto nesta semana."}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Detalhe({ l }: { l: Linha }) {
  const s = l.sheet!;
  const e = l.engine!;
  return (
    <tr className="border-b bg-muted/20">
      <td colSpan={5} className="px-4 py-3">
        <div className="grid gap-4 md:grid-cols-2">
          {(["home", "away"] as const).map((lado) => {
            const sh = s[lado]!;
            const diffs = diffJogadores(sh.players, e.players[lado]);
            return (
              <div key={lado}>
                <div className="mb-1 text-sm font-medium">{lado === "home" ? l.game.home : l.game.away}</div>
                <table className="mb-2 w-full text-xs">
                  <thead>
                    <tr className="text-muted-foreground">
                      <th className="text-left font-normal"></th>
                      {CATS.map((c) => (
                        <th key={c} className="px-1 text-right font-normal">
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="tabular-nums">
                    <tr>
                      <td>Planilha</td>
                      {sh.cats.map((v, i) => (
                        <td key={i} className="px-1 text-right">
                          {v}
                        </td>
                      ))}
                    </tr>
                    <tr>
                      <td>Motor</td>
                      {e.cats[lado].map((v, i) => (
                        <td key={i} className={cn("px-1 text-right", v !== sh.cats[i] && "font-semibold text-red-600 dark:text-red-400")}>
                          {v}
                        </td>
                      ))}
                    </tr>
                  </tbody>
                </table>
                {diffs.length === 0 ? (
                  <p className="text-xs text-muted-foreground">Mesmos jogadores e números.</p>
                ) : (
                  <ul className="space-y-1 text-xs">
                    {diffs.map((d) => (
                      <li key={d.nome}>
                        <span className="font-medium">{d.nome}</span>{" "}
                        {d.tipo === "so_planilha" && (
                          <span className="text-amber-700 dark:text-amber-300">só na planilha ({d.s!.join("/")})</span>
                        )}
                        {d.tipo === "so_motor" && (
                          <span className="text-sky-700 dark:text-sky-300">só no motor ({d.e!.join("/")})</span>
                        )}
                        {d.tipo === "stats" && (
                          <span className="text-red-700 dark:text-red-300">
                            planilha {d.s!.join("/")} × motor {d.e!.join("/")}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
        <p className="mt-2 text-[10px] text-muted-foreground">
          Números dos jogadores: PTS/REB/AST/ROU/TOC/3PT/TO. Clique na linha para fechar.{" "}
          <a href={`/confronto/${l.game.id}`} className="underline">
            Abrir confronto
          </a>
        </p>
      </td>
    </tr>
  );
}
