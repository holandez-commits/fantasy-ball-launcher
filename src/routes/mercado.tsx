import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { useRequireAuth } from "@/lib/auth";
import {
  db,
  callRpc,
  fmtMoney,
  previaMulta,
  fetchCurrentSeason,
  fetchMarketOpen,
  TX_TYPE_LABEL,
  TX_STATUS_LABEL,
  IR_TYPE_LABEL,
  IR_TYPE_RULE,
  irCapSalary,
  irTypeLabel,
  statusTone,
  groupTradeByDirection,
  type CurrentSeason,
  type ContractYear,
  type IrType,
} from "@/lib/market";
import { fetchContractMap, fmtContract } from "@/lib/contracts";
import { MarketStateBanner } from "@/components/MarketStateBanner";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ConfirmButton";
import { MensagemTrocaBox, MensagensTroca, type RespostaTroca } from "@/components/MensagensTroca";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

export const Route = createFileRoute("/mercado")({
  head: () => ({
    meta: [
      { title: "Mercado — Liga Bola Presa de Fantasy" },
      { name: "robots", content: "noindex" },
    ],
  }),
  component: MercadoPage,
});

type RosterPlayer = {
  entryId: string;
  playerId: string;
  name: string;
  position: string | null;
  years: ContractYear[];
  currentSalary: number;
  multaAnos: number;
  multaAnoUniforme: number | null;
  multaTotal: number;
  calouro: boolean;
};

type IrPlayer = {
  entryId: string;
  playerId: string;
  name: string;
  position: string | null;
  irSince: number | null;
  irSinceAt: string | null;
  irType: string | null;
  capSalary: number;
};

type MyTx = {
  id: string;
  type: string;
  status: string;
  created_at: string;
  week_number: number | null;
  playerName: string | null;
};

type TradeItemView = { label: string; fromName: string; toName: string };
type TradeView = {
  id: string;
  status: string;
  isProposer: boolean;
  myApproval: boolean | null; // null = ainda não decidi
  awaiting: string[]; // times que ainda não aceitaram
  items: TradeItemView[];
  deadline: string | null;
  proposerTeam: string | null; // time de quem propôs
  mensagem: string | null; // mensagem do proponente
  respostas: RespostaTroca[]; // mensagens de aceite/recusa dos outros times
};

// Mesma regra do banco (solicitar_ir): http(s)://algo.algo, sem espaços, até 500 caracteres.
function linkNoticiaValido(s: string): boolean {
  const t = s.trim();
  return t.length <= 500 && /^https?:\/\/\S+\.\S+$/i.test(t);
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto max-w-4xl px-4 py-12 md:px-6">{children}</div>;
}

