import { useEffect, useState } from 'react';
import { supabase, type Tournament } from '../lib/supabase';
import { useI18n } from '../lib/i18nContext';
import { useAuth } from '../lib/authContext';
import { normalizePhone, phoneLookupCandidates, phonesEqual, normalizePhoneKey } from '../lib/phoneUtils';
import { Trophy, Users, LogIn, User } from 'lucide-react';

type TeamRow = {
  team_id: string;
  team_name: string;
  player_count: number;
  max_players: number;
  captain_name: string | null;
  spots_left: number;
};

type PlayerAccount = {
  id: string;
  name: string | null;
  email: string | null;
  phone_number: string | null;
  user_id: string | null;
  level: number | null;
};

type Props = {
  tournament: Tournament;
  onClose: () => void;
};

async function findPlayerAccountByPhone(phone: string) {
  const candidates = phoneLookupCandidates(phone);
  for (const candidate of candidates) {
    const { data } = await supabase
      .from('player_accounts')
      .select('*')
      .eq('phone_number', candidate)
      .maybeSingle();
    if (data) return data as PlayerAccount;
  }
  const key = candidates
    .map((c) => c.replace(/\D/g, ''))
    .sort((a, b) => b.length - a.length)[0];
  const last9 = key?.slice(-9);
  if (last9 && last9.length >= 9) {
    const { data: rows } = await supabase
      .from('player_accounts')
      .select('*')
      .ilike('phone_number', `%${last9}`)
      .limit(20);
    const national = normalizePhoneKey(phone);
    const matches = (rows || []).filter((r: PlayerAccount) =>
      phonesEqual(r.phone_number, phone) || normalizePhoneKey(r.phone_number) === national
    );
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) {
      const exact = matches.find((r) => candidates.includes(r.phone_number || '') || phonesEqual(r.phone_number, phone));
      return exact || matches[0];
    }
  }
  return null;
}

function rpcErrorMessage(raw: string, t: ReturnType<typeof useI18n>['t']): string {
  const ct = t.clubTournament;
  if (raw.includes('already_registered')) return ct.alreadyRegistered;
  if (raw.includes('team_full')) return ct.teamFull;
  if (raw.includes('registration_closed')) return ct.registrationClosed;
  if (raw.includes('need_account')) return ct.needAccount;
  if (raw.includes('not_authenticated')) return ct.needLogin;
  if (raw.includes('team_not_found')) return ct.teamNotFound;
  return raw;
}

