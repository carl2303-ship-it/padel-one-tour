import { useCallback, useEffect, useMemo, useState } from 'react';
import { Calendar, Loader2, Plus, Trash2, Users, Trophy, ListOrdered, Pencil } from 'lucide-react';
import { supabase } from '../lib/supabase';
import type {
  Tournament,
  TournamentCategory,
  ClubLeagueTeam,
  ClubLeagueMatchday,
  ClubLeagueConfrontation,
  ClubLeagueStanding,
  ClubLeaguePlayer,
} from '../lib/supabase';
import AddClubLeagueTeamModal from './AddClubLeagueTeamModal';
import EditClubLeagueTeamModal from './EditClubLeagueTeamModal';
import ClubLeagueLineupModal from './ClubLeagueLineupModal';
import ClubLeagueResultsModal from './ClubLeagueResultsModal';
import ClubLeagueScheduleModal from './ClubLeagueScheduleModal';
import ClubTournamentScheduleModal from './ClubTournamentScheduleModal';
import ClubTournamentLineupModal from './ClubTournamentLineupModal';
import ClubTournamentResultsModal from './ClubTournamentResultsModal';
import ClubTournamentRoster from './ClubTournamentRoster';
import ClubTournamentAddPlayerModal from './ClubTournamentAddPlayerModal';
import { parseRosterLock, rosterLockMessage, type ClubTournamentRosterLock } from '../lib/clubTournamentRoster';
import {
  formatEuDate,
  formatEuDateTime,
  homeWeekdayLabel,
  parseEuDate,
  parseEuTime,
  scheduledTimeForHomeGame,
  wallClockFromScheduled,
} from '../lib/clubLeagueScheduler';
import MiniMonthDatePicker from './MiniMonthDatePicker';
import { useAuth } from '../lib/authContext';
import { isClubTournamentFormat } from '../lib/clubFormats';
import { formatClubTournamentCountdown } from '../lib/clubTournamentRules';

type TeamWithPlayers = ClubLeagueTeam & { club_league_players: ClubLeaguePlayer[] };

type Props = {
  tournament: Tournament;
  categories: TournamentCategory[];
  isOrganizer?: boolean;
  embedded?: boolean;
};

type Tab = 'teams' | 'calendar' | 'standings';
type CalendarMode = 'matchdays' | 'teams';

type LineupStatusRow = {
  confrontation_id: string;
  team_id: string;
  submitted: boolean;
  submitted_at: string | null;
};

/** Lineups are public from T−30 (same rule for organizer and players). */
function isLineupRevealed(scheduledTime: string | null | undefined): boolean {
  if (!scheduledTime) return false;
  const t = new Date(scheduledTime).getTime();
  if (Number.isNaN(t)) return false;
  return Date.now() >= t - 30 * 60 * 1000;
}

function LineupTeamStatusPills({
  homeName,
  awayName,
  homeSubmitted,
  awaySubmitted,
}: {
  homeName: string;
  awayName: string;
  homeSubmitted: boolean;
  awaySubmitted: boolean;
}) {
  const pill = (name: string, ok: boolean) => (
    <span
      className={`inline-flex max-w-full items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full ${
        ok ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'
      }`}
      title={ok ? `${name}: lineup submetida` : `${name}: lineup por submeter`}
    >
      <span className="truncate">{name}</span>
      <span className="flex-shrink-0">{ok ? '· submetida' : '· a submeter'}</span>
    </span>
  );
  return (
    <div className="flex flex-wrap gap-1.5 mt-1.5">
      {pill(homeName, homeSubmitted)}
      {pill(awayName, awaySubmitted)}
    </div>
  );
}

