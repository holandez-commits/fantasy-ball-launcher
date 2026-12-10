import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { supabase } from "../integrations/supabase/client";
import { ChevronRight, Download, Shield } from "lucide-react";
import { useAuth } from "../lib/auth";

type TeamRow = {
  id: string;
  name: string;
  abbreviation: string;
  slug: string;
  conference: string | null;
  primary_color: string | null;
  logo_url: string | null;
  gm: { id: string; full_name: string; nickname: string | null } | null;
};

export const Route = createFileRoute("/elencos")({
  head: () => ({
    meta: [
      { title: "Elencos — Liga Bola Presa de Fantasy" },
      { name: "description", content: "Times e elencos da temporada atual da Liga Bola Presa." },
      { property: "og:title", content: "Elencos — Liga Bola Presa" },
      { property: "og:description", content: "Times e elencos da temporada atual." },
    ],
  }),
  component: ElencosPage,
});

// Ordem fixa das conferências (a mesma das abas da classificação).
const CONFERENCES = ["Donut", "Bad Boys"] as const;

type ExportRow = {
  tipo: string;
  time_nome: string;
  conferencia: string | null;
  jogador: string | null;
  posicao: string | null;
  status: string | null;
  calouro: boolean | null;
  sal_26_27: number | null;
  sal_27_28: number | null;
  sal_28_29: number | null;
  sal_29_30: number | null;
  sal_30_31: number | null;
};

function csvCell(v: string | number | boolean | null | undefined): string {
  if (v === null || v === undefined) return "";
  const s = typeof v === "boolean" ? (v ? "Sim" : "Não") : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function buildCsv(rows: ExportRow[]): string {
  const head = [
    "Tipo", "Time", "Conferência", "Jogador", "Posição", "Status", "Calouro",
    "Salário 26/27", "Salário 27/28", "Salário 28/29", "Salário 29/30", "Salário 30/31",
  ];
  const lines = rows.map((r) =>
    [
      r.tipo, r.time_nome, r.conferencia, r.jogador, r.posicao, r.status, r.calouro,
      r.sal_26_27, r.sal_27_28, r.sal_28_29, r.sal_29_30, r.sal_30_31,
    ].map(csvCell).join(","),
  );
  // BOM para o Excel abrir os acentos corretamente.
  return "\uFEFF" + [head.join(","), ...lines].join("\r\n");
}

function ExportarElencosButton() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function baixar() {
    setBusy(true);
    setErr(null);
    // A RPC existe só no banco vivo (types.ts está defasado): chamada tipada de forma frouxa.
    const rpc = supabase.rpc as unknown as (
      fn: string,
    ) => Promise<{ data: ExportRow[] | null; error: { message: string } | null }>;
    const { data, error } = await rpc.call(supabase, "exportar_elencos");
    if (error || !data) {
      setErr(error?.message ?? "Falha ao gerar o arquivo.");
      setBusy(false);
      return;
    }
    const blob = new Blob([buildCsv(data)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `elencos-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setBusy(false);
  }

  return (
    <div className="mt-5">
      <button
        type="button"
        onClick={baixar}
        disabled={busy}
        className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium transition-colors hover:border-[color:var(--court)] hover:bg-muted/40 disabled:opacity-60"
      >
        <Download className="h-4 w-4" />
        {busy ? "Gerando…" : "Baixar elencos (CSV)"}
      </button>
      {err && <p className="mt-2 text-sm text-destructive">{err}</p>}
    </div>
  );
}

function ElencosPage() {
  const { user, isGm, isAdmin } = useAuth();
  const [teams, setTeams] = useState<TeamRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      const { data, error: err } = await supabase
        .from("teams")
        .select("id, name, abbreviation, slug, conference, primary_color, logo_url, gm:gms(id, full_name, nickname)")
        .eq("is_active", true)
        .order("name");
      if (cancelled) return;
      if (err) setError(err.message);
      else setTeams((data as unknown as TeamRow[]) ?? []);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Agrupa por conferência; time sem conferência cai em "Outros" (só aparece se existir).
  const groups = useMemo(() => {
    const known = CONFERENCES.map((c) => ({ name: c as string, teams: teams.filter((t) => t.conference === c) }));
    const others = teams.filter((t) => !t.conference || !(CONFERENCES as readonly string[]).includes(t.conference));
    return [...known, { name: "Outros", teams: others }].filter((g) => g.teams.length > 0);
  }, [teams]);

  return (
    <div className="mx-auto max-w-6xl px-4 py-10 md:px-8 md:py-14">
      <p className="text-xs uppercase tracking-[0.25em] text-[color:var(--court)]">Times & jogadores</p>
      <h1 className="mt-3 font-display text-4xl tracking-tight md:text-5xl">Elencos</h1>
      <p className="mt-3 max-w-2xl text-base leading-relaxed text-muted-foreground">
        Escolha um time para ver o elenco.
      </p>
      {user && (isGm || isAdmin) && <ExportarElencosButton />}

      <div className="mt-8">
        {loading && <p className="text-sm text-muted-foreground">Carregando times…</p>}
        {error && <p className="text-sm text-destructive">Erro ao carregar times: {error}</p>}
        {!loading && !error && teams.length === 0 && <EmptyTeams />}
        {!loading && !error && teams.length > 0 && (
          <div className="space-y-8">
            {groups.map((g) => (
              <section key={g.name}>
                <div className="mb-3 flex items-baseline gap-3 border-b border-border pb-2">
                  <h2 className="font-display text-xl tracking-tight">{g.name}</h2>
                  <span className="text-xs uppercase tracking-wider text-muted-foreground">
                    {g.teams.length} times
                  </span>
                </div>
                <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {g.teams.map((team) => (
                    <li key={team.id}>
                      <TeamCard team={team} />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function TeamCard({ team }: { team: TeamRow }) {
  const primary = team.primary_color || "var(--chrome)";
  return (
    <Link
      to="/times/$slug"
      params={{ slug: team.slug }}
      className="group flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5 transition-colors hover:border-[color:var(--court)] hover:bg-muted/40"
      style={{ borderLeftWidth: 4, borderLeftColor: primary }}
    >
      <div
        className="flex h-9 w-9 flex-none items-center justify-center overflow-hidden rounded-full text-[11px] font-semibold text-white"
        style={{ background: primary }}
      >
        {team.logo_url ? (
          <img src={team.logo_url} alt={team.name} className="h-full w-full object-cover" />
        ) : (
          <span>{team.abbreviation}</span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium leading-tight">{team.name}</p>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">{team.gm ? team.gm.full_name : "—"}</p>
      </div>
      <ChevronRight className="h-4 w-4 flex-none text-muted-foreground/50 transition-colors group-hover:text-[color:var(--court)]" />
    </Link>
  );
}

function EmptyTeams() {
  return (
    <div className="rounded-xl border border-dashed border-border bg-card p-8 text-center">
      <Shield className="mx-auto h-8 w-8 text-muted-foreground" />
      <p className="mt-3 font-display text-lg">Nenhum time cadastrado ainda</p>
      <p className="mt-2 text-sm text-muted-foreground">
        Cadastre as franquias da liga pelo painel do Supabase (tabela <code>teams</code>).
      </p>
      <Link to="/gms" className="mt-4 inline-block text-sm font-medium text-[color:var(--court)] hover:underline">
        Ver GMs cadastrados →
      </Link>
    </div>
  );
}
