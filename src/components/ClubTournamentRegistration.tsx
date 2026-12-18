import { useEffect, useState } from 'react';
import { supabase, type Tournament } from '../lib/supabase';
import { useI18n } from '../lib/i18nContext';
import { useAuth } from '../lib/authContext';
import { Trophy, CheckCircle } from 'lucide-react';

type TeamRow = {
  team_id: string;
  team_name: string;
  player_count: number;
  max_players: number;
  captain_name: string | null;
  spots_left: number;
};

type Props = {
  tournament: Tournament;
  playerPhone?: string;
  playerName?: string;
  onClose: () => void;
  embedded?: boolean;
};

function rpcErrorMessage(
  raw: string,
  t: ReturnType<typeof useI18n>['t'],
  teams: TeamRow[],
  chosenName: string,
): string {
  const ct = t.clubTournament;
  if (raw.includes('already_registered')) return ct.alreadyOnTeam;
  if (raw.includes('team_full')) {
    const other = teams.find((team) => team.team_name !== chosenName && team.spots_left > 0);
    if (other) {
      return ct.teamFullChooseOther
        .replace('{team}', chosenName)
        .replace('{other}', other.team_name);
    }
    return ct.bothTeamsFull;
  }
  if (raw.includes('registration_closed')) return ct.registrationClosed;
  if (raw.includes('need_account')) return ct.needAccount;
  if (raw.includes('not_authenticated')) return ct.needLogin;
  if (raw.includes('not_enrolled')) return ct.notEnrolled;
  if (raw.includes('team_not_found')) return ct.teamNotFound;
  return raw;
}