/** Organizer editor: free date (mini calendar) + time + explicit save. */
function ConfrontationScheduleEditor({
  confrontationId,
  scheduledTime,
  fallbackDateIso,
  busy,
  onSave,
}: {
  confrontationId: string;
  scheduledTime: string | null | undefined;
  fallbackDateIso?: string | null;
  busy: boolean;
  onSave: (confrontationId: string, dateEu: string, timeHm: string) => Promise<void>;
}) {
  const wall = wallClockFromScheduled(scheduledTime);
  const initialDateIso = wall.dateIso || fallbackDateIso || '';
  const initialTime = wall.timeHm || '18:00';
  const [dateEu, setDateEu] = useState(formatEuDate(initialDateIso));
  const [timeHm, setTimeHm] = useState(initialTime);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const next = wallClockFromScheduled(scheduledTime);
    setDateEu(formatEuDate(next.dateIso || fallbackDateIso || ''));
    setTimeHm(next.timeHm || '18:00');
  }, [scheduledTime, fallbackDateIso, confrontationId]);

  const dirty =
    dateEu !== formatEuDate(initialDateIso) || timeHm !== initialTime;

  const save = async () => {
    setSaving(true);
    try {
      await onSave(confrontationId, dateEu, timeHm);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-wrap items-end gap-2 pt-1 border-t border-gray-50">
      <div className="min-w-[11rem] flex-1 sm:flex-none sm:w-56">
        <MiniMonthDatePicker
          label="Dia do jogo"
          value={dateEu}
          onChange={eu => setDateEu(eu)}
        />
      </div>
      <div>
        <label className="block text-[10px] text-gray-500 mb-0.5">Hora 24h</label>
        <input
          type="time"
          value={timeHm}
          disabled={busy || saving}
          onChange={e => setTimeHm(e.target.value.slice(0, 5))}
          className="border rounded-lg px-2 py-1.5 text-sm font-mono w-[7.5rem]"
        />
      </div>
      <button
        type="button"
        disabled={busy || saving || !dirty || !dateEu}
        onClick={() => void save()}
        className="text-xs px-3 py-1.5 bg-emerald-600 text-white rounded-lg disabled:opacity-40 inline-flex items-center gap-1"
      >
        {(busy || saving) && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
        Guardar
      </button>
    </div>
  );
}

export default function ClubLeagueView({
  tournament,
  categories,
  isOrganizer = true,
  embedded = false,
}: Props) {
  const { user } = useAuth();
  const isTournament = isClubTournamentFormat(tournament.format);
  const maxPerTeam = tournament.club_max_players_per_team || 12;
  const courtNames = Array.isArray((tournament as { court_names?: string[] | null }).court_names)
    ? ((tournament as { court_names?: string[] | null }).court_names || []).filter(Boolean)
    : [];
  const courtNamesLabel = courtNames.length > 0 ? ` (${courtNames.join(', ')})` : '';
  const [captainTeamIds, setCaptainTeamIds] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<Tab>('teams');
  const [calendarMode, setCalendarMode] = useState<CalendarMode>(
    isClubTournamentFormat(tournament.format) ? 'matchdays' : 'teams',
  );
  const [calendarTeamId, setCalendarTeamId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [teams, setTeams] = useState<TeamWithPlayers[]>([]);
  const [matchdays, setMatchdays] = useState<ClubLeagueMatchday[]>([]);
  const [confrontations, setConfrontations] = useState<ClubLeagueConfrontation[]>([]);
  const [standings, setStandings] = useState<ClubLeagueStanding[]>([]);
  /** Submitted lineup keys: `${confrontationId}:${teamId}` — metadata only, no players */
  const [lineupSubmitted, setLineupSubmitted] = useState<Set<string>>(new Set());
  const [closedMatchdays, setClosedMatchdays] = useState<Set<string>>(new Set());
  const [startedMatchdays, setStartedMatchdays] = useState<Set<string>>(new Set());
  const [derby, setDerby] = useState<{
    complete?: boolean;
    home_name?: string;
    away_name?: string;
    home_team_id?: string;
    away_team_id?: string;
    home_games?: number;
    away_games?: number;
    winner_team_id?: string | null;
    reason?: string | null;
  } | null>(null);
  const [nowTick, setNowTick] = useState(Date.now());
  const [actionBusy, setActionBusy] = useState(false);
  const [focusMatchdayId, setFocusMatchdayId] = useState<string | null>(null);
  const [showAdd, setShowAdd] = useState(false);
  const [editingTeam, setEditingTeam] = useState<TeamWithPlayers | null>(null);
  const canEditRoster = isTournament && isOrganizer;
  const [rosterLock, setRosterLock] = useState<ClubTournamentRosterLock>(null);
  const [rosterLevels, setRosterLevels] = useState<Record<string, number>>({});
  const [hasDrafts, setHasDrafts] = useState(false);
  const [addingToTeamId, setAddingToTeamId] = useState<string | null>(null);
  const [rosterNotice, setRosterNotice] = useState('');
  const [lineupCtx, setLineupCtx] = useState<{
    confrontation: ClubLeagueConfrontation;
    team: TeamWithPlayers;
  } | null>(null);
  const [resultsCtx, setResultsCtx] = useState<ClubLeagueConfrontation | null>(null);
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<string | null>(
    categories[0]?.id ?? null
  );

  useEffect(() => {
    if (!selectedCategory && categories[0]?.id) {
      setSelectedCategory(categories[0].id);
    }
  }, [categories, selectedCategory]);

  const teamById = useMemo(() => {
    const m = new Map<string, TeamWithPlayers>();
    teams.forEach(t => m.set(t.id, t));
    return m;
  }, [teams]);

  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    if (!silent) setError('');
    try {
      let teamsQ = supabase
        .from('club_league_teams')
        .select('*, club_league_players!club_league_players_team_id_fkey(*)')
        .eq('tournament_id', tournament.id)
        .order('registration_order');
      if (selectedCategory) teamsQ = teamsQ.eq('category_id', selectedCategory);

      let mdQ = supabase
        .from('club_league_matchdays')
        .select('*')
        .eq('tournament_id', tournament.id)
        .order('matchday_number');
      if (selectedCategory) mdQ = mdQ.eq('category_id', selectedCategory);

      let confQ = supabase
        .from('club_league_confrontations')
        .select('*')
        .eq('tournament_id', tournament.id)
        .order('scheduled_time', { ascending: true, nullsFirst: false });
      if (selectedCategory) confQ = confQ.eq('category_id', selectedCategory);

      let stQ = supabase
        .from('club_league_standings')
        .select('*')
        .eq('tournament_id', tournament.id)
        .order('position', { ascending: true, nullsFirst: false });
      if (selectedCategory) stQ = stQ.eq('category_id', selectedCategory);

      const [teamsRes, mdRes, confRes, stRes, statusRes] = await Promise.all([
        teamsQ,
        mdQ,
        confQ,
        stQ,
        supabase.rpc('get_club_league_lineup_status', { p_tournament_id: tournament.id }),
      ]);
      if (teamsRes.error) throw teamsRes.error;
      if (mdRes.error) throw mdRes.error;
      if (confRes.error) throw confRes.error;
      if (stRes.error) throw stRes.error;

      setTeams((teamsRes.data || []) as TeamWithPlayers[]);
      setMatchdays((mdRes.data || []) as ClubLeagueMatchday[]);
      setConfrontations((confRes.data || []) as ClubLeagueConfrontation[]);
      setStandings((stRes.data || []) as ClubLeagueStanding[]);

      const submitted = new Set<string>();
      const closed = new Set<string>();
      const started = new Set<string>();
      if (isTournament) {
        const [{ data: statusRows }, { data: derbyData }] = await Promise.all([
          supabase.rpc('club_tournament_lineup_status', { p_tournament_id: tournament.id }),
          supabase.rpc('club_tournament_derby_result', { p_tournament_id: tournament.id }),
        ]);
        const confByMatchday = new Map<string, string>();
        for (const conf of (confRes.data || []) as ClubLeagueConfrontation[]) {
          if (conf.matchday_id) confByMatchday.set(conf.matchday_id, conf.id);
        }
        const rows = Array.isArray(statusRows) ? statusRows : [];
        for (const row of rows as Array<{ matchday_id: string; team_id: string; locked: boolean; closed: boolean; started?: boolean }>) {
          const confId = confByMatchday.get(row.matchday_id);
          if (row.locked && confId) submitted.add(`${confId}:${row.team_id}`);
          if (row.closed) closed.add(row.matchday_id);
          if (row.started) started.add(row.matchday_id);
        }
        setDerby((derbyData || null) as typeof derby);

        if (isOrganizer) {
          setHasDrafts((rows as Array<{ has_draft?: boolean }>).some((row) => row.has_draft));
          const accountIds = [
            ...new Set(
              ((teamsRes.data || []) as TeamWithPlayers[]).flatMap((team) =>
                (team.club_league_players || [])
                  .map((p) => p.player_account_id)
                  .filter((id): id is string => !!id),
              ),
            ),
          ];
          const [lockRes, levelsRes] = await Promise.all([
            supabase.rpc('club_tournament_roster_lock', { p_tournament_id: tournament.id }),
            accountIds.length
              ? supabase.from('player_accounts').select('id, level').in('id', accountIds)
              : Promise.resolve({ data: [] as Array<{ id: string; level: number | null }> }),
          ]);
          if (!lockRes.error) setRosterLock(parseRosterLock(lockRes.data));
          const nextLevels: Record<string, number> = {};
          for (const row of levelsRes.data || []) {
            if (row.level != null) nextLevels[row.id] = Number(row.level);
          }
          setRosterLevels(nextLevels);
        }
      } else if (!statusRes.error && Array.isArray(statusRes.data)) {
        for (const row of statusRes.data as LineupStatusRow[]) {
          if (row.submitted) submitted.add(`${row.confrontation_id}:${row.team_id}`);
        }
      }
      setLineupSubmitted(submitted);
      setClosedMatchdays(closed);
      setStartedMatchdays(started);

      if (!isOrganizer && isTournament && user?.id) {
        const { data: account } = await supabase
          .from('player_accounts')
          .select('id, phone_number')
          .eq('user_id', user.id)
          .maybeSingle();
        const ids = new Set<string>();
        for (const team of (teamsRes.data || []) as TeamWithPlayers[]) {
          const roster = team.club_league_players || [];
          const mine = roster.find(
            (p) =>
              p.is_captain &&
              ((account?.id && p.player_account_id === account.id) ||
                (account?.phone_number &&
                  p.phone_number &&
                  p.phone_number.replace(/\D/g, '').slice(-9) ===
                    account.phone_number.replace(/\D/g, '').slice(-9)))
          );
          if (mine) ids.add(team.id);
        }
        setCaptainTeamIds(ids);
      } else {
        setCaptainTeamIds(new Set());
      }
    } catch (err: unknown) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: string }).message)
          : err instanceof Error
            ? err.message
            : 'Erro ao carregar liga';
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [tournament.id, selectedCategory, isOrganizer, isTournament, user?.id]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!isTournament) return;
    const poll = window.setInterval(() => {
      // Com o modal aberto, um reload troca `teams` e o formulário de resultados
      // (e o rascunho das duplas) não pode ser reiniciado a meio da escrita.
      if (resultsCtx || lineupCtx) return;
      void load(true);
    }, 8000);
    const clock = window.setInterval(() => setNowTick(Date.now()), 30000);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(clock);
    };
  }, [isTournament, load, resultsCtx, lineupCtx]);

  const rosterChanged = (message: string) => {
    setAddingToTeamId(null);
    setRosterNotice(message);
    void load(true);
  };
  const addingToTeam = addingToTeamId ? teamById.get(addingToTeamId) : undefined;

  const deleteTeam = async (teamId: string) => {
    if (!confirm('Apagar este clube e o respetivo plantel?')) return;
    setBusy(true);
    await supabase.from('club_league_standings').delete().eq('team_id', teamId);
    await supabase.from('club_league_teams').delete().eq('id', teamId);
    await load();
    setBusy(false);
  };

  const updateMatchdayDates = async (
    matchday: ClubLeagueMatchday,
    day1Eu: string,
    day2Eu: string
  ) => {
    const day1 = parseEuDate(day1Eu);
    if (!day1) {
      setError(`Data dia 1 inválida na jornada ${matchday.matchday_number} (dd/MM/aaaa)`);
      return;
    }
    let day2: string | null = null;
    if (day2Eu.trim()) {
      day2 = parseEuDate(day2Eu);
      if (!day2) {
        setError(`Data dia 2 inválida na jornada ${matchday.matchday_number} (dd/MM/aaaa)`);
        return;
      }
    }
    setBusy(true);
    setError('');
    try {
      const mdGames = confrontations.filter(c => c.matchday_id === matchday.id);
      const defaultTime =
        (tournament.daily_start_time || tournament.start_time || '18:00').slice(0, 5);
      const slots = mdGames.map(c => {
        const home = c.home_team_id ? teamById.get(c.home_team_id) : null;
        return {
          id: c.id,
          ...scheduledTimeForHomeGame({
            weekRefIso: day1,
            defaultTime,
            homeWeekday: home?.home_weekday,
            homeTime: home?.home_time,
          }),
        };
      });

      const gameDates = [...new Set(slots.map(s => s.dateIso))].sort();
      const matchdayDate = gameDates[0] || day1;
      const matchdayDate2 =
        gameDates.length > 1
          ? gameDates[gameDates.length - 1]
          : day2 && day2 !== matchdayDate
            ? day2
            : null;

      const { error: mdErr } = await supabase
        .from('club_league_matchdays')
        .update({
          matchday_date: matchdayDate,
          matchday_date_2:
            matchdayDate2 && matchdayDate2 !== matchdayDate ? matchdayDate2 : null,
        })
        .eq('id', matchday.id);
      if (mdErr) throw mdErr;

      for (const slot of slots) {
        const { error: confErr } = await supabase
          .from('club_league_confrontations')
          .update({ scheduled_time: slot.scheduledTime })
          .eq('id', slot.id);
        if (confErr) throw confErr;
      }

      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar jornada');
    } finally {
      setBusy(false);
    }
  };

  const updateConfrontationSchedule = async (
    confrontationId: string,
    dateEu: string,
    time: string
  ) => {
    const dateIso = parseEuDate(dateEu);
    if (!dateIso) {
      setError('Data do jogo inválida (usa dd/MM/aaaa).');
      return;
    }
    if (!parseEuTime(time)) {
      setError('Hora do jogo inválida (usa HH:mm em 24h, ex: 18:30).');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const hhmm = parseEuTime(time);
      const { error: confErr } = await supabase
        .from('club_league_confrontations')
        .update({ scheduled_time: `${dateIso}T${hhmm}:00` })
        .eq('id', confrontationId);
      if (confErr) throw confErr;
      await load();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar jogo');
    } finally {
      setBusy(false);
    }
  };

  const confrontationsByMatchday = useMemo(() => {
    const map = new Map<string, ClubLeagueConfrontation[]>();
    for (const c of confrontations) {
      const key = c.matchday_id || 'none';
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(c);
    }
    return map;
  }, [confrontations]);

  const matchdayById = useMemo(() => {
    const m = new Map<string, ClubLeagueMatchday>();
    matchdays.forEach(md => m.set(md.id, md));
    return m;
  }, [matchdays]);

  useEffect(() => {
    if (teams.length === 0) {
      setCalendarTeamId(null);
      return;
    }
    if (!calendarTeamId || !teams.some(t => t.id === calendarTeamId)) {
      setCalendarTeamId(teams[0].id);
    }
  }, [teams, calendarTeamId]);

  const teamCalendar = useMemo(() => {
    if (!calendarTeamId) return [];
    return confrontations
      .filter(c => c.home_team_id === calendarTeamId || c.away_team_id === calendarTeamId)
      .map(c => {
        const md = c.matchday_id ? matchdayById.get(c.matchday_id) : undefined;
        const isHome = c.home_team_id === calendarTeamId;
        const opponentId = isHome ? c.away_team_id : c.home_team_id;
        const sortTime = c.scheduled_time
          ? new Date(c.scheduled_time).getTime()
          : md?.matchday_date
            ? new Date(md.matchday_date + 'T12:00:00').getTime()
            : (md?.matchday_number || 0) * 1e12;
        return { c, md, isHome, opponentId, sortTime };
      })
      .sort((a, b) => {
        if (a.sortTime !== b.sortTime) return a.sortTime - b.sortTime;
        return (a.md?.matchday_number || 0) - (b.md?.matchday_number || 0);
      });
  }, [confrontations, calendarTeamId, matchdayById]);

  const forceCloseMatchday = async (matchdayId: string) => {
    if (actionBusy) return;
    setActionBusy(true);
    setError('');
    const { error: rpcError } = await supabase.rpc('force_close_club_tournament_matchday', {
      p_matchday_id: matchdayId,
    });
    setActionBusy(false);
    if (rpcError) {
      const msg = rpcError.message || '';
      setError(
        msg.includes('draft_missing')
          ? 'Falta um rascunho válido. Se um capitão não submeteu, tem de existir o último rascunho completo, sem jogador repetido e sem parceiro repetido.'
          : `${msg} Não foi possível forçar o fecho.`,
      );
      return;
    }
    await load(true);
  };

  const advanceMatchday = async (confrontation: ClubLeagueConfrontation) => {
    if (actionBusy) return;
    if (confrontation.status !== 'completed') {
      setError('Lança primeiro os resultados desta jornada. Depois avanças para a seguinte.');
      return;
    }
    const currentNumber = matchdays.find((md) => md.id === confrontation.matchday_id)?.matchday_number || 0;
    const next = [...matchdays]
      .filter((md) => md.matchday_number > currentNumber)
      .sort((a, b) => a.matchday_number - b.matchday_number)[0];
    if (!next) {
      setError('Esta já é a última jornada.');
      return;
    }
    setActionBusy(true);
    setFocusMatchdayId(next.id);
    setCalendarMode('matchdays');
    setTab('calendar');
    await load(true);
    setActionBusy(false);
    window.setTimeout(() => {
      document.getElementById(`club-tournament-matchday-${next.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  };

  const rankedStandings = useMemo(() => {
    return [...standings].sort((a, b) => {
      if ((a.position || 999) !== (b.position || 999)) {
        return (a.position || 999) - (b.position || 999);
      }
      return b.points - a.points;
    });
  }, [standings]);

  if (loading) {
    return (
      <div className={`flex justify-center py-16 ${embedded ? '' : 'bg-white rounded-xl'}`}>
        <Loader2 className="w-8 h-8 animate-spin text-gray-400" />
      </div>
    );
  }

  return (
    <div className={`space-y-4 ${isTournament ? 'overflow-x-hidden max-w-full' : ''}`}>
      {error && (
        <div className="bg-red-50 text-red-700 text-sm px-3 py-2 rounded-lg">{error}</div>
      )}

      {isTournament && (() => {
        const ordered = [...confrontations].sort((a, b) => {
          const an = matchdays.find((md) => md.id === a.matchday_id)?.matchday_number || 0;
          const bn = matchdays.find((md) => md.id === b.matchday_id)?.matchday_number || 0;
          return an - bn;
        });
        const current = ordered.find((item) => item.status !== 'completed') || ordered[ordered.length - 1] || null;
        const homeId = derby?.home_team_id || current?.home_team_id || teams[0]?.id;
        const awayId = derby?.away_team_id || current?.away_team_id || teams[1]?.id;
        const homeWins = confrontations.filter((item) => item.status === 'completed' && item.winner_team_id === homeId).length;
        const awayWins = confrontations.filter((item) => item.status === 'completed' && item.winner_team_id === awayId).length;
        const currentMd = current?.matchday_id ? matchdays.find((md) => md.id === current.matchday_id) : null;
        const homeName = (homeId && teamById.get(homeId)?.name) || derby?.home_name || 'Equipa A';
        const awayName = (awayId && teamById.get(awayId)?.name) || derby?.away_name || 'Equipa B';
        const winnerName = derby?.winner_team_id ? teamById.get(derby.winner_team_id)?.name : null;
        return (
          <div className="bg-white rounded-xl shadow-lg p-4 space-y-2">
            <div className="grid grid-cols-2 gap-3 text-center">
              <div className="min-w-0">
                <p className="text-sm text-gray-600 break-words">{homeName}</p>
                <p className="text-3xl font-semibold">{homeWins}</p>
              </div>
              <div className="min-w-0">
                <p className="text-sm text-gray-600 break-words">{awayName}</p>
                <p className="text-3xl font-semibold">{awayWins}</p>
              </div>
            </div>
            <p className="text-sm text-gray-700 text-center">Vitórias de jornada</p>
            <p className="text-base text-gray-800 text-center">
              Jogos ganhos: {derby?.home_games ?? 0}-{derby?.away_games ?? 0}
            </p>
            {current && (
              <p className="text-base text-gray-800 leading-relaxed break-words">
                {currentMd?.label || `Jornada ${currentMd?.matchday_number || ''}`}:{' '}
                {current.status === 'completed'
                  ? `${current.home_duos_won ?? 0}-${current.away_duos_won ?? 0}${current.winner_team_id ? '' : ' · empate, sem joker'}`
                  : closedMatchdays.has(current.matchday_id || '')
                    ? 'Duplas fechadas. Falta lançar o resultado.'
                    : 'Alinhamento ainda cego.'}{' '}
                {formatClubTournamentCountdown(current.scheduled_time, nowTick)}
              </p>
            )}
            {derby?.complete && (
              <p className="text-base font-medium text-gray-900 leading-relaxed">
                {winnerName
                  ? `Vencedor do dérbi: ${winnerName}.`
                  : 'O dérbi terminou empatado depois dos desempates.'}{' '}
                Jogos ganhos: {derby.home_games ?? 0}-{derby.away_games ?? 0}.
              </p>
            )}
          </div>
        );
      })()}

      {categories.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {categories.map(c => (
            <button
              key={c.id}
              type="button"
              onClick={() => setSelectedCategory(c.id)}
              className={`px-3 py-1.5 text-sm rounded-lg ${
                selectedCategory === c.id ? 'bg-emerald-600 text-white' : 'bg-white border'
              }`}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}

      <div className="bg-white rounded-xl shadow-lg p-3 flex flex-wrap gap-2 items-center">
        {(
          [
            ['teams', Users, isTournament ? 'Equipas' : 'Clubes'],
            ['calendar', Calendar, 'Calendário'],
            ['standings', ListOrdered, 'Classificação'],
          ] as const
        ).map(([id, Icon, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg ${
              tab === id ? 'bg-emerald-600 text-white' : 'hover:bg-gray-100'
            }`}
          >
            <Icon className="w-4 h-4" />
            {label}
          </button>
        ))}

        {isOrganizer && (
          <div className="ml-auto flex flex-wrap gap-2">
            {tab === 'teams' && (
              <button
                type="button"
                onClick={() => setShowAdd(true)}
                className="flex items-center gap-1 px-3 py-1.5 text-sm bg-emerald-600 text-white rounded-lg"
              >
                <Plus className="w-4 h-4" /> {isTournament ? 'Criar equipa' : 'Inscrever clube'}
              </button>
            )}
            <button
              type="button"
              disabled={busy || teams.length < 2}
              onClick={() => setShowScheduleModal(true)}
              className="flex items-center gap-1 px-3 py-1.5 text-sm border rounded-lg disabled:opacity-50"
            >
              <Calendar className="w-4 h-4" />
              {isTournament
                ? (confrontations.length > 0 ? 'Redefinir jornadas' : 'Definir jornadas')
                : (confrontations.length > 0 ? 'Redefinir calendário' : 'Definir datas e gerar')}
            </button>
          </div>
        )}
      </div>

      {tab === 'teams' && (
        <div className="bg-white rounded-xl shadow-lg p-4 space-y-3">
          <p className="text-sm text-gray-600">
            {isTournament
              ? isOrganizer
                ? `${teams.length} equipas · máximo ${maxPerTeam} jogadores por equipa · ${tournament.number_of_courts || 1} campo(s)${courtNamesLabel} · o capitão nomeia as duplas de cada jornada antes do início`
                : `${teams.length} equipas · máximo ${maxPerTeam} jogadores por equipa · o capitão nomeia as duplas de cada jornada antes do início`
              : `${teams.length} clubes · pode inscrever só o capitão e completar o plantel depois (lineup exige 6)`}
          </p>
          {canEditRoster && rosterLock && (
            <div role="status" className="bg-amber-50 border border-amber-200 text-amber-950 text-base leading-relaxed px-3 py-3 rounded-lg">
              {rosterLockMessage(rosterLock)}
            </div>
          )}
          {canEditRoster && rosterNotice && (
            <div role="status" className="bg-emerald-50 border border-emerald-200 text-emerald-900 text-base leading-relaxed px-3 py-2 rounded-lg">
              {rosterNotice}
            </div>
          )}
          {teams.length === 0 && (
            <p className="text-gray-500 text-sm">
              {isTournament
                ? 'Ainda sem equipas. Cria as equipas só com o nome. Os jogadores escolhem a equipa na inscrição ou adicionas tu os jogadores a cada equipa. Depois defines o capitão de cada uma.'
                : 'Ainda sem clubes. O organizador faz as inscrições.'}
            </p>
          )}
          {teams.map(team => {
            const roster = [...(team.club_league_players || [])].sort(
              (a, b) => a.player_order - b.player_order
            );
            return (
              <div key={team.id} className="border rounded-lg p-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-semibold">{team.name}</h3>
                    <p className={canEditRoster ? 'text-sm text-gray-600' : 'text-xs text-gray-500'}>
                      {isTournament
                        ? `${roster.length}/${maxPerTeam} jogadores`
                        : `${roster.length} jogadores`}{' '}
                      · Capitão:{' '}
                      {roster.find(p => p.is_captain)?.name || '—'}
                    </p>
                    {(!isTournament || (team.home_weekday != null && team.home_time)) && (
                    <p className="text-xs text-emerald-700 mt-0.5">
                      Casa:{' '}
                      {team.home_weekday != null && team.home_time
                        ? `${homeWeekdayLabel(team.home_weekday)} · ${String(team.home_time).slice(0, 5)}`
                        : 'dia/hora por definir'}
                    </p>
                    )}
                  </div>
                  {isOrganizer && (
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setEditingTeam(team)}
                        className="text-blue-600 p-1 hover:bg-blue-50 rounded"
                        title={isTournament ? 'Editar equipa e capitão' : 'Editar plantel'}
                      >
                        <Pencil className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => deleteTeam(team.id)}
                        className="text-red-500 p-1 hover:bg-red-50 rounded"
                        title="Apagar clube"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                </div>
                {canEditRoster ? (
                  <ClubTournamentRoster
                    team={team}
                    roster={roster}
                    levels={rosterLevels}
                    maxPlayers={maxPerTeam}
                    locked={!!rosterLock}
                    hasDrafts={hasDrafts}
                    onAdd={() => {
                      setRosterNotice('');
                      setAddingToTeamId(team.id);
                    }}
                    onChanged={rosterChanged}
                  />
                ) : (
                <div className="mt-2 flex flex-wrap gap-1">
                  {roster.map(p => (
                    <span
                      key={p.id}
                      className={`text-xs px-2 py-0.5 rounded-full ${
                        p.is_captain ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-700'
                      }`}
                    >
                      {p.name} · {Number(p.fpp_points)}
                    </span>
                  ))}
                </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {tab === 'calendar' && (
        <div className="space-y-4">
          {matchdays.length === 0 && (
            <div className="bg-white rounded-xl shadow-lg p-6 text-center text-gray-500 text-sm space-y-3">
              <p>
                {isTournament
                  ? 'Sem jornadas. Define quantas jornadas há e o dia e a hora de cada uma.'
                  : 'Sem jornadas. Define as datas/horas e gera o calendário casa/fora.'}
              </p>
              {isOrganizer && (
                <button
                  type="button"
                  disabled={teams.length < 2}
                  onClick={() => setShowScheduleModal(true)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-sm bg-emerald-600 text-white rounded-lg disabled:opacity-50"
                >
                  <Calendar className="w-4 h-4" />
                  {isTournament ? 'Definir jornadas' : 'Definir datas e gerar'}
                </button>
              )}
            </div>
          )}

          {matchdays.length > 0 && (
            <div className="bg-white rounded-xl shadow-lg p-3 space-y-3">
              <p className="text-base text-gray-700 leading-relaxed">
                {isTournament
                  ? 'Em cada jornada cada equipa põe várias duplas a jogar ao mesmo tempo. O número depende dos jogadores inscritos e dos campos. O capitão nomeia as duplas antes do início. Um jogador pode jogar várias jornadas, mas nunca duas vezes com o mesmo parceiro.'
                  : 'Só os capitães submetem e veem as suas equipas na Padel1 até 30 min antes do jogo. Até lá o organizador vê apenas se as equipas já foram submetidas (sem jogadores).'}
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setCalendarMode('teams')}
                  className={`px-3 py-1.5 text-sm rounded-lg ${
                    calendarMode === 'teams' ? 'bg-emerald-600 text-white' : 'border hover:bg-gray-50'
                  }`}
                >
                  Por equipa
                </button>
                <button
                  type="button"
                  onClick={() => setCalendarMode('matchdays')}
                  className={`px-3 py-1.5 text-sm rounded-lg ${
                    calendarMode === 'matchdays'
                      ? 'bg-emerald-600 text-white'
                      : 'border hover:bg-gray-50'
                  }`}
                >
                  Por jornadas
                </button>
              </div>

              {calendarMode === 'teams' && (
                <div className="flex flex-wrap gap-2">
                  {teams.map(t => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setCalendarTeamId(t.id)}
                      className={`px-3 py-1.5 text-xs sm:text-sm rounded-lg border ${
                        calendarTeamId === t.id
                          ? 'bg-emerald-50 border-emerald-500 text-emerald-800 font-medium'
                          : 'hover:bg-gray-50 text-gray-700'
                      }`}
                    >
                      {t.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {calendarMode === 'teams' && matchdays.length > 0 && (
            <div className="bg-white rounded-xl shadow-lg p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                <h3 className="font-semibold">
                  {calendarTeamId ? teamById.get(calendarTeamId)?.name : 'Equipa'}
                </h3>
                <p className="text-xs text-gray-500">
                  {teamCalendar.length} jogo{teamCalendar.length === 1 ? '' : 's'}
                  {isTournament ? '' : ' · casa/fora'}
                </p>
              </div>
              {teamCalendar.length === 0 ? (
                <p className="text-sm text-gray-500">Sem jogos para esta equipa.</p>
              ) : (
                <div className="space-y-2">
                  {teamCalendar.map(({ c, md, isHome, opponentId }) => {
                    const opponent = opponentId ? teamById.get(opponentId) : null;
                    const myTeam = calendarTeamId ? teamById.get(calendarTeamId) : null;
                    const homeTeam = c.home_team_id ? teamById.get(c.home_team_id) : null;
                    const awayTeam = c.away_team_id ? teamById.get(c.away_team_id) : null;
                    const homeSubmitted = c.home_team_id
                      ? lineupSubmitted.has(`${c.id}:${c.home_team_id}`)
                      : false;
                    const awaySubmitted = c.away_team_id
                      ? lineupSubmitted.has(`${c.id}:${c.away_team_id}`)
                      : false;
                    const revealed = isTournament
                      ? !!c.matchday_id && closedMatchdays.has(c.matchday_id)
                      : isLineupRevealed(c.scheduled_time);
                    return (
                      <div key={c.id} className="border rounded-lg p-3 flex flex-col gap-2">
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2 justify-between">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2 mb-1">
                              {!isTournament && (
                              <span
                                className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                                  isHome
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-sky-100 text-sky-800'
                                }`}
                              >
                                {isHome ? 'Casa' : 'Fora'}
                              </span>
                              )}
                              <span className="text-xs text-gray-500">
                                {md?.label ||
                                  (md ? `Jornada ${md.matchday_number}` : 'Jornada')}
                                {!isTournament && (md?.leg === 'away' ? ' · volta' : md ? ' · ida' : '')}
                              </span>
                            </div>
                            <div className="font-medium text-sm">
                              vs {opponent?.name || '?'}
                            </div>
                            <div className="text-xs text-gray-500">
                              {formatEuDateTime(c.scheduled_time) || 'Sem data/hora'}
                              {c.venue ? ` · ${c.venue}` : ''}
                              {c.status === 'completed'
                                ? ` · ${c.home_duos_won}-${c.away_duos_won}`
                                : ''}
                            </div>
                            <LineupTeamStatusPills
                              homeName={homeTeam?.name || 'Casa'}
                              awayName={awayTeam?.name || 'Fora'}
                              homeSubmitted={homeSubmitted}
                              awaySubmitted={awaySubmitted}
                            />
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {revealed && myTeam && (
                              <button
                                type="button"
                                onClick={() => setLineupCtx({ confrontation: c, team: myTeam })}
                                className="text-xs px-2 py-1 border rounded-lg"
                              >
                                Ver lineup
                              </button>
                            )}
                            {!isOrganizer &&
                              isTournament &&
                              myTeam &&
                              captainTeamIds.has(myTeam.id) && (
                              <button
                                type="button"
                                onClick={() => setLineupCtx({ confrontation: c, team: myTeam })}
                                className="text-sm px-3 py-1.5 bg-emerald-600 text-white rounded-lg"
                              >
                                {c.matchday_id && (startedMatchdays.has(c.matchday_id) || c.status === 'completed') ? 'Ver duplas' : 'Nomear ou alterar duplas'}
                              </button>
                            )}
                            {isOrganizer && isTournament && homeTeam && (
                              <button
                                type="button"
                                onClick={() => setLineupCtx({ confrontation: c, team: homeTeam })}
                                className="text-sm px-3 py-1.5 border rounded-lg"
                              >
                                Duplas {homeTeam.name}
                              </button>
                            )}
                            {isOrganizer && isTournament && awayTeam && (
                              <button
                                type="button"
                                onClick={() => setLineupCtx({ confrontation: c, team: awayTeam })}
                                className="text-sm px-3 py-1.5 border rounded-lg"
                              >
                                Duplas {awayTeam.name}
                              </button>
                            )}
                            {!isOrganizer &&
                              isTournament &&
                              c.status === 'completed' &&
                              c.winner_team_id &&
                              captainTeamIds.has(c.winner_team_id) && (
                              <button
                                type="button"
                                onClick={() => setResultsCtx(c)}
                                className="text-sm px-3 py-1.5 bg-emerald-600 text-white rounded-lg"
                              >
                                Escolher joker
                              </button>
                            )}
                            {isOrganizer && isTournament && c.matchday_id && !closedMatchdays.has(c.matchday_id) && (
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void forceCloseMatchday(c.matchday_id!)}
                                className="text-xs px-2 py-1 border rounded-lg disabled:opacity-50"
                              >
                                Forçar fecho
                              </button>
                            )}
                            {isOrganizer && (
                              <button
                                type="button"
                                disabled={isTournament && !!c.matchday_id && !closedMatchdays.has(c.matchday_id)}
                                onClick={() => setResultsCtx(c)}
                                className="text-xs px-2 py-1 bg-emerald-600 text-white rounded-lg disabled:opacity-50"
                              >
                                Resultado
                              </button>
                            )}
                            {isOrganizer && isTournament && c.status === 'completed' && (
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void advanceMatchday(c)}
                                className="text-xs px-2 py-1 border rounded-lg disabled:opacity-50"
                              >
                                Avançar jornada
                              </button>
                            )}
                          </div>
                        </div>
                        {isOrganizer && (
                          <ConfrontationScheduleEditor
                            confrontationId={c.id}
                            scheduledTime={c.scheduled_time}
                            fallbackDateIso={md?.matchday_date}
                            busy={busy}
                            onSave={updateConfrontationSchedule}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {calendarMode === 'matchdays' &&
            matchdays.map(md => {
            const list = [...(confrontationsByMatchday.get(md.id) || [])].sort((a, b) => {
              const ta = a.scheduled_time ? new Date(a.scheduled_time).getTime() : 0;
              const tb = b.scheduled_time ? new Date(b.scheduled_time).getTime() : 0;
              return ta - tb;
            });
            return (
              <div
                key={md.id}
                id={`club-tournament-matchday-${md.id}`}
                className={`bg-white rounded-xl shadow-lg p-4 ${focusMatchdayId === md.id ? 'ring-2 ring-emerald-500' : ''}`}
              >
                <div className="flex flex-col gap-3 mb-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <h3 className="font-semibold">
                      {md.label || `Jornada ${md.matchday_number}`}
                      <span className="ml-2 text-xs font-normal text-gray-500">
                        {isTournament ? '' : md.leg === 'away' ? 'volta' : 'ida'}
                      </span>
                    </h3>
                    {!isOrganizer && (
                      <span className="text-xs text-gray-500">
                        {formatEuDate(md.matchday_date)}
                        {md.matchday_date_2 ? ` – ${formatEuDate(md.matchday_date_2)}` : ''}
                      </span>
                    )}
                  </div>
                  {isOrganizer && !isTournament && (
                    <div className="flex flex-wrap items-end gap-2 text-sm">
                      <div className="min-w-[11rem] w-56">
                        <MiniMonthDatePicker
                          label="Dia 1 (referência jornada)"
                          value={formatEuDate(md.matchday_date)}
                          onChange={(eu) => {
                            if (eu && eu !== formatEuDate(md.matchday_date)) {
                              void updateMatchdayDates(md, eu, formatEuDate(md.matchday_date_2));
                            }
                          }}
                        />
                      </div>
                      <div className="min-w-[11rem] w-56">
                        <MiniMonthDatePicker
                          label="Dia 2"
                          optional
                          value={formatEuDate(md.matchday_date_2)}
                          onChange={(eu) => {
                            if (eu !== formatEuDate(md.matchday_date_2)) {
                              void updateMatchdayDates(
                                md,
                                formatEuDate(md.matchday_date) || eu,
                                eu
                              );
                            }
                          }}
                        />
                      </div>
                    </div>
                  )}
                </div>
                <div className="space-y-2">
                  {list.map(c => {
                    const home = c.home_team_id ? teamById.get(c.home_team_id) : null;
                    const away = c.away_team_id ? teamById.get(c.away_team_id) : null;
                    const homeSubmitted = c.home_team_id
                      ? lineupSubmitted.has(`${c.id}:${c.home_team_id}`)
                      : false;
                    const awaySubmitted = c.away_team_id
                      ? lineupSubmitted.has(`${c.id}:${c.away_team_id}`)
                      : false;
                    const revealed = isTournament
                      ? !!c.matchday_id && closedMatchdays.has(c.matchday_id)
                      : isLineupRevealed(c.scheduled_time);
                    return (
                      <div
                        key={c.id}
                        className="border rounded-lg p-3 flex flex-col gap-2"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-center gap-2 justify-between">
                          <div>
                            <div className="font-medium text-sm">
                              {home?.name || '?'} <span className="text-gray-400">vs</span>{' '}
                              {away?.name || '?'}
                            </div>
                            <div className="text-xs text-gray-500">
                              {formatEuDateTime(c.scheduled_time) || 'Sem data/hora'}
                              {c.venue ? ` · Casa: ${c.venue}` : ''}
                              {c.status === 'completed'
                                ? ` · ${c.home_duos_won}-${c.away_duos_won}`
                                : ''}
                            </div>
                            <LineupTeamStatusPills
                              homeName={home?.name || 'Casa'}
                              awayName={away?.name || 'Fora'}
                              homeSubmitted={homeSubmitted}
                              awaySubmitted={awaySubmitted}
                            />
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {revealed && home && (
                              <button
                                type="button"
                                onClick={() => setLineupCtx({ confrontation: c, team: home })}
                                className="text-xs px-2 py-1 border rounded-lg"
                              >
                                Ver lineup casa
                              </button>
                            )}
                            {revealed && away && (
                              <button
                                type="button"
                                onClick={() => setLineupCtx({ confrontation: c, team: away })}
                                className="text-xs px-2 py-1 border rounded-lg"
                              >
                                Ver lineup fora
                              </button>
                            )}
                            {!isOrganizer && isTournament && home && captainTeamIds.has(home.id) && (
                              <button
                                type="button"
                                onClick={() => setLineupCtx({ confrontation: c, team: home })}
                                className="text-sm px-3 py-1.5 bg-emerald-600 text-white rounded-lg"
                              >
                                {c.matchday_id && (startedMatchdays.has(c.matchday_id) || c.status === 'completed') ? 'Ver duplas' : 'Nomear ou alterar duplas'}
                              </button>
                            )}
                            {!isOrganizer && isTournament && away && captainTeamIds.has(away.id) && (
                              <button
                                type="button"
                                onClick={() => setLineupCtx({ confrontation: c, team: away })}
                                className="text-sm px-3 py-1.5 bg-emerald-600 text-white rounded-lg"
                              >
                                {c.matchday_id && (startedMatchdays.has(c.matchday_id) || c.status === 'completed') ? 'Ver duplas' : 'Nomear ou alterar duplas'}
                              </button>
                            )}
                            {isOrganizer && isTournament && home && (
                              <button
                                type="button"
                                onClick={() => setLineupCtx({ confrontation: c, team: home })}
                                className="text-sm px-3 py-1.5 border rounded-lg"
                              >
                                Duplas {home.name}
                              </button>
                            )}
                            {isOrganizer && isTournament && away && (
                              <button
                                type="button"
                                onClick={() => setLineupCtx({ confrontation: c, team: away })}
                                className="text-sm px-3 py-1.5 border rounded-lg"
                              >
                                Duplas {away.name}
                              </button>
                            )}
                            {!isOrganizer &&
                              isTournament &&
                              c.status === 'completed' &&
                              c.winner_team_id &&
                              captainTeamIds.has(c.winner_team_id) && (
                              <button
                                type="button"
                                onClick={() => setResultsCtx(c)}
                                className="text-sm px-3 py-1.5 bg-emerald-600 text-white rounded-lg"
                              >
                                Escolher joker
                              </button>
                            )}
                            {isOrganizer && isTournament && c.matchday_id && !closedMatchdays.has(c.matchday_id) && (
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void forceCloseMatchday(c.matchday_id!)}
                                className="text-xs px-2 py-1 border rounded-lg disabled:opacity-50"
                              >
                                Forçar fecho
                              </button>
                            )}
                            {isOrganizer && (
                              <button
                                type="button"
                                disabled={isTournament && !!c.matchday_id && !closedMatchdays.has(c.matchday_id)}
                                onClick={() => setResultsCtx(c)}
                                className="text-xs px-2 py-1 bg-emerald-600 text-white rounded-lg disabled:opacity-50"
                              >
                                Resultado
                              </button>
                            )}
                            {isOrganizer && isTournament && c.status === 'completed' && (
                              <button
                                type="button"
                                disabled={actionBusy}
                                onClick={() => void advanceMatchday(c)}
                                className="text-xs px-2 py-1 border rounded-lg disabled:opacity-50"
                              >
                                Avançar jornada
                              </button>
                            )}
                          </div>
                        </div>
                        {isOrganizer && (
                          <ConfrontationScheduleEditor
                            confrontationId={c.id}
                            scheduledTime={c.scheduled_time}
                            fallbackDateIso={md.matchday_date}
                            busy={busy}
                            onSave={updateConfrontationSchedule}
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {tab === 'standings' && (
        <div className="bg-white rounded-xl shadow-lg overflow-x-auto">
          <div className="p-4 border-b flex items-center gap-2">
            <Trophy className="w-5 h-5 text-amber-500" />
            <h3 className="font-semibold">Classificação</h3>
            <span className="text-xs text-gray-500">
              {isTournament
                ? 'Ganha a jornada quem vencer mais duplas. Vitória 3 pts · Empate 1 pt · Derrota 0 pts.'
                : 'Vitória 3 pts · Derrota 1 pt · Desempate: H2H → V → Diff sets → Sets ganhos'}
            </span>
          </div>
          <table className={`w-full text-sm ${isTournament ? 'table-fixed' : ''}`}>
            <thead className="bg-gray-50 text-left text-xs text-gray-500">
              <tr>
                <th className="px-3 py-2">#</th>
                <th className="px-3 py-2">{isTournament ? 'Equipa' : 'Clube'}</th>
                <th className="px-3 py-2 text-center">J</th>
                <th className="px-3 py-2 text-center">V</th>
                {isTournament && <th className="px-3 py-2 text-center">E</th>}
                <th className="px-3 py-2 text-center">D</th>
                <th className="px-3 py-2 text-center">Sets</th>
                <th className="px-3 py-2 text-center">Diff</th>
                <th className="px-3 py-2 text-center">Pts</th>
              </tr>
            </thead>
            <tbody>
              {rankedStandings.map(row => (
                <tr key={row.id} className="border-t">
                  <td className="px-3 py-2">{row.position ?? '—'}</td>
                  <td className="px-3 py-2 font-medium">
                    {teamById.get(row.team_id)?.name || '—'}
                  </td>
                  <td className="px-3 py-2 text-center">{row.played}</td>
                  <td className="px-3 py-2 text-center">{row.won}</td>
                  {isTournament && <td className="px-3 py-2 text-center">{row.drawn ?? 0}</td>}
                  <td className="px-3 py-2 text-center">{row.lost}</td>
                  <td className="px-3 py-2 text-center">
                    {row.sets_won}-{row.sets_lost}
                  </td>
                  <td className="px-3 py-2 text-center">{row.sets_diff}</td>
                  <td className="px-3 py-2 text-center font-semibold">{row.points}</td>
                </tr>
              ))}
              {rankedStandings.length === 0 && (
                <tr>
                  <td colSpan={isTournament ? 9 : 8} className="px-3 py-6 text-center text-gray-500">
                    Sem classificação ainda.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {showScheduleModal && (
        isTournament ? (
          <ClubTournamentScheduleModal
            tournament={tournament}
            teams={teams}
            categoryId={selectedCategory}
            existingMatchdays={matchdays}
            existingConfrontations={confrontations}
            onClose={() => setShowScheduleModal(false)}
            onSuccess={() => {
              setShowScheduleModal(false);
              setTab('calendar');
              load();
            }}
          />
        ) : (
          <ClubLeagueScheduleModal
            tournament={tournament}
            teams={teams}
            categoryId={selectedCategory}
            existingMatchdays={matchdays}
            existingConfrontations={confrontations}
            onClose={() => setShowScheduleModal(false)}
            onSuccess={() => {
              setShowScheduleModal(false);
              setTab('calendar');
              load();
            }}
          />
        )
      )}

      {showAdd && (
        <AddClubLeagueTeamModal
          tournamentId={tournament.id}
          categories={categories.map(c => ({ id: c.id, name: c.name }))}
          selectedCategory={selectedCategory}
          variant={isTournament ? 'tournament' : 'league'}
          maxPlayers={isTournament ? maxPerTeam : undefined}
          onClose={() => setShowAdd(false)}
          onSuccess={() => {
            setShowAdd(false);
            load();
          }}
        />
      )}

      {canEditRoster && addingToTeam && (
        <ClubTournamentAddPlayerModal
          tournamentId={tournament.id}
          team={addingToTeam}
          teams={teams}
          maxPlayers={maxPerTeam}
          hasDrafts={hasDrafts}
          onClose={() => {
            setAddingToTeamId(null);
            void load(true);
          }}
          onAdded={rosterChanged}
        />
      )}

      {editingTeam && (
        <EditClubLeagueTeamModal
          team={editingTeam}
          variant={isTournament ? 'tournament' : 'league'}
          maxPlayers={isTournament ? maxPerTeam : undefined}
          onClose={() => setEditingTeam(null)}
          onSuccess={() => {
            setEditingTeam(null);
            load();
          }}
        />
      )}

      {lineupCtx && (
        isTournament ? (
          <ClubTournamentLineupModal
            confrontation={lineupCtx.confrontation}
            team={lineupCtx.team}
            courts={tournament.number_of_courts || 1}
            teams={teams}
            matchdayLabel={
              matchdays.find((md) => md.id === lineupCtx.confrontation.matchday_id)?.label
              || `Jornada ${matchdays.find((md) => md.id === lineupCtx.confrontation.matchday_id)?.matchday_number || ''}`.trim()
            }
            matchdayCount={matchdays.length}
            isOrganizer={isOrganizer}
            onClose={() => setLineupCtx(null)}
            onSuccess={() => {
              setLineupCtx(null);
              load();
            }}
          />
        ) : (
          <ClubLeagueLineupModal
            confrontation={lineupCtx.confrontation}
            team={lineupCtx.team}
            isOrganizer={isOrganizer}
            onClose={() => setLineupCtx(null)}
            onSuccess={() => {
              setLineupCtx(null);
              load();
            }}
          />
        )
      )}

      {resultsCtx && (
        isTournament ? (
          <ClubTournamentResultsModal
            confrontation={resultsCtx}
            homeTeam={resultsCtx.home_team_id ? teamById.get(resultsCtx.home_team_id) : null}
            awayTeam={resultsCtx.away_team_id ? teamById.get(resultsCtx.away_team_id) : null}
            teams={teams}
            canSaveResults={isOrganizer}
            nextMatchdayId={
              matchdays.find((md) => md.matchday_number === ((matchdays.find((item) => item.id === resultsCtx.matchday_id)?.matchday_number || 0) + 1))?.id || null
            }
            canAssignJoker={
              isOrganizer ||
              (!!resultsCtx.winner_team_id && captainTeamIds.has(resultsCtx.winner_team_id))
            }
            onClose={() => setResultsCtx(null)}
            onSuccess={() => {
              setResultsCtx(null);
              load();
            }}
          />
        ) : (
          <ClubLeagueResultsModal
            confrontation={resultsCtx}
            homeTeam={resultsCtx.home_team_id ? teamById.get(resultsCtx.home_team_id) : null}
            awayTeam={resultsCtx.away_team_id ? teamById.get(resultsCtx.away_team_id) : null}
            onClose={() => setResultsCtx(null)}
            onSuccess={() => {
              setResultsCtx(null);
              load();
            }}
          />
        )
      )}
    </div>
  );
}