export default function ClubTournamentRegistration({ tournament, onClose }: Props) {
  const { t } = useI18n();
  const { user } = useAuth();
  const ct = t.clubTournament;
  const [teams, setTeams] = useState<TeamRow[]>([]);
  const [loadingTeams, setLoadingTeams] = useState(true);
  const [step, setStep] = useState<'phone' | 'login' | 'choose' | 'done'>('phone');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [account, setAccount] = useState<PlayerAccount | null>(null);
  const [selectedTeamId, setSelectedTeamId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [registeredTeamName, setRegisteredTeamName] = useState('');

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

  useEffect(() => {
    void loadTeams();
  }, [tournament.id]);

  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('phone');
    if (fromUrl) setPhone(fromUrl);
  }, []);

  useEffect(() => {
    const loadLoggedIn = async () => {
      if (!user) return;
      const { data } = await supabase
        .from('player_accounts')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();
      if (data) {
        setAccount(data as PlayerAccount);
        setStep('choose');
      }
    };
    void loadLoggedIn();
  }, [user]);

  const handlePhone = async () => {
    setError('');
    const normalized = normalizePhone(phone);
    if (!normalized || normalized.replace(/\D/g, '').length < 8) {
      setError(ct.enterPhone);
      return;
    }
    setBusy(true);
    const found = await findPlayerAccountByPhone(normalized);
    setBusy(false);
    if (!found) {
      setError(ct.needAccount);
      return;
    }
    setAccount(found);
    setPhone(normalized);
    setStep('login');
  };

  const handleLogin = async () => {
    if (!account?.phone_number || !password) {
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
          body: JSON.stringify({ phone_number: account.phone_number }),
        }
      );
      const emailData = await response.json();
      if (!emailData?.success || !emailData?.email) {
        setError(ct.loginFailed);
        setBusy(false);
        return;
      }
      const { error: signErr } = await supabase.auth.signInWithPassword({
        email: emailData.email,
        password,
      });
      if (signErr) {
        setError(ct.wrongPin);
        setBusy(false);
        return;
      }
      setStep('choose');
    } catch {
      setError(ct.loginFailed);
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async () => {
    if (!selectedTeamId) {
      setError(ct.chooseTeam);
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
      setError(rpcErrorMessage(rpcErr.message || '', t));
      await loadTeams();
      return;
    }
    const team = teams.find((x) => x.team_id === selectedTeamId);
    setRegisteredTeamName(team?.team_name || '');
    setStep('done');
  };

  const maxPlayers = tournament.club_max_players_per_team || teams[0]?.max_players || 12;

  return (
    <div className="min-h-screen bg-gray-50 flex items-start sm:items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-lg p-5 sm:p-8 max-w-lg w-full space-y-5">
        <div className="text-center space-y-2">
          <Trophy className="w-10 h-10 text-emerald-600 mx-auto" />
          <h1 className="text-2xl font-bold text-gray-900 leading-tight">{tournament.name}</h1>
          <p className="text-base text-gray-700 leading-relaxed">{ct.intro}</p>
          <p className="text-sm text-gray-600">
            {ct.maxPerTeam.replace('{n}', String(maxPlayers))}
          </p>
        </div>

        {error && (
          <div className="bg-red-50 border border-red-200 text-red-700 text-base px-4 py-3 rounded-lg">
            {error}
          </div>
        )}

        {loadingTeams ? (
          <p className="text-center text-gray-500 text-base">{ct.loading}</p>
        ) : teams.length === 0 ? (
          <p className="text-center text-gray-700 text-base leading-relaxed">{ct.noTeamsYet}</p>
        ) : (
          <div className="space-y-2">
            {teams.map((team) => (
              <div key={team.team_id} className="border rounded-xl p-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-lg font-semibold text-gray-900">{team.team_name}</p>
                    <p className="text-sm text-gray-600">
                      {ct.captain}: {team.captain_name || '—'}
                    </p>
                  </div>
                  <p className="text-sm font-medium text-emerald-800 whitespace-nowrap">
                    {team.player_count}/{team.max_players}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}

        {step === 'phone' && teams.length > 0 && (
          <div className="space-y-3">
            <label className="block text-base font-medium text-gray-800">{ct.phoneLabel}</label>
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+3519..."
              className="w-full px-4 py-3 border border-gray-300 rounded-lg text-lg"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePhone()}
              className="w-full py-3.5 rounded-lg bg-emerald-600 text-white text-lg font-semibold disabled:opacity-50"
            >
              {ct.continue}
            </button>
            <a
              href={`https://padel1.app/register?returnTo=${encodeURIComponent(window.location.href)}`}
              className="block text-center text-base font-semibold underline"
              style={{ color: '#065f46' }}
            >
              {ct.createAccount}
            </a>
          </div>
        )}

        {step === 'login' && (
          <div className="space-y-3">
            <div className="flex items-center gap-3 bg-gray-50 rounded-lg p-3">
              <User className="w-6 h-6 text-blue-600" />
              <div>
                <p className="text-base font-semibold">{account?.name}</p>
                <p className="text-sm text-gray-500">{account?.phone_number}</p>
              </div>
            </div>
            <label className="block text-base font-medium text-gray-800">{ct.pinLabel}</label>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="w-full px-4 py-3 border border-gray-300 rounded-lg text-lg"
              autoFocus
            />
            <button
              type="button"
              disabled={busy || !password}
              onClick={() => void handleLogin()}
              className="w-full py-3.5 rounded-lg bg-emerald-600 text-white text-lg font-semibold disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              <LogIn className="w-5 h-5" />
              {ct.loginAndContinue}
            </button>
          </div>
        )}

        {step === 'choose' && teams.length > 0 && (
          <div className="space-y-3">
            <p className="text-base text-gray-800">
              {ct.hello.replace('{name}', account?.name || '')}
            </p>
            <p className="text-base font-medium text-gray-900">{ct.chooseTeam}</p>
            <div className="space-y-2">
              {teams.map((team) => {
                const full = team.spots_left <= 0;
                return (
                  <button
                    key={team.team_id}
                    type="button"
                    disabled={full}
                    onClick={() => setSelectedTeamId(team.team_id)}
                    className={`w-full text-left border-2 rounded-xl p-4 transition ${
                      selectedTeamId === team.team_id
                        ? 'border-emerald-600 bg-emerald-50'
                        : 'border-gray-200 hover:border-emerald-300'
                    } ${full ? 'opacity-50 cursor-not-allowed' : ''}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-lg font-semibold">{team.team_name}</span>
                      <span className="text-sm text-gray-600 inline-flex items-center gap-1">
                        <Users className="w-4 h-4" />
                        {full ? ct.teamFullShort : `${team.spots_left} ${ct.spotsLeft}`}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
            <button
              type="button"
              disabled={busy || !selectedTeamId}
              onClick={() => void handleRegister()}
              className="w-full py-3.5 rounded-lg bg-emerald-600 text-white text-lg font-semibold disabled:opacity-50"
            >
              {ct.confirmSignup}
            </button>
          </div>
        )}

        {step === 'done' && (
          <div className="text-center space-y-3">
            <p className="text-lg font-semibold text-emerald-800">{ct.successTitle}</p>
            <p className="text-base text-gray-700 leading-relaxed">
              {ct.successBody.replace('{team}', registeredTeamName)}
            </p>
          </div>
        )}

        <button
          type="button"
          onClick={onClose}
          className="w-full py-3 rounded-lg border text-base text-gray-700"
        >
          {ct.close}
        </button>
      </div>
    </div>
  );
}