/** Escolha de equipa depois da inscrição pública normal do torneio. */
export default function ClubTournamentRegistration({
  tournament,
  playerPhone,
  playerName,
  onClose,
  embedded = false,
}: Props) {
  const { t } = useI18n();
  const { user } = useAuth();
  const ct = t.clubTournament;
  const [teams, setTeams] = useState<TeamRow[]>([]);
  const [loadingTeams, setLoadingTeams] = useState(true);
  const [selectedTeamId, setSelectedTeamId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [assignedTeam, setAssignedTeam] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [needsLogin, setNeedsLogin] = useState(!user);

  const loadTeams = async () => {
    setLoadingTeams(true);
    const { data, error: rpcErr } = await supabase.rpc('list_club_tournament_teams', {
      p_tournament_id: tournament.id,
    });
    if (rpcErr) {
      setError(rpcErr.message);
      setTeams([]);
    } else {
      setTeams((data || []) as TeamRow[]);
    }
    setLoadingTeams(false);
  };

  const loadAssignment = async () => {
    const { data: sessionData } = await supabase.auth.getSession();
    const uid = sessionData.session?.user?.id;
    if (!uid) {
      setNeedsLogin(true);
      return;
    }
    setNeedsLogin(false);
    const { data: account } = await supabase
      .from('player_accounts')
      .select('id, phone_number')
      .eq('user_id', uid)
      .maybeSingle();
    if (!account) return;

    const { data: tournamentTeams } = await supabase
      .from('club_league_teams')
      .select('id, name')
      .eq('tournament_id', tournament.id);
    const teamIds = (tournamentTeams || []).map((team) => team.id);
    if (teamIds.length === 0) return;

    const { data: rows } = await supabase
      .from('club_league_players')
      .select('team_id, player_account_id, phone_number')
      .in('team_id', teamIds);
    const mine = (rows || []).find((row) => {
      if (row.player_account_id && row.player_account_id === account.id) return true;
      return !!(account.phone_number && row.phone_number && row.phone_number === account.phone_number);
    });
    if (mine) {
      const teamName = (tournamentTeams || []).find((team) => team.id === mine.team_id)?.name;
      setAssignedTeam(teamName || '');
    }
  };

  useEffect(() => {
    void loadTeams();
    void loadAssignment();
  }, [tournament.id, user?.id]);

  const handleLogin = async () => {
    if (!playerPhone || !loginPassword) {
      setError(ct.enterPin);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const response = await fetch(
        `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/get-player-login-email`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
          },
          body: JSON.stringify({ phone_number: playerPhone }),
        },
      );
      const emailData = await response.json();
      if (!emailData?.success || !emailData?.email) {
        setError(ct.loginFailed);
        return;
      }
      const { error: signErr } = await supabase.auth.signInWithPassword({
        email: emailData.email,
        password: loginPassword,
      });
      if (signErr) {
        setError(ct.wrongPin);
        return;
      }
      setNeedsLogin(false);
      await loadAssignment();
    } catch {
      setError(ct.loginFailed);
    } finally {
      setBusy(false);
    }
  };

  const handleChoose = async () => {
    if (!selectedTeamId) {
      setError(ct.chooseTeam);
      return;
    }
    const chosen = teams.find((team) => team.team_id === selectedTeamId);
    if (chosen && chosen.spots_left <= 0) {
      setError(rpcErrorMessage('team_full', t, teams, chosen.team_name));
      return;
    }
    setBusy(true);
    setError('');
    const { error: rpcErr } = await supabase.rpc('register_club_tournament_player', {
      p_tournament_id: tournament.id,
      p_team_id: selectedTeamId,
    });
    setBusy(false);
    if (rpcErr) {
      await loadTeams();
      setError(rpcErrorMessage(rpcErr.message || '', t, teams, chosen?.team_name || ''));
      return;
    }
    setAssignedTeam(chosen?.team_name || '');
  };

  const body = (
    <div className={embedded ? 'space-y-4 text-left' : 'bg-white rounded-2xl shadow-lg p-5 sm:p-8 max-w-lg w-full space-y-5'}>
      {!embedded && (
        <div className="text-center space-y-2">
          <Trophy className="w-10 h-10 text-emerald-600 mx-auto" />
          <h1 className="text-2xl font-bold text-gray-900 leading-tight">{tournament.name}</h1>
        </div>
      )}

      <div className="text-center space-y-1">
        <div className="w-14 h-14 bg-green-100 rounded-full flex items-center justify-center mx-auto">
          <CheckCircle className="w-8 h-8 text-green-600" />
        </div>
        <h2 className="text-2xl font-bold text-gray-900">{ct.enrolledTitle}</h2>
        <p className="text-base text-gray-700 leading-relaxed">{ct.afterSignupChooseTeam}</p>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 text-base px-4 py-3 rounded-lg">
          {error}
        </div>
      )}

      {assignedTeam ? (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 text-center space-y-2">
          <p className="text-lg font-semibold text-emerald-900">
            {ct.successBody.replace('{team}', assignedTeam)}
          </p>
        </div>
      ) : needsLogin ? (
        <div className="space-y-3">
          <p className="text-base text-gray-700">{ct.loginToChooseTeam}</p>
          {playerName && <p className="text-base font-semibold text-gray-900">{playerName}</p>}
          <label className="block text-base font-medium text-gray-800">{ct.pinLabel}</label>
          <input
            type="password"
            value={loginPassword}
            onChange={(e) => setLoginPassword(e.target.value)}
            className="w-full px-4 py-3 border border-gray-300 rounded-lg text-lg"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleLogin()}
            className="w-full py-3.5 rounded-lg bg-emerald-600 text-white text-lg font-semibold disabled:opacity-50"
          >
            {ct.loginAndContinue}
          </button>
        </div>
      ) : loadingTeams ? (
        <p className="text-center text-gray-500 text-base">{ct.loading}</p>
      ) : teams.length === 0 ? (
        <p className="text-center text-gray-700 text-base leading-relaxed">{ct.noTeamsYet}</p>
      ) : (
        <div className="space-y-3">
          <p className="text-base font-semibold text-gray-900">{ct.chooseTeam}</p>
          {teams.map((team) => {
            const full = team.spots_left <= 0;
            const selected = selectedTeamId === team.team_id;
            return (
              <button
                key={team.team_id}
                type="button"
                onClick={() => {
                  if (full) {
                    setSelectedTeamId('');
                    setError(rpcErrorMessage('team_full', t, teams, team.team_name));
                    return;
                  }
                  setSelectedTeamId(team.team_id);
                  setError('');
                }}
                className={`w-full text-left border rounded-xl p-4 ${
                  selected ? 'border-emerald-600 bg-emerald-50' : 'border-gray-200 bg-white'
                } ${full ? 'opacity-60' : ''}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-lg font-semibold text-gray-900">{team.team_name}</p>
                    <p className="text-sm text-gray-600">
                      {ct.captain}: {team.captain_name || '—'}
                    </p>
                  </div>
                  <p className="text-base font-medium text-emerald-800 whitespace-nowrap">
                    {full ? ct.teamFullShort : `${team.spots_left} ${ct.spotsLeft}`}
                  </p>
                </div>
                <p className="text-sm text-gray-600 mt-1">
                  {team.player_count}/{team.max_players}
                </p>
              </button>
            );
          })}
          <button
            type="button"
            disabled={busy || !selectedTeamId}
            onClick={() => void handleChoose()}
            className="w-full py-3.5 rounded-lg bg-emerald-600 text-white text-lg font-semibold disabled:opacity-50"
          >
            {ct.confirmTeam}
          </button>
        </div>
      )}

      <button
        type="button"
        onClick={onClose}
        className="w-full py-3 rounded-lg border border-gray-300 text-gray-700 text-base font-medium"
      >
        {ct.close}
      </button>
    </div>
  );

  if (embedded) return body;

  return (
    <div className="min-h-screen bg-gray-50 flex items-start sm:items-center justify-center p-4">
      {body}
    </div>
  );
}