function MercadoPage() {
  const { ready, forbidden, teamId, gmId } = useRequireAuth({ role: "gm" });

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [season, setSeason] = useState<CurrentSeason | null>(null);
  const [marketOpen, setMarketOpen] = useState<boolean | null>(null);
  const [roster, setRoster] = useState<RosterPlayer[]>([]);
  const [irList, setIrList] = useState<IrPlayer[]>([]);
  const [myTx, setMyTx] = useState<MyTx[]>([]);
  const [trades, setTrades] = useState<TradeView[]>([]);
  const [pendingReleaseIds, setPendingReleaseIds] = useState<Set<string>>(new Set());
  const [pendingIrIds, setPendingIrIds] = useState<Set<string>>(new Set());

  const [relTarget, setRelTarget] = useState<RosterPlayer | null>(null);
  const [irTarget, setIrTarget] = useState<RosterPlayer | null>(null);
  const [irChoice, setIrChoice] = useState<IrType | null>(null);
  const [irLink, setIrLink] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [busyTrade, setBusyTrade] = useState<string | null>(null);
  // edição do prazo de aceite (só o proponente): id da troca + valor do datetime-local
  const [prazoEdit, setPrazoEdit] = useState<{ id: string; value: string } | null>(null);
  // mensagem digitada no diálogo de aceitar/recusar, por troca e ação ("<id>:s" aceite, "<id>:n" recusa)
  const [respMsg, setRespMsg] = useState<Record<string, string>>({});
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);

  const loadTrades = useCallback(async () => {
    if (!teamId) return;
    const trRes = await db
      .from("transactions")
      .select("id, status, proposed_by, accept_deadline, created_at, mensagem")
      .eq("type", "trade")
      .in("status", ["proposed", "accepted"])
      .order("created_at", { ascending: false });
    const trs = (trRes.data ?? []) as {
      id: string;
      status: string;
      proposed_by: string | null;
      accept_deadline: string | null;
      mensagem: string | null;
    }[];
    if (trs.length === 0) {
      setTrades([]);
      return;
    }
    const ids = trs.map((t) => t.id);
    const [itRes, apRes] = await Promise.all([
      db
        .from("transaction_items")
        .select("transaction_id, asset_type, player_id, pick_id, source_penalty_id, amount, from_team_id, to_team_id")
        .in("transaction_id", ids),
      db
        .from("transaction_approvals")
        .select("transaction_id, team_id, gm_id, accepted, mensagem")
        .in("transaction_id", ids),
    ]);
    const items = (itRes.data ?? []) as {
      transaction_id: string;
      asset_type: string;
      player_id: string | null;
      pick_id: string | null;
      source_penalty_id: string | null;
      amount: number | null;
      from_team_id: string | null;
      to_team_id: string | null;
    }[];
    const approvals = (apRes.data ?? []) as {
      transaction_id: string;
      team_id: string;
      gm_id: string | null;
      accepted: boolean | null;
      mensagem: string | null;
    }[];

    const teamIds = [
      ...new Set([
        ...(items.flatMap((i) => [i.from_team_id, i.to_team_id]).filter(Boolean) as string[]),
        ...approvals.map((a) => a.team_id),
      ]),
    ];
    const playerIds = [...new Set(items.map((i) => i.player_id).filter(Boolean) as string[])];
    const pickIds = [...new Set(items.map((i) => i.pick_id).filter(Boolean) as string[])];

    const penaltyIds = [...new Set(items.map((i) => i.source_penalty_id).filter(Boolean) as string[])];
    const contractMap = await fetchContractMap(playerIds).catch(() => new Map());
    // dispensas anexadas às propostas: multa que cada uma gera (calculada no banco)
    const dispRes = await callRpc("get_troca_dispensas", { _tx_ids: ids });
    const dispFine: Record<string, number> = {};
    for (const r of (dispRes.data ?? []) as { transaction_id: string; player_id: string; multa: number | string }[]) {
      dispFine[`${r.transaction_id}|${r.player_id}`] = Number(r.multa);
    }
    const [penRes, teamsRes, playersRes, picksRes] = await Promise.all([
      penaltyIds.length
        ? db.from("team_penalties").select("id, season:seasons(label)").in("id", penaltyIds)
        : { data: [] },
      teamIds.length ? db.from("teams").select("id, name").in("id", teamIds) : { data: [] },
      playerIds.length ? db.from("players").select("id, full_name").in("id", playerIds) : { data: [] },
      pickIds.length
        ? db
            .from("draft_picks")
            .select("id, round, season:seasons!draft_picks_draft_season_id_fkey(label), original_team:teams!draft_picks_original_team_id_fkey(name)")
            .in("id", pickIds)
        : { data: [] },
    ]);
    const penaltyYear = Object.fromEntries(
      ((penRes.data ?? []) as { id: string; season: { label: string } | null }[]).map((p) => [
        p.id,
        p.season?.label ?? null,
      ]),
    );
    const teamName = Object.fromEntries(
      ((teamsRes.data ?? []) as { id: string; name: string }[]).map((t) => [t.id, t.name]),
    );
    const playerName = Object.fromEntries(
      ((playersRes.data ?? []) as { id: string; full_name: string }[]).map((p) => [p.id, p.full_name]),
    );
    const pickLabel = Object.fromEntries(
      (
        (picksRes.data ?? []) as {
          id: string;
          round: number;
          season: { label: string } | null;
          original_team: { name: string } | null;
        }[]
      ).map((p) => [
        p.id,
        `Pick ${p.round}ª · ${p.season?.label ?? "—"} · de ${p.original_team?.name ?? "—"}`,
      ]),
    );

    const views: TradeView[] = trs.flatMap((t) => {
      const myItems = items.filter((i) => i.transaction_id === t.id);
      const myApprovals = approvals.filter((a) => a.transaction_id === t.id);
      // Só mostra trocas que envolvem o MEU time (admin vê tudo pelo RLS; aqui
      // é a tela do GM, então filtramos). A visão geral fica em /admin/mercado.
      const teamsEnvolvidos = new Set<string>([
        ...myApprovals.map((a) => a.team_id),
        ...(myItems.flatMap((i) => [i.from_team_id, i.to_team_id]).filter(Boolean) as string[]),
      ]);
      if (!teamsEnvolvidos.has(teamId)) return [];
      const mine = myApprovals.find((a) => a.team_id === teamId);
      return [{
        id: t.id,
        status: t.status,
        isProposer: !!gmId && t.proposed_by === gmId,
        myApproval: mine ? mine.accepted : null,
        awaiting: myApprovals
          .filter((a) => a.accepted !== true)
          .map((a) => teamName[a.team_id] ?? "—"),
        deadline: t.accept_deadline,
        proposerTeam: (() => {
          const pa = myApprovals.find((a) => a.gm_id && a.gm_id === t.proposed_by);
          return pa ? (teamName[pa.team_id] ?? null) : null;
        })(),
        mensagem: t.mensagem,
        respostas: myApprovals
          .filter((a) => a.mensagem)
          .map((a) => ({ team: teamName[a.team_id] ?? "—", accepted: a.accepted, mensagem: a.mensagem })),
        items: myItems.map((i) => ({
          label:
            i.asset_type === "release"
              ? `${i.player_id ? playerName[i.player_id] ?? "—" : "—"} · multa ${
                  (dispFine[`${t.id}|${i.player_id}`] ?? 0) > 0 ? fmtMoney(dispFine[`${t.id}|${i.player_id}`]) : "isenta"
                }`
              : i.asset_type === "player"
              ? i.player_id
                ? [playerName[i.player_id] ?? "—", fmtContract(contractMap.get(i.player_id))]
                    .filter(Boolean)
                    .join(" · ")
                : "—"
              : i.asset_type === "pick"
                ? i.pick_id
                  ? pickLabel[i.pick_id] ?? "Pick"
                  : "Pick"
                : `Multa ${i.source_penalty_id && penaltyYear[i.source_penalty_id] ? `${penaltyYear[i.source_penalty_id]} · ` : ""}${fmtMoney(i.amount ?? 0)}`,
          fromName: i.from_team_id ? teamName[i.from_team_id] ?? "—" : "—",
          toName: i.asset_type === "release" ? "dispensa (só se a troca for executada)" : i.to_team_id ? teamName[i.to_team_id] ?? "—" : "—",
        })),
      }];
    });
    setTrades(views);
  }, [teamId, gmId]);

  const load = useCallback(async () => {
    if (!teamId) return;
    setLoading(true);
    setLoadError(null);
    try {
      const cur = await fetchCurrentSeason();
      if (!cur) {
        setLoadError("Nenhuma temporada corrente configurada.");
        setLoading(false);
        return;
      }
      setSeason(cur);
      setMarketOpen(await fetchMarketOpen(cur.id));

      const reRes = await db
        .from("roster_entries")
        .select("id, player_id, position, status, ir_since_season, ir_since, ir_type, contrato_calouro, player:players(full_name)")
        .eq("team_id", teamId)
        .eq("season", cur.start_year)
        .in("status", ["active", "injured_reserve"]);
      if (reRes.error) throw new Error(reRes.error.message);
      const entries = (reRes.data ?? []) as {
        id: string;
        player_id: string;
        position: string | null;
        status: string;
        ir_since_season: number | null;
        ir_since: string | null;
        ir_type: string | null;
        contrato_calouro: boolean | null;
        player: { full_name: string } | null;
      }[];

      const activeEntries = entries.filter((e) => e.status === "active");
      const irEntries = entries.filter((e) => e.status === "injured_reserve");

      // contratos de todos (ativos e lesionados): a lista de lesionados também mostra quanto do salário conta no cap
      const allIds = entries.map((e) => e.id);
      let cy: { roster_entry_id: string; season_label: string; salary: number }[] = [];
      if (allIds.length > 0) {
        const cyRes = await db
          .from("roster_contract_years")
          .select("roster_entry_id, season_label, salary")
          .in("roster_entry_id", allIds);
        if (cyRes.error) throw new Error(cyRes.error.message);
        cy = (cyRes.data ?? []) as typeof cy;
      }

      setRoster(
        activeEntries
          .map((e) => {
            const years = cy
              .filter((c) => c.roster_entry_id === e.id)
              .map((c) => ({ season_label: c.season_label, salary: c.salary }));
            const currentSalary = years.find((y) => y.season_label === cur.label)?.salary ?? 0;
            const calouro = !!e.contrato_calouro;
            const prv = previaMulta(years, calouro);
            return {
              entryId: e.id,
              playerId: e.player_id,
              name: e.player?.full_name ?? "—",
              position: e.position,
              years,
              currentSalary,
              multaAnos: prv.anos,
              multaAnoUniforme: prv.anoUniforme,
              multaTotal: prv.total,
              calouro,
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name)),
      );

      setIrList(
        irEntries
          .map((e) => {
            const sal =
              cy.find((c) => c.roster_entry_id === e.id && c.season_label === cur.label)?.salary ?? 0;
            return {
              entryId: e.id,
              playerId: e.player_id,
              name: e.player?.full_name ?? "—",
              position: e.position,
              irSince: e.ir_since_season,
              irSinceAt: e.ir_since,
              irType: e.ir_type,
              capSalary: irCapSalary(sal, e.ir_type),
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name)),
      );

      const txRes = await db
        .from("transactions")
        .select("id, type, status, created_at, week_number")
        .order("created_at", { ascending: false })
        .limit(25);
      if (txRes.error) throw new Error(txRes.error.message);
      const txs = (txRes.data ?? []) as Omit<MyTx, "playerName">[];

      const txIds = txs.map((t) => t.id);
      let pItems: { transaction_id: string; player_id: string | null; asset_type: string }[] = [];
      if (txIds.length > 0) {
        const itRes = await db
          .from("transaction_items")
          .select("transaction_id, player_id, asset_type")
          .in("transaction_id", txIds)
          .eq("asset_type", "player");
        if (!itRes.error) pItems = (itRes.data ?? []) as typeof pItems;
      }
      const playerIds = [...new Set(pItems.map((i) => i.player_id).filter(Boolean) as string[])];
      let nameById: Record<string, string> = {};
      if (playerIds.length > 0) {
        const pRes = await db.from("players").select("id, full_name").in("id", playerIds);
        if (!pRes.error) {
          nameById = Object.fromEntries(
            (pRes.data as { id: string; full_name: string }[]).map((p) => [p.id, p.full_name]),
          );
        }
      }
      const firstPlayerOf = (txId: string) => {
        const it = pItems.find((i) => i.transaction_id === txId && i.player_id);
        return it?.player_id ? nameById[it.player_id] ?? null : null;
      };
      setMyTx(txs.map((t) => ({ ...t, playerName: firstPlayerOf(t.id) })));

      const pendRel = new Set<string>();
      const pendIr = new Set<string>();
      for (const t of txs) {
        if (t.status !== "proposed" && t.status !== "approved") continue;
        const it = pItems.find((i) => i.transaction_id === t.id && i.player_id);
        if (!it?.player_id) continue;
        if (t.type === "release") pendRel.add(it.player_id);
        if (t.type === "ir") pendIr.add(it.player_id);
      }
      setPendingReleaseIds(pendRel);
      setPendingIrIds(pendIr);

      await loadTrades();
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Erro ao carregar o mercado.");
    } finally {
      setLoading(false);
    }
  }, [teamId, loadTrades]);

  useEffect(() => {
    if (ready && teamId) void load();
  }, [ready, teamId, load]);

  async function confirmarDispensa() {
    if (!relTarget) return;
    setSubmitting(true);
    setResult(null);
    const { error } = await callRpc("propor_dispensa", { _player_id: relTarget.playerId });
    setSubmitting(false);
    setRelTarget(null);
    if (error) setResult({ ok: false, message: error.message });
    else {
      setResult({
        ok: true,
        message:
          marketOpen === true
            ? "Dispensa executada. O jogador saiu do elenco e a multa (se houver) já foi aplicada."
            : "Dispensa na fila: será executada na próxima consolidação.",
      });
      void load();
    }
  }

  async function pedirVoltaIr(playerId: string) {
    setSubmitting(true);
    setResult(null);
    const { data, error } = await callRpc("reativar_ir_gm", { _player_id: playerId });
    setSubmitting(false);
    if (error) setResult({ ok: false, message: error.message });
    else {
      setResult({ ok: true, message: typeof data === "string" ? data : "Jogador reativado." });
      void load();
    }
  }

  async function confirmarIr() {
    if (!irTarget || !irChoice || !linkNoticiaValido(irLink)) return;
    setSubmitting(true);
    setResult(null);
    const { error } = await callRpc("solicitar_ir", {
      _player_id: irTarget.playerId,
      _ir_type: irChoice,
      _link_noticia: irLink.trim(),
    });
    setSubmitting(false);
    setIrTarget(null);
    setIrChoice(null);
    setIrLink("");
    if (error) setResult({ ok: false, message: error.message });
    else {
      setResult({ ok: true, message: "Pedido enviado. Agora aguarda a aprovação do admin." });
      void load();
    }
  }

  async function aceitarTroca(txId: string, aceitar: boolean) {
    setBusyTrade(txId);
    setResult(null);
    const key = `${txId}:${aceitar ? "s" : "n"}`;
    const { data, error } = await callRpc("aceitar_troca", {
      _tx_id: txId,
      _aceitar: aceitar,
      _mensagem: (respMsg[key] ?? "").trim() || null,
    });
    setBusyTrade(null);
    if (error) setResult({ ok: false, message: error.message });
    else {
      setRespMsg((m) => {
        const next = { ...m };
        delete next[key];
        return next;
      });
      setResult({ ok: true, message: typeof data === "string" ? data : "Registrado." });
      void load();
    }
  }

  function toLocalInput(iso: string): string {
    const d = new Date(iso);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  async function salvarPrazo() {
    if (!prazoEdit) return;
    const novo = new Date(prazoEdit.value);
    if (Number.isNaN(novo.getTime())) {
      setResult({ ok: false, message: "Informe uma data e hora válidas." });
      return;
    }
    setBusyTrade(prazoEdit.id);
    setResult(null);
    const { data, error } = await callRpc("alterar_prazo_troca", {
      _tx_id: prazoEdit.id,
      _novo_prazo: novo.toISOString(),
    });
    setBusyTrade(null);
    if (error) setResult({ ok: false, message: error.message });
    else {
      setResult({ ok: true, message: typeof data === "string" ? data : "Prazo alterado." });
      setPrazoEdit(null);
      void load();
    }
  }

  async function cancelarTroca(txId: string) {
    setBusyTrade(txId);
    setResult(null);
    const { data, error } = await callRpc("cancelar_troca", { _tx_id: txId });
    setBusyTrade(null);
    if (error) setResult({ ok: false, message: error.message });
    else {
      setResult({ ok: true, message: typeof data === "string" ? data : "Troca cancelada." });
      void load();
    }
  }

  if (forbidden) {
    return (
      <Shell>
        <h1 className="font-display text-3xl">Sem permissão</h1>
        <p className="mt-2 text-sm text-muted-foreground">Esta área é restrita a GMs da liga.</p>
      </Shell>
    );
  }
  if (!ready) return null;

  if (!teamId) {
    return (
      <Shell>
        <h1 className="font-display text-3xl">Mercado</h1>
        <Alert className="mt-6">
          <AlertDescription>Sua conta não tem time associado.</AlertDescription>
        </Alert>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[0.25em] text-muted-foreground">
            Temporada {season?.label ?? ""}
          </p>
          <h1 className="mt-1 font-display text-3xl">Mercado</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Dispense, mande para lesionados ou proponha trocas. Toda movimentação passa pela aprovação do
            admin.
          </p>
        </div>
        <div className="flex gap-2">
          <Button asChild variant="outline">
            <Link to="/leilao">Leilão</Link>
          </Button>
          <Button asChild>
            <Link to="/trocar">Propor troca</Link>
          </Button>
        </div>
      </div>

      <div className="mt-6">
        <MarketStateBanner isOpen={marketOpen} />
      </div>

      {result && (
        <Alert variant={result.ok ? "default" : "destructive"} className="mt-6">
          <AlertTitle>{result.ok ? "Feito" : "Não foi possível"}</AlertTitle>
          <AlertDescription>{result.message}</AlertDescription>
        </Alert>
      )}

      {loadError && (
        <Alert variant="destructive" className="mt-6">
          <AlertDescription>{loadError}</AlertDescription>
        </Alert>
      )}

      {loading ? (
        <>
          <Skeleton className="mt-8 h-8 w-40" />
          <Skeleton className="mt-4 h-64 w-full" />
        </>
      ) : (
        <>
          {/* Trocas que me envolvem */}
          {trades.length > 0 && (
            <section className="mt-10">
              <h2 className="mb-4 font-display text-xl tracking-tight">Trocas</h2>
              <div className="space-y-3">
                {trades.map((t) => {
                  const awaitingMe = t.status === "proposed" && t.myApproval === null;
                  const canCancel =
                    t.isProposer && (t.status === "proposed" || t.status === "accepted");
                  return (
                    <div key={t.id} className="rounded-lg border border-border bg-card px-4 py-3">
                      <div className="mb-2 flex items-center gap-2">
                        <span
                          className={cn(
                            "text-[11px] font-semibold uppercase tracking-wide",
                            statusTone(t.status),
                          )}
                        >
                          {TX_STATUS_LABEL[t.status] ?? t.status}
                        </span>
                        {t.isProposer && (
                          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                            · você propôs
                          </span>
                        )}
                      </div>
                      <div className="space-y-2 text-sm">
                        {groupTradeByDirection(t.items).map((g, gi) => (
                          <div key={gi}>
                            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                              {g.from} envia para {g.to}
                            </div>
                            <ul className="mt-0.5 space-y-0.5 pl-3">
                              {g.labels.map((l, li) => (
                                <li key={li} className="font-medium">
                                  {l}
                                </li>
                              ))}
                            </ul>
                          </div>
                        ))}
                      </div>
                      <MensagensTroca
                        proposerTeam={t.proposerTeam}
                        mensagem={t.mensagem}
                        respostas={t.respostas}
                      />
                      {t.deadline && t.status === "proposed" && (
                        <p className="mt-2 text-xs text-muted-foreground">
                          Prazo de aceite:{" "}
                          <span
                            className={cn(
                              "font-medium",
                              new Date(t.deadline).getTime() < Date.now()
                                ? "text-red-600 dark:text-red-400"
                                : "text-foreground",
                            )}
                          >
                            {new Date(t.deadline).toLocaleString("pt-BR", {
                              timeZone: "America/Sao_Paulo",
                              day: "2-digit",
                              month: "2-digit",
                              hour: "2-digit",
                              minute: "2-digit",
                            })}
                          </span>
                          {new Date(t.deadline).getTime() < Date.now() && " (vencido)"}
                          {t.isProposer && prazoEdit?.id !== t.id && (
                            <button
                              type="button"
                              className="ml-2 underline underline-offset-2 hover:text-foreground"
                              onClick={() =>
                                setPrazoEdit({ id: t.id, value: toLocalInput(t.deadline as string) })
                              }
                            >
                              alterar prazo
                            </button>
                          )}
                        </p>
                      )}
                      {t.isProposer && t.status === "proposed" && prazoEdit?.id === t.id && (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <Input
                            type="datetime-local"
                            aria-label="Novo prazo de aceite"
                            value={prazoEdit.value}
                            onChange={(e) => setPrazoEdit({ id: t.id, value: e.target.value })}
                            className="h-8 w-56 text-sm"
                          />
                          <Button
                            size="sm"
                            onClick={() => void salvarPrazo()}
                            disabled={busyTrade === t.id}
                          >
                            {busyTrade === t.id ? "..." : "Salvar prazo"}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => setPrazoEdit(null)}
                            disabled={busyTrade === t.id}
                          >
                            Cancelar
                          </Button>
                        </div>
                      )}
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground">
                          {t.status === "accepted"
                            ? "Todos aceitaram — aguardando o admin."
                            : t.awaiting.length > 0
                              ? `Aguardando aceite: ${t.awaiting.join(", ")}`
                              : ""}
                        </span>
                        <div className="flex gap-2">
                          {awaitingMe && (
                            <>
                              <ConfirmButton
                                size="sm"
                                title="Aceitar esta troca?"
                                description={
                                  <>
                                    <p>Confira os itens da proposta antes de confirmar o aceite.</p>
                                    <MensagemTrocaBox
                                      id={`msg-aceite-${t.id}`}
                                      label="Mensagem (opcional)"
                                      placeholder="Ex.: fechado, valeu!"
                                      value={respMsg[`${t.id}:s`] ?? ""}
                                      onChange={(v) => setRespMsg((m) => ({ ...m, [`${t.id}:s`]: v }))}
                                    />
                                  </>
                                }
                                confirmLabel="Aceitar troca"
                                onConfirm={() => aceitarTroca(t.id, true)}
                                disabled={busyTrade === t.id}
                              >
                                {busyTrade === t.id ? "..." : "Aceitar"}
                              </ConfirmButton>
                              <ConfirmButton
                                size="sm"
                                variant="outline"
                                title="Recusar esta troca?"
                                description={
                                  <>
                                    <p>A proposta será recusada.</p>
                                    <MensagemTrocaBox
                                      id={`msg-recusa-${t.id}`}
                                      label="Mensagem (opcional)"
                                      placeholder="Ex.: não rola por esse valor, mas topo se..."
                                      value={respMsg[`${t.id}:n`] ?? ""}
                                      onChange={(v) => setRespMsg((m) => ({ ...m, [`${t.id}:n`]: v }))}
                                    />
                                  </>
                                }
                                confirmLabel="Recusar troca"
                                onConfirm={() => aceitarTroca(t.id, false)}
                                disabled={busyTrade === t.id}
                              >
                                Recusar
                              </ConfirmButton>
                            </>
                          )}
                          {awaitingMe && (
                            <Button size="sm" variant="outline" asChild>
                              <Link to="/trocar" search={{ contra: t.id }}>
                                Contra-proposta
                              </Link>
                            </Button>
                          )}
                          {canCancel && (
                            <ConfirmButton
                              size="sm"
                              variant="outline"
                              title="Cancelar esta proposta de troca?"
                              description={<p>A proposta deixa de valer para todos os times envolvidos.</p>}
                              confirmLabel="Cancelar proposta"
                              cancelLabel="Voltar"
                              onConfirm={() => cancelarTroca(t.id)}
                              disabled={busyTrade === t.id}
                            >
                              Cancelar
                            </ConfirmButton>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Meu elenco — dispensa / lesionados */}
          <section className="mt-10">
            <h2 className="mb-4 font-display text-xl tracking-tight">Meu elenco</h2>
            {roster.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhum jogador ativo no elenco.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-border bg-card">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border bg-muted/40 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      <th className="px-4 py-3 text-left">Jogador</th>
                      <th className="px-4 py-3 text-left">Pos</th>
                      <th className="px-3 py-3 text-right">Salário {season?.label}</th>
                      <th className="px-3 py-3 text-right">Multa/ano</th>
                      <th className="px-3 py-3 text-right">Anos</th>
                      <th className="px-4 py-3 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody>
                    {roster.map((p, i) => {
                      const pendRel = pendingReleaseIds.has(p.playerId);
                      const pendIr = pendingIrIds.has(p.playerId);
                      const pending = pendRel || pendIr;
                      return (
                        <tr
                          key={p.entryId}
                          className={cn(
                            "border-b border-border/60 last:border-0 hover:bg-muted/40",
                            i % 2 === 1 ? "bg-muted/10" : "",
                          )}
                        >
                          <td className="px-4 py-2.5 font-medium">
                            {p.name}
                            {p.calouro && (
                              <span
                                className="ml-2 text-[10px] font-semibold uppercase tracking-wide text-red-600 dark:text-red-400"
                                title="Contrato de calouro: os 2 últimos anos não geram multa"
                              >
                                calouro
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-muted-foreground">{p.position ?? "—"}</td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                            {p.currentSalary ? fmtMoney(p.currentSalary) : "—"}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums">
                            {p.multaAnos === 0 ? (
                              <span className="text-muted-foreground">sem multa</span>
                            ) : p.multaAnoUniforme != null ? (
                              <span className="text-amber-600 dark:text-amber-400">
                                {fmtMoney(p.multaAnoUniforme)}
                              </span>
                            ) : (
                              <span className="text-amber-600 dark:text-amber-400">varia</span>
                            )}
                            {p.multaAnos > 0 && (
                              <span className="block text-[10px] font-normal text-muted-foreground">
                                {previaMulta(p.years, p.calouro).porAno.map((y) => y.label).join(", ")}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                            {p.multaAnos > 0 ? p.multaAnos : "—"}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            {pending ? (
                              <span className="inline-flex items-center rounded bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-amber-600 dark:text-amber-400">
                                {pendRel ? "dispensa na fila" : "lesionado pendente"}
                              </span>
                            ) : (
                              <div className="flex justify-end gap-2">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setResult(null);
                                    setRelTarget(p);
                                  }}
                                >
                                  Dispensar
                                </Button>
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() => {
                                    setResult(null);
                                    setIrChoice(null);
                                    setIrTarget(p);
                                  }}
                                >
                                  Mandar para lesionados
                                </Button>
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-2 text-xs text-muted-foreground">
              A multa é estimada; o valor final é calculado na execução da dispensa (por ano restante
              do contrato). Com o mercado aberto a dispensa é imediata; fechado, vai para a fila da
              consolidação.
            </p>
          </section>

          {/* Lesionados */}
          <section className="mt-12">
            <h2 className="mb-2 font-display text-xl tracking-tight">Lesionados</h2>
            {irList.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhum jogador lesionado.</p>
            ) : (
              <>
                <div className="overflow-x-auto rounded-lg border border-border bg-card">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b border-border bg-muted/40 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                        <th className="px-4 py-3 text-left">Jogador</th>
                        <th className="px-4 py-3 text-left">Pos</th>
                        <th className="px-4 py-3 text-left">Tipo</th>
                        <th className="px-3 py-3 text-right">No cap {season?.label}</th>
                        <th className="px-4 py-3 text-left">Lesionado há</th>
                        <th className="px-4 py-3 text-right"></th>
                      </tr>
                    </thead>
                    <tbody>
                      {irList.map((p, i) => (
                        <tr
                          key={p.entryId}
                          className={cn(
                            "border-b border-border/60 last:border-0",
                            i % 2 === 1 ? "bg-muted/10" : "",
                          )}
                        >
                          <td className="px-4 py-2.5 font-medium">{p.name}</td>
                          <td className="px-4 py-2.5 text-muted-foreground">{p.position ?? "—"}</td>
                          <td className="px-4 py-2.5 text-muted-foreground">
                            {irTypeLabel(p.irType) ?? "—"}
                          </td>
                          <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">
                            {p.capSalary ? fmtMoney(p.capSalary) : "—"}
                          </td>
                          <td className="px-4 py-2.5 text-muted-foreground">
                            {p.irSinceAt
                              ? (() => {
                                  const dias = Math.max(
                                    0,
                                    Math.floor((Date.now() - new Date(p.irSinceAt).getTime()) / 86_400_000),
                                  );
                                  return dias === 1 ? "1 dia" : `${dias} dias`;
                                })()
                              : "—"}
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            {p.irType === "out_of_season" ? (
                              <span className="text-xs text-muted-foreground">só na próxima temporada</span>
                            ) : roster.length >= 15 ? (
                              <span className="text-xs text-amber-600 dark:text-amber-400">
                                sem vaga: dispense alguém antes
                              </span>
                            ) : (
                              <ConfirmButton
                                variant="outline"
                                size="sm"
                                disabled={submitting}
                                title={`Pedir a volta de ${p.name}?`}
                                description={<p>O pedido segue para aprovação do admin.</p>}
                                confirmLabel="Pedir volta"
                                onConfirm={() => pedirVoltaIr(p.playerId)}
                              >
                                Pedir volta
                              </ConfirmButton>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  Jogador lesionado não ocupa vaga. Lesão parcial: o salário continua contando no cap. Lesão
                  fora da temporada: conta só 20% do salário da temporada atual (mínimo de $50,000) e o retorno é só na
                  próxima temporada. Na lesão parcial, você pede a volta aqui: com vaga no elenco (menos de 15
                  ativos) o jogador volta na hora e já pode ser escalado; sem vaga, dispense alguém
                  antes.
                </p>
              </>
            )}
          </section>

          {/* Minhas movimentações */}
          <section className="mt-12">
            <h2 className="mb-4 font-display text-xl tracking-tight">Minhas movimentações</h2>
            {myTx.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nenhuma movimentação ainda.</p>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-border bg-card">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-border bg-muted/40 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                      <th className="px-4 py-3 text-left">Tipo</th>
                      <th className="px-4 py-3 text-left">Jogador</th>
                      <th className="px-4 py-3 text-left">Status</th>
                      <th className="px-4 py-3 text-right">Quando</th>
                    </tr>
                  </thead>
                  <tbody>
                    {myTx.map((t, i) => (
                      <tr
                        key={t.id}
                        className={cn(
                          "border-b border-border/60 last:border-0",
                          i % 2 === 1 ? "bg-muted/10" : "",
                        )}
                      >
                        <td className="px-4 py-2.5">{TX_TYPE_LABEL[t.type] ?? t.type}</td>
                        <td className="px-4 py-2.5 text-muted-foreground">{t.playerName ?? "—"}</td>
                        <td className={cn("px-4 py-2.5 font-medium", statusTone(t.status))}>
                          {TX_STATUS_LABEL[t.status] ?? t.status}
                        </td>
                        <td className="px-4 py-2.5 text-right text-muted-foreground tabular-nums">
                          {new Date(t.created_at).toLocaleDateString("pt-BR")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}

      {/* Confirmação de dispensa */}
      <AlertDialog open={!!relTarget} onOpenChange={(o) => !submitting && !o && setRelTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Dispensar {relTarget?.name}?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-3">
                <p>
                  {marketOpen === true
                    ? "O jogador sai do seu elenco agora e a multa abaixo (estimativa) é aplicada na hora."
                    : "O mercado está fechado: a dispensa entra na fila e é executada na consolidação. O jogador continua no elenco até lá. A multa nasce na execução (estimativa abaixo)."}
                </p>
                {relTarget && relTarget.multaTotal > 0 ? (
                  <div className="rounded-md border border-border bg-muted/30 p-3 text-sm">
                    <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      Multa estimada por ano
                    </div>
                    <ul className="space-y-0.5">
                      {previaMulta(relTarget.years, relTarget.calouro).porAno.map((y) => (
                        <li key={y.label} className="flex justify-between tabular-nums">
                          <span>{y.label}</span>
                          <span className="text-amber-600 dark:text-amber-400">
                            {fmtMoney(y.amount)}
                          </span>
                        </li>
                      ))}
                      <li className="mt-1 flex justify-between border-t border-border pt-1 font-semibold tabular-nums">
                        <span>Total</span>
                        <span>{fmtMoney(relTarget.multaTotal)}</span>
                      </li>
                    </ul>
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    Sem multa prevista ({relTarget?.calouro ? "contrato de calouro ou salário na faixa isenta" : "salário na faixa isenta"}).
                  </p>
                )}
                {relTarget?.calouro && (
                  <p className="text-sm text-red-600 dark:text-red-400">
                    Contrato de calouro: sem multa em {previaMulta(relTarget.years, true).isentos.join(" e ")}.
                  </p>
                )}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting}>Cancelar</AlertDialogCancel>
            <Button onClick={() => void confirmarDispensa()} disabled={submitting}>
              {submitting ? "Enviando..." : marketOpen === true ? "Dispensar agora" : "Colocar na fila"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Confirmação de lesionado */}
      <AlertDialog
        open={!!irTarget}
        onOpenChange={(o) => {
          if (!submitting && !o) {
            setIrTarget(null);
            setIrChoice(null);
            setIrLink("");
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Mandar {irTarget?.name} para lesionados?</AlertDialogTitle>
            <AlertDialogDescription>
              Escolha o tipo de lesão e cole o link da notícia que fala da lesão e do tempo que o
              jogador vai ficar fora. A proposta vai para a fila do admin, que confere o link para
              decidir se o pedido é válido.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2">
            {(["partial", "out_of_season"] as IrType[]).map((t) => (
              <label
                key={t}
                className={cn(
                  "flex cursor-pointer gap-3 rounded-md border p-3 text-sm transition-colors",
                  irChoice === t
                    ? "border-[color:var(--court)] bg-muted/40"
                    : "border-border hover:bg-muted/30",
                )}
              >
                <input
                  type="radio"
                  name="ir-type"
                  value={t}
                  checked={irChoice === t}
                  onChange={() => setIrChoice(t)}
                  className="mt-1"
                />
                <span>
                  <span className="block font-medium">{IR_TYPE_LABEL[t]}</span>
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {IR_TYPE_RULE[t]}
                  </span>
                </span>
              </label>
            ))}
          </div>
          <div className="space-y-1">
            <label htmlFor="ir-link" className="block text-sm font-medium">
              Link da notícia
            </label>
            <input
              id="ir-link"
              type="url"
              inputMode="url"
              value={irLink}
              onChange={(e) => setIrLink(e.target.value)}
              placeholder="https://…"
              disabled={submitting}
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
            />
            <p
              className={cn(
                "text-xs",
                irLink.trim() && !linkNoticiaValido(irLink)
                  ? "text-destructive"
                  : "text-muted-foreground",
              )}
            >
              {irLink.trim() && !linkNoticiaValido(irLink)
                ? "Cole o endereço completo, começando com http:// ou https://."
                : "Obrigatório. A notícia deve mostrar a lesão e o período fora."}
            </p>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={submitting}>Cancelar</AlertDialogCancel>
            <Button
              onClick={() => void confirmarIr()}
              disabled={submitting || !irChoice || !linkNoticiaValido(irLink)}
            >
              {submitting ? "Enviando..." : "Solicitar"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Shell>
  );
}
