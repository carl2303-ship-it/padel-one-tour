import { useState, useEffect } from 'react';
import { supabase, Tournament, TournamentCategory } from '../lib/supabase';
import { useI18n } from '../lib/i18nContext';
import { useAuth } from '../lib/authContext';
import { useCustomLogo } from '../lib/useCustomLogo';
import {
  normalizePhone,
  hasExplicitCountryCode,
  phoneLookupCandidates,
  phonesEqual,
  normalizePhoneKey,
} from '../lib/phoneUtils';
import { recalculateSeedsByLevel } from '../lib/levelSeeding';
import {
  categoryHasLevelRestrictions,
  getCategoryEligibilityError,
} from '../lib/categoryEligibility';
import {
  alreadyRegisteredTeamMessage,
  findTeamsUsingPhones,
} from '../lib/teamRegistrationGuards';
import { Trophy, Calendar, Users, MapPin, Clock, CheckCircle, CreditCard, User, LogIn, ArrowRight, Phone, ChevronDown } from 'lucide-react';
import { clubTournamentCapacity, isClubTournamentFormat } from '../lib/clubFormats';
import {
  playerLoginNeedsPin,
  signInPlayerWithPhonePin,
  type PlayerPinLoginError,
} from '../lib/playerPinLogin';

type ClubTournamentTeamRow = {
  team_id: string;
  team_name: string;
  player_count: number;
  max_players: number;
  captain_name: string | null;
  spots_left: number;
};

const sendWelcomeEmail = async (
  playerEmail: string,
  playerName: string,
  playerPhone: string,
  tournamentName: string,
  categoryName?: string
) => {
  try {
    const response = await fetch(
      `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/send-player-welcome-email`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
        },
        body: JSON.stringify({
          email: playerEmail,
          tournamentName,
          categoryName,
        }),
      }
    );

    if (!response.ok) {
      const error = await response.json();
      console.error('Failed to send welcome email:', error);
    } else {
      const result = await response.json();
    }
  } catch (error) {
    console.error('Error sending welcome email:', error);
  }
};

const notifyOrganizer = async (
  tournamentId: string,
  playerName: string,
  partnerName?: string,
  categoryName?: string,
  isTeam?: boolean
) => {
  try {
    await fetch(
      `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/notify-organizer-registration`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
        },
        body: JSON.stringify({
          tournamentId,
          playerName,
          partnerName,
          categoryName,
          isTeam: isTeam ?? false,
        }),
      }
    );
  } catch (error) {
    console.error('Error notifying organizer:', error);
  }
};

type RegistrationLandingProps = {
  tournament: Tournament;
  onClose: () => void;
};

type RegistrationStep = 'check_account' | 'login' | 'register' | 'no_account';

interface PlayerAccount {
  id?: string;
  phone_number: string;
  name: string;
  email: string | null;
  user_id: string | null;
  player_category: string | null;
  level: number | null;
  has_custom_password?: boolean | null;
}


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

  // Fallback: national digits (handles +34 vs +33 for same mobile body)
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
    const matches = (rows || []).filter((r: any) =>
      phonesEqual(r.phone_number, phone) || normalizePhoneKey(r.phone_number) === national
    );
    if (matches.length === 1) return matches[0] as PlayerAccount;
    if (matches.length > 1) {
      const exact = matches.find((r: any) => candidates.includes(r.phone_number) || phonesEqual(r.phone_number, phone));
      return (exact || matches[0]) as PlayerAccount;
    }
  }
  return null;
}

export default function RegistrationLanding({ tournament, onClose }: RegistrationLandingProps) {
  const { t } = useI18n();
  const { user } = useAuth();
  const { logoUrl } = useCustomLogo(tournament.user_id);
  const [step, setStep] = useState<RegistrationStep>('check_account');
  const [checkPhone, setCheckPhone] = useState('');
  const [existingAccount, setExistingAccount] = useState<PlayerAccount | null>(null);
  const [loginPassword, setLoginPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [loginLoading, setLoginLoading] = useState(false);
  const [loggedInPlayer, setLoggedInPlayer] = useState<PlayerAccount | null>(null);

  const [formData, setFormData] = useState({
    teamName: '',
    player1Name: '',
    player1Email: '',
    player1Phone: '',
    player1WantsDinner: false,
    player2Name: '',
    player2Email: '',
    player2Phone: '',
    player2WantsDinner: false,
    categoryId: '',
  });
  const [loading, setLoading] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState('');
  const [registeredTeamsCount, setRegisteredTeamsCount] = useState(0);
  const [categories, setCategories] = useState<TournamentCategory[]>([]);
  const [categoryTeams, setCategoryTeams] = useState<any[]>([]);
  const [categoryPlayersCount, setCategoryPlayersCount] = useState(0);
  const [clubTeams, setClubTeams] = useState<ClubTournamentTeamRow[]>([]);
  const [selectedClubTeamId, setSelectedClubTeamId] = useState('');
  const [assignedClubTeamName, setAssignedClubTeamName] = useState('');
  const [alreadyEnrolledClub, setAlreadyEnrolledClub] = useState(false);
  const [newAccountCredentials, setNewAccountCredentials] = useState<{name: string, phone: string, password: string}[]>([]);
  const [pendingSignOut, setPendingSignOut] = useState(false);
  const [partnerLookupLoading, setPartnerLookupLoading] = useState(false);
  const [partnerFound, setPartnerFound] = useState(false);
  const [showRegisteredList, setShowRegisteredList] = useState(false);
  const [allRegistered, setAllRegistered] = useState<any[]>([]);
  const [payAtClubSelected, setPayAtClubSelected] = useState(false);
  const [playerIsMember, setPlayerIsMember] = useState<boolean | null>(null);
  const [player2IsMember, setPlayer2IsMember] = useState<boolean | null>(null);
  const [clubPaymentMethod, setClubPaymentMethod] = useState<string | null>(null);

  const checkPlayerLevel = (
    account: PlayerAccount | null,
    category: typeof categories[0] | undefined,
    fallbackName = 'Jogador',
  ): string | null => {
    return getCategoryEligibilityError(category, account, fallbackName);
  };

  const isIndividualFormat = () => {
    const fmt = tournament.format;
    if (['individual_groups_knockout', 'mixed_american'].includes(fmt)) {
      return true;
    }
    if (fmt === 'round_robin' && tournament.round_robin_type === 'individual') {
      return true;
    }
    if (isClubTournamentFormat(fmt)) {
      return true;
    }
    return false;
  };

  useEffect(() => {
    fetchTeamsCount();
    fetchCategories();
    checkLoggedInPlayer();
    fetchClubPaymentMethod();
    void loadClubTournamentTeams();
  }, [tournament.id]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('enrolled') === '1') {
      fetchAllRegistered();
      setShowRegisteredList(true);
    }

    const phoneParam = params.get('phone');
    if (phoneParam && step === 'check_account') {
      const normalized = normalizePhone(decodeURIComponent(phoneParam));
      setCheckPhone(normalized);
      (async () => {
        const { data: account } = await supabase
          .from('player_accounts')
          .select('*')
          .eq('phone_number', normalized)
          .maybeSingle();

        if (account) {
          setExistingAccount(account);
          setFormData(prev => ({
            ...prev,
            player1Name: account.name || '',
            player1Email: account.email || '',
            player1Phone: normalized,
          }));
          setLoggedInPlayer(account);
          checkMembership(normalized);
          setStep('register');
          void resumeClubTournamentSignup(normalized, account.id);
        } else {
          setStep('no_account');
        }
      })();
    }

    if (params.get('payment') === 'success' && isClubTournamentFormat(tournament.format)) {
      let tries = 0;
      const poll = async () => {
        tries += 1;
        const phone = params.get('phone');
        const teamFromUrl = params.get('team');
        if (teamFromUrl) setSelectedClubTeamId(teamFromUrl);
        await resumeClubTournamentSignup(phone, null, teamFromUrl);
        if (tries < 8) window.setTimeout(() => { void poll(); }, 1500);
      };
      void poll();
    }
  }, [tournament.id]);

  useEffect(() => {
    if (formData.categoryId && categories.length > 0) {
      fetchCategoryTeams(formData.categoryId);
    } else {
      setCategoryTeams([]);
      setCategoryPlayersCount(0);
    }
  }, [formData.categoryId, categories]);

  /** Uma só categoria: pré-seleccionar para não gravar inscrições sem category_id por engano. */
  useEffect(() => {
    if (categories.length === 1 && !formData.categoryId) {
      setFormData((prev) => ({ ...prev, categoryId: categories[0].id }));
    }
  }, [categories, formData.categoryId]);

  const clubTeamFullMessage = (teams: ClubTournamentTeamRow[], chosenName: string) => {
    const other = teams.find((team) => team.team_name !== chosenName && team.spots_left > 0);
    if (other) {
      return t.clubTournament.teamFullChooseOther
        .replace('{team}', chosenName)
        .replace('{other}', other.team_name);
    }
    return t.clubTournament.bothTeamsFull;
  };

  const loadClubTournamentTeams = async () => {
    if (!isClubTournamentFormat(tournament.format)) return [] as ClubTournamentTeamRow[];
    const { data } = await supabase.rpc('list_club_tournament_teams', {
      p_tournament_id: tournament.id,
    });
    const rows = (data || []) as ClubTournamentTeamRow[];
    setClubTeams(rows);
    return rows;
  };

  const findClubTeamAssignment = async (phone?: string | null, accountId?: string | null) => {
    const { data: tournamentTeams } = await supabase
      .from('club_league_teams')
      .select('id, name')
      .eq('tournament_id', tournament.id);
    const teamIds = (tournamentTeams || []).map((team) => team.id);
    if (teamIds.length === 0) return '';
    const { data: rows } = await supabase
      .from('club_league_players')
      .select('team_id, player_account_id, phone_number')
      .in('team_id', teamIds);
    const mine = (rows || []).find((row) => {
      if (accountId && row.player_account_id === accountId) return true;
      return !!(phone && row.phone_number && (phonesEqual(row.phone_number, phone) || normalizePhoneKey(row.phone_number) === normalizePhoneKey(phone)));
    });
    if (!mine) return '';
    return (tournamentTeams || []).find((team) => team.id === mine.team_id)?.name || '';
  };

  const resumeClubTournamentSignup = async (
    phone?: string | null,
    accountId?: string | null,
    teamId?: string | null,
  ) => {
    if (!isClubTournamentFormat(tournament.format)) return;
    if (!phone && !accountId && !user?.id) return;

    const assigned = await findClubTeamAssignment(phone, accountId);
    if (assigned) {
      setAssignedClubTeamName(assigned);
      setSuccess(true);
      return;
    }

    const session = (await supabase.auth.getSession()).data.session;
    const chosenTeam = teamId || selectedClubTeamId;
    if (session && chosenTeam) {
      const { error: joinError } = await supabase.rpc('register_club_tournament_player', {
        p_tournament_id: tournament.id,
        p_team_id: chosenTeam,
      });
      if (!joinError) {
        const teams = await loadClubTournamentTeams();
        const name = teams.find((team) => team.team_id === chosenTeam)?.team_name || '';
        setAssignedClubTeamName(name);
        setSuccess(true);
        return;
      }
    }

    let enrolled = false;
    if (accountId) {
      const { data } = await supabase
        .from('players')
        .select('id')
        .eq('tournament_id', tournament.id)
        .eq('player_account_id', accountId)
        .limit(1);
      enrolled = !!(data && data.length > 0);
    }
    if (!enrolled && user?.id) {
      const { data } = await supabase
        .from('players')
        .select('id')
        .eq('tournament_id', tournament.id)
        .eq('user_id', user.id)
        .limit(1);
      enrolled = !!(data && data.length > 0);
    }
    if (!enrolled && phone) {
      const { data } = await supabase
        .from('players')
        .select('id, phone_number')
        .eq('tournament_id', tournament.id);
      enrolled = (data || []).some((row: { phone_number?: string | null }) =>
        row.phone_number && (phonesEqual(row.phone_number, phone) || normalizePhoneKey(row.phone_number) === normalizePhoneKey(phone))
      );
    }
    if (enrolled) setAlreadyEnrolledClub(true);
  };

  const checkLoggedInPlayer = async () => {
    if (!user) return;

    if (user.id === tournament.user_id) return;

    const { data: playerAccount } = await supabase
      .from('player_accounts')
      .select('*')
      .eq('user_id', user.id)
      .maybeSingle();

    if (playerAccount) {
      setLoggedInPlayer(playerAccount);
      setFormData(prev => ({
        ...prev,
        player1Name: playerAccount.name || '',
        player1Email: playerAccount.email || '',
        player1Phone: playerAccount.phone_number || '',
      }));
      checkMembership(playerAccount.phone_number);
      setStep('register');
      await resumeClubTournamentSignup(playerAccount.phone_number, playerAccount.id);
    }
  };

  const fetchCategoryTeams = async (categoryId: string) => {
    const category = categories.find(c => c.id === categoryId);
    const isCategoryIndividual = isClubTournamentFormat(tournament.format)
      ? true
      : category?.format === 'crossed_playoffs_teams'
      ? false // Formato de equipas
      : (category?.format === 'individual_groups_knockout' ||
      category?.format === 'mixed_american' ||
      category?.format === 'club_tournament' ||
      (category?.format === 'round_robin' && tournament.round_robin_type === 'individual'));

    if (isCategoryIndividual) {
      const { data: players, count } = await supabase
        .from('players')
        .select('id, name', { count: 'exact' })
        .eq('tournament_id', tournament.id)
        .eq('category_id', categoryId)
        .order('name');

      if (players) {
        setCategoryTeams(players.map(p => ({ id: p.id, name: p.name, isPlayer: true })));
        setCategoryPlayersCount(count || 0);
      }
    } else {
      const { data, count } = await supabase
        .from('teams')
        .select(`
          id,
          name,
          player1:players!teams_player1_id_fkey(name),
          player2:players!teams_player2_id_fkey(name)
        `, { count: 'exact' })
        .eq('tournament_id', tournament.id)
        .eq('category_id', categoryId)
        .order('name');

      if (data) {
        setCategoryTeams(data);
        setCategoryPlayersCount(count || 0);
      }
    }
  };

  const fetchTeamsCount = async () => {
    const isIndividual = (tournament.format === 'round_robin' && tournament.round_robin_type === 'individual') ||
                         tournament.format === 'individual_groups_knockout' ||
                         tournament.format === 'mixed_american' ||
                         isClubTournamentFormat(tournament.format);

    if (isIndividual) {
      const { count } = await supabase
        .from('players')
        .select('*', { count: 'exact', head: true })
        .eq('tournament_id', tournament.id);
      setRegisteredTeamsCount(count || 0);
    } else {
      const { count } = await supabase
        .from('teams')
        .select('*', { count: 'exact', head: true })
        .eq('tournament_id', tournament.id);
      setRegisteredTeamsCount(count || 0);
    }
  };

  const fetchAllRegistered = async () => {
    const isIndividual = (tournament.format === 'round_robin' && tournament.round_robin_type === 'individual') ||
                         tournament.format === 'individual_groups_knockout' ||
                         tournament.format === 'mixed_american' ||
                         isClubTournamentFormat(tournament.format);

    if (isIndividual) {
      const { data } = await supabase
        .from('players')
        .select('id, name, category_id')
        .eq('tournament_id', tournament.id)
        .order('created_at', { ascending: true });
      setAllRegistered(data || []);
    } else {
      const { data } = await supabase
        .from('teams')
        .select(`
          id,
          name,
          category_id,
          player1:players!teams_player1_id_fkey(name),
          player2:players!teams_player2_id_fkey(name)
        `)
        .eq('tournament_id', tournament.id)
        .order('created_at', { ascending: true });

      const formatted = (data || []).map(team => ({
        id: team.id,
        name: team.name,
        category_id: team.category_id,
        player1_name: team.player1?.name,
        player2_name: team.player2?.name,
      }));
      setAllRegistered(formatted);
    }
  };

  const fetchCategories = async () => {
    const { data } = await supabase
      .from('tournament_categories')
      .select('*')
      .eq('tournament_id', tournament.id)
      .order('name');

    if (data) {
      setCategories(data);
    }
  };

  const fetchClubPaymentMethod = async () => {
    if (!tournament.club_id) return;
    const { data } = await supabase
      .from('clubs')
      .select('payment_method')
      .eq('id', tournament.club_id)
      .maybeSingle();
    if (data?.payment_method) {
      setClubPaymentMethod(data.payment_method);
      // If club only supports "at_club", pre-select it
      if (data.payment_method === 'at_club') {
        setPayAtClubSelected(true);
      }
    }
  };

  const clubSupportsOnline = !clubPaymentMethod || ['per_player', 'full_court', 'at_club_or_per_player', 'at_club_or_full_court', 'all'].includes(clubPaymentMethod);
  const clubSupportsAtClub = !clubPaymentMethod || ['at_club', 'at_club_or_per_player', 'at_club_or_full_court', 'all'].includes(clubPaymentMethod);
  const canPayOnline = clubSupportsOnline;
  const canPayAtClub = clubSupportsAtClub && tournament.allow_club_payment === true;

  const getPlayerFee = (isMember: boolean | null) => {
    const cat = formData.categoryId ? categories.find(c => c.id === formData.categoryId) : null;
    const mp = (cat as any)?.member_price || tournament.member_price;
    const nmp = (cat as any)?.non_member_price || tournament.non_member_price;
    if (isMember === true && mp) return Number(mp);
    if (isMember === false && nmp) return Number(nmp);
    if (nmp) return Number(nmp);
    if (mp) return Number(mp);
    const catFee = (cat as any)?.registration_fee;
    if (catFee != null && catFee > 0) return Number(catFee);
    return Number(tournament.registration_fee) || 0;
  };

  const getRegistrationFee = () => {
    const p1Fee = getPlayerFee(playerIsMember);
    if (isIndividualFormat()) return p1Fee;
    const p2Fee = getPlayerFee(player2IsMember);
    return p1Fee + p2Fee;
  };

  const checkMembershipFor = async (phone: string, setter: (v: boolean | null) => void) => {
    if (!phone || !tournament.club_id) {
      setter(null);
      return;
    }
    const normalized = normalizePhone(phone);
    const { data: club } = await supabase
      .from('clubs')
      .select('owner_id')
      .eq('id', tournament.club_id)
      .maybeSingle();
    if (!club) { setter(null); return; }
    const { data: membership } = await supabase
      .from('member_subscriptions')
      .select('id')
      .eq('club_owner_id', club.owner_id)
      .eq('member_phone', normalized)
      .eq('status', 'active')
      .limit(1)
      .maybeSingle();
    setter(!!membership);
  };

  const checkMembership = (phone: string) => checkMembershipFor(phone, setPlayerIsMember);

  const getCategoryMaxSlots = () => {
    if (isClubTournamentFormat(tournament.format)) {
      return clubTournamentCapacity(tournament.club_max_players_per_team);
    }
    // Se uma categoria está selecionada, retorna o max dessa categoria
    if (formData.categoryId) {
      const category = categories.find(c => c.id === formData.categoryId);
      return category?.max_teams || 0;
    }
    // Caso contrário, soma o max de todas as categorias
    return categories.reduce((sum, c) => sum + (c.max_teams || 0), 0);
  };

  const registeredCountForSlots = () => {
    if (isClubTournamentFormat(tournament.format)) return registeredTeamsCount;
    if (formData.categoryId) return categoryPlayersCount;
    return registeredTeamsCount;
  };

  const isCategoryFull = () => {
    const maxSlots = getCategoryMaxSlots();
    return registeredCountForSlots() >= maxSlots;
  };

  const getCategorySpotsRemaining = () => {
    return getCategoryMaxSlots() - registeredCountForSlots();
  };

  const handleCheckPhone = async () => {
    if (!checkPhone) {
      setError(t.registration.pleaseEnterPhoneWithCountryCode || t.registration.pleaseEnterPhone);
      return;
    }

    setLoading(true);
    setError('');

    if (!hasExplicitCountryCode(checkPhone)) {
      setError(t.registration.pleaseEnterPhoneWithCountryCode);
      setLoading(false);
      return;
    }

    const normalizedPhone = normalizePhone(checkPhone);
    if (!normalizedPhone || normalizedPhone.replace(/\D/g, '').length < 8) {
      setError(t.registration.pleaseEnterPhoneWithCountryCode);
      setLoading(false);
      return;
    }

    const account = await findPlayerAccountByPhone(normalizedPhone);

    if (account) {
      setExistingAccount(account);
      setFormData(prev => ({
        ...prev,
        player1Name: account.name || '',
        player1Email: account.email || '',
        player1Phone: normalizedPhone,
      }));
      checkMembership(normalizedPhone);
      setStep('login');
    } else {
      setCheckPhone(normalizedPhone);
      setStep('no_account');
    }

    setLoading(false);
  };

  const loginErrorMessage = (code: PlayerPinLoginError) => {
    if (code === 'missing_pin' || code === 'password_required') return t.registration.pleaseEnterPin;
    if (code === 'invalid_credentials') return t.registration.pinIncorrect;
    if (code === 'rate_limited') return t.registration.loginRateLimited;
    if (code === 'not_found') return t.registration.loginAccountMissing;
    if (code === 'invalid_phone') return t.registration.pleaseEnterPhoneWithCountryCode;
    return t.registration.loginFailed;
  };

  const handleLogin = async () => {
    if (!existingAccount) {
      setLoginError(t.registration.loginAccountMissing);
      return;
    }

    const needsPin = playerLoginNeedsPin(existingAccount.has_custom_password);
    if (needsPin && !loginPassword.trim()) {
      setLoginError(t.registration.pleaseEnterPin);
      return;
    }

    setLoginLoading(true);
    setLoginError('');

    try {
      const { error } = await signInPlayerWithPhonePin(
        existingAccount.phone_number,
        loginPassword,
      );

      if (error) {
        setLoginError(loginErrorMessage(error));
        setLoginLoading(false);
        return;
      }

      setLoggedInPlayer(existingAccount);
      checkMembership(existingAccount.phone_number);
      setStep('register');
      await resumeClubTournamentSignup(existingAccount.phone_number, existingAccount.id);
    } catch {
      setLoginError(t.registration.loginFailed);
    } finally {
      setLoginLoading(false);
    }
  };

  const handleSkipLogin = () => {
    if (existingAccount) {
      setFormData(prev => ({
        ...prev,
        player1Name: existingAccount.name || '',
        player1Email: existingAccount.email || '',
        player1Phone: existingAccount.phone_number,
      }));
      checkMembership(existingAccount.phone_number);
    }
    setStep('register');
  };

  const lookupPartnerByPhone = async (phone: string) => {
    if (!phone || phone.replace(/\D/g, '').length < 8) {
      setPartnerFound(false);
      return;
    }

    if (!hasExplicitCountryCode(phone)) {
      setError(t.registration.pleaseEnterPhoneWithCountryCode);
      setPartnerFound(false);
      return;
    }

    const normalizedPhone = normalizePhone(phone);
    if (!normalizedPhone) {
      setError(t.registration.pleaseEnterPhoneWithCountryCode);
      setPartnerFound(false);
      return;
    }

    setPartnerLookupLoading(true);
    setError('');

    // Block using the same phone as player 1
    if (phonesEqual(normalizedPhone, formData.player1Phone)) {
      setError('O parceiro não pode ter o mesmo número de telefone que o jogador 1');
      setPartnerLookupLoading(false);
      return;
    }

    const account = await findPlayerAccountByPhone(normalizedPhone);
    const selectedCat = categories.find(c => c.id === formData.categoryId);

    if (account) {
      const partnerLevelError = checkPlayerLevel(account as PlayerAccount, selectedCat);
      if (partnerLevelError) {
        setError(partnerLevelError);
        setPartnerFound(false);
        setPartnerLookupLoading(false);
        return;
      }

      setFormData(prev => ({
        ...prev,
        player2Phone: normalizedPhone,
        player2Name: account.name || '',
        player2Email: account.email || '',
      }));
      setPartnerFound(true);
      checkMembershipFor(normalizedPhone, setPlayer2IsMember);
    } else {
      if (categoryHasLevelRestrictions(selectedCat)) {
        setError(
          'O parceiro tem de ter conta Padel1 com nível e categoria definidos. Contas novas sem nível não podem ser inscritas nesta categoria.',
        );
        setFormData(prev => ({
          ...prev,
          player2Phone: normalizedPhone,
          player2Name: '',
          player2Email: '',
        }));
        setPartnerFound(false);
        setPlayer2IsMember(null);
        setPartnerLookupLoading(false);
        return;
      }

      setFormData(prev => ({
        ...prev,
        player2Phone: normalizedPhone,
      }));
      setPartnerFound(false);
      setPlayer2IsMember(null);
    }

    setPartnerLookupLoading(false);
  };

  const createOrGetPlayerAccount = async (
    name: string,
    email: string,
    phone: string,
  ) => {
    const normalizedPhone = normalizePhone(phone) || phone;
    if (!normalizedPhone) {
      throw new Error('Número de telefone inválido — indica o indicativo do país.');
    }

    const existing = await findPlayerAccountByPhone(normalizedPhone);
    if (existing) {
      return { account: existing, isNew: false, password: null as string | null, email: existing.email };
    }

    const tempPassword = `Player${normalizedPhone.replace(/\D/g, '').slice(-4)}!`;
    const userEmail = email || `${normalizedPhone.replace(/\D/g, '')}@temp.player.com`;

    const response = await fetch(
      `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/create-player-auth`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
        },
        body: JSON.stringify({
          email: userEmail,
          password: tempPassword,
          phone_number: normalizedPhone,
          name,
          // Never send level/category — used to stamp tournament min_level onto blank accounts.
          player_category: null,
          level: null,
          level_reliability_percent: null,
        }),
      }
    );

    const data = await response.json();

    if (!data.success) {
      throw new Error(data.error || 'Failed to create player account');
    }

    return {
      account: data.account,
      isNew: data.isNew,
      password: data.isNew ? tempPassword : undefined,
      email: userEmail,
    };
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    const wasAuthenticated = (await supabase.auth.getSession()).data.session !== null;

    try {
      if (isClubTournamentFormat(tournament.format)) {
        const teams = await loadClubTournamentTeams();
        if (teams.length === 0) {
          setError(t.clubTournament.noTeamsYet);
          setLoading(false);
          return;
        }
        if (!selectedClubTeamId) {
          setError(t.clubTournament.chooseTeamRequired);
          setLoading(false);
          return;
        }
        const chosen = teams.find((team) => team.team_id === selectedClubTeamId);
        if (!chosen) {
          setError(t.clubTournament.teamNotFound);
          setLoading(false);
          return;
        }
        if (chosen.spots_left <= 0) {
          setError(clubTeamFullMessage(teams, chosen.team_name));
          setLoading(false);
          return;
        }
        const sessionNow = (await supabase.auth.getSession()).data.session;
        if (!sessionNow && existingAccount) {
          setError(t.clubTournament.needLogin);
          setStep('login');
          setLoading(false);
          return;
        }
      } else if (categories.length > 0 && !formData.categoryId) {
        setError('Por favor selecione uma categoria');
        setLoading(false);
        return;
      }

      if (isCategoryFull()) {
        const category = categories.find(c => c.id === formData.categoryId);
        setError(category ? `A categoria ${category.name} esta cheia` : t.registration.tournamentFull);
        setLoading(false);
        return;
      }

      const selectedCat = categories.find(c => c.id === formData.categoryId);
      const currentAccount = loggedInPlayer || existingAccount;
      const restrictedCategory = categoryHasLevelRestrictions(selectedCat);

      // Restricted categories require existing accounts with level/category.
      // Creating a blank partner account (level null) used to bypass this check.
      if (restrictedCategory && !currentAccount) {
        setError(
          'Precisas de uma conta de jogador com nível e categoria definidos para te inscreveres nesta categoria.',
        );
        setLoading(false);
        return;
      }

      const p1LevelError = checkPlayerLevel(
        currentAccount,
        selectedCat,
        formData.player1Name || 'Jogador 1',
      );
      if (p1LevelError) {
        setError(p1LevelError);
        setLoading(false);
        return;
      }

      if (!isIndividualFormat()) {
        const p1Normalized = normalizePhone(formData.player1Phone);
        const p2Normalized = normalizePhone(formData.player2Phone);
        if (phonesEqual(p1Normalized, p2Normalized)) {
          setError('Os dois jogadores não podem ter o mesmo número de telefone');
          setLoading(false);
          return;
        }

        const p2Account = await findPlayerAccountByPhone(p2Normalized);

        if (!p2Account) {
          if (restrictedCategory) {
            setError(
              'O parceiro tem de ter conta Padel1 com nível e categoria definidos. Contas novas sem nível não podem ser inscritas nesta categoria.',
            );
            setLoading(false);
            return;
          }
        } else {
          if (p2Account.name) {
            formData.player2Name = p2Account.name;
          }

          const p2LevelError = checkPlayerLevel(
            p2Account as PlayerAccount,
            selectedCat,
            formData.player2Name || p2Account.name || 'Parceiro',
          );
          if (p2LevelError) {
            setError(p2LevelError);
            setLoading(false);
            return;
          }
        }
      }

      const p1Phone = normalizePhone(formData.player1Phone);
      const p2PhoneEarly = !isIndividualFormat()
        ? normalizePhone(formData.player2Phone)
        : '';
      const isIndividual = isIndividualFormat();
      let clubAlreadyEnrolled = alreadyEnrolledClub;
      if (isIndividual) {
        let dupQuery = supabase
          .from('players')
          .select('id, phone_number, category_id')
          .eq('tournament_id', tournament.id);
        if (!isClubTournamentFormat(tournament.format) && formData.categoryId) {
          dupQuery = dupQuery.eq('category_id', formData.categoryId);
        } else if (!isClubTournamentFormat(tournament.format)) {
          dupQuery = dupQuery.is('category_id', null);
        }
        const { data: existingPlayers } = await dupQuery;
        const alreadyIn = (existingPlayers || []).some(
          (p: { phone_number?: string | null }) =>
            p.phone_number &&
            (phonesEqual(p.phone_number, p1Phone) ||
              normalizePhoneKey(p.phone_number) === normalizePhoneKey(p1Phone))
        );
        if (alreadyIn && !isClubTournamentFormat(tournament.format)) {
          setError('Este jogador já está inscrito nesta categoria.');
          setLoading(false);
          return;
        }
        if (alreadyIn && isClubTournamentFormat(tournament.format)) {
          clubAlreadyEnrolled = true;
          setAlreadyEnrolledClub(true);
        }
      } else {
        const phonesToCheck = [p1Phone, p2PhoneEarly].filter(Boolean);
        const existingTeamReg = await findTeamsUsingPhones(tournament.id, phonesToCheck, {
          categoryId: formData.categoryId || null,
          sameCategoryOnly: true,
        });
        if (existingTeamReg.length > 0) {
          setError(alreadyRegisteredTeamMessage(existingTeamReg));
          setLoading(false);
          return;
        }
      }

      // Phones must include country code (+ or 00) — no separate dial dropdown
      if (!hasExplicitCountryCode(formData.player1Phone) || !normalizePhone(formData.player1Phone)) {
        setError(t.registration.pleaseEnterPhoneWithCountryCode);
        setLoading(false);
        return;
      }
      formData.player1Phone = normalizePhone(formData.player1Phone);
      if (!isIndividualFormat()) {
        if (!hasExplicitCountryCode(formData.player2Phone) || !normalizePhone(formData.player2Phone)) {
          setError(t.registration.pleaseEnterPhoneWithCountryCode);
          setLoading(false);
          return;
        }
        formData.player2Phone = normalizePhone(formData.player2Phone);
      }

      const player1Result = await createOrGetPlayerAccount(
        formData.player1Name,
        formData.player1Email,
        formData.player1Phone,
      );

      const credentials: {name: string, phone: string, password: string}[] = [];

      if (player1Result.isNew) {
        credentials.push({
          name: formData.player1Name,
          phone: formData.player1Phone.replace(/\s+/g, ''),
          password: player1Result.password || `Player${formData.player1Phone.replace(/\s+/g, '').slice(-4)}!`
        });
      }

      // Defense-in-depth: never enroll a freshly created blank account into a restricted category.
      if (restrictedCategory && player1Result.isNew) {
        setError(
          'Contas novas sem nível não podem ser inscritas nesta categoria. Define nível/categoria no perfil primeiro.',
        );
        setLoading(false);
        return;
      }

      let player2Account = null;
      if (!isIndividualFormat()) {
        const player2Result = await createOrGetPlayerAccount(
          formData.player2Name,
          formData.player2Email,
          formData.player2Phone,
        );
        player2Account = player2Result.account;

        if (restrictedCategory && player2Result.isNew) {
          setError(
            'O parceiro tem de ter conta Padel1 com nível e categoria definidos. Contas novas sem nível não podem ser inscritas nesta categoria.',
          );
          setLoading(false);
          return;
        }

        if (player2Result.isNew) {
          credentials.push({
            name: formData.player2Name,
            phone: formData.player2Phone.replace(/\s+/g, ''),
            password: player2Result.password || `Player${formData.player2Phone.replace(/\s+/g, '').slice(-4)}!`
          });
        }

        const p2AfterCreateError = checkPlayerLevel(
          player2Account as PlayerAccount,
          selectedCat,
          formData.player2Name || 'Parceiro',
        );
        if (p2AfterCreateError) {
          setError(p2AfterCreateError);
          setLoading(false);
          return;
        }
      }

      if (credentials.length > 0) {
        setNewAccountCredentials(credentials);
      }

      if (isClubTournamentFormat(tournament.format)) {
        const sessionAfterAccount = (await supabase.auth.getSession()).data.session;
        if (!sessionAfterAccount) {
          const loginEmail = player1Result.email || formData.player1Email || `${normalizePhone(formData.player1Phone).replace(/\D/g, '')}@temp.player.com`;
          const loginPasswordForNew = player1Result.password;
          if (loginPasswordForNew) {
            const { error: signErr } = await supabase.auth.signInWithPassword({
              email: loginEmail,
              password: loginPasswordForNew,
            });
            if (signErr) {
              setError(t.clubTournament.needLogin);
              setLoading(false);
              return;
            }
          } else {
            setError(t.clubTournament.needLogin);
            setStep('login');
            setLoading(false);
            return;
          }
        }
      }

      const registrationFee = getRegistrationFee();
      const willPayAtClub = canPayAtClub && (payAtClubSelected || !canPayOnline);

      if (registrationFee && registrationFee > 0 && !willPayAtClub) {
        const response = await fetch(
          `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/create-checkout-session`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
            },
            body: JSON.stringify({
              tournamentId: tournament.id,
              categoryId: formData.categoryId || null,
              isIndividual,
              clubTeamId: isClubTournamentFormat(tournament.format) ? selectedClubTeamId : undefined,
              teamName: isIndividual ? undefined : formData.teamName,
              player1: {
                name: formData.player1Name,
                email: formData.player1Email,
                phone: formData.player1Phone,
              },
              player2: isIndividual ? undefined : {
                name: formData.player2Name,
                email: formData.player2Email,
                phone: formData.player2Phone,
              },
              organizerUserId: tournament.user_id,
            }),
          }
        );

        const data = await response.json();

        if (!data.success) {
          throw new Error(data.error || 'Failed to create checkout session');
        }

        if (data.url) {
          window.location.href = data.url;
        } else {
          throw new Error('Payment is required for this tournament');
        }
        return;
      }

      const selectedCategory = categories.find(c => c.id === formData.categoryId);

      if (isIndividual) {
        const indPhone = normalizePhone(formData.player1Phone) || formData.player1Phone;
        let indUserId =
          (player1Result.account as PlayerAccount | null)?.user_id ?? null;
        let indPaId = (player1Result.account as PlayerAccount | null)?.id ?? null;
        if (indUserId == null || indPaId == null) {
          const acc = await findPlayerAccountByPhone(indPhone);
          if (indUserId == null) indUserId = acc?.user_id ?? null;
          if (indPaId == null) indPaId = acc?.id ?? null;
        }

        if (restrictedCategory && !indPaId) {
          setError(
            'Precisas de uma conta de jogador com nível e categoria definidos para te inscreveres nesta categoria.',
          );
          setLoading(false);
          return;
        }

        let insertedPlayerId: string | null = null;
        if (!(isClubTournamentFormat(tournament.format) && clubAlreadyEnrolled)) {
          const { data: insertedPlayers, error: playerError } = await supabase
            .from('players')
            .insert([
              {
                tournament_id: tournament.id,
                category_id: formData.categoryId || null,
                name: formData.player1Name,
                email: formData.player1Email,
                phone_number: indPhone,
                user_id: indUserId,
                player_account_id: indPaId,
                wants_dinner: formData.player1WantsDinner,
              },
            ])
            .select('id');

          if (playerError) throw playerError;
          insertedPlayerId = insertedPlayers?.[0]?.id ?? null;
        }

        if (isClubTournamentFormat(tournament.format)) {
          const { error: joinError } = await supabase.rpc('register_club_tournament_player', {
            p_tournament_id: tournament.id,
            p_team_id: selectedClubTeamId,
          });
          if (joinError) {
            if (insertedPlayerId) {
              await supabase.from('players').delete().eq('id', insertedPlayerId);
            }
            const teams = await loadClubTournamentTeams();
            const chosen = teams.find((team) => team.team_id === selectedClubTeamId);
            const raw = joinError.message || '';
            if (raw.includes('team_full')) {
              throw new Error(clubTeamFullMessage(teams, chosen?.team_name || ''));
            }
            if (raw.includes('already_registered')) {
              throw new Error(t.clubTournament.alreadyOnTeam);
            }
            throw new Error(raw || t.registration.error);
          }
          const teams = await loadClubTournamentTeams();
          setAssignedClubTeamName(teams.find((team) => team.team_id === selectedClubTeamId)?.team_name || '');
        }

        await recalculateSeedsByLevel(tournament.id);

        if (formData.player1Email) {
          await sendWelcomeEmail(
            formData.player1Email,
            formData.player1Name,
            formData.player1Phone,
            tournament.name,
            selectedCategory?.name
          );
        }

        await notifyOrganizer(
          tournament.id,
          formData.player1Name,
          undefined,
          selectedCategory?.name,
          false
        );
      } else {
        const p1Phone = normalizePhone(formData.player1Phone);
        const p2Phone = normalizePhone(formData.player2Phone);
        const categoryIdForRow = formData.categoryId || null;
        let userId1 = (player1Result.account as { user_id?: string | null; id?: string } | null)?.user_id ?? null;
        let userId2 = (player2Account as { user_id?: string | null; id?: string } | null)?.user_id ?? null;
        let paId1 = (player1Result.account as { id?: string } | null)?.id ?? null;
        let paId2 = (player2Account as { id?: string } | null)?.id ?? null;
        if (userId1 == null || userId2 == null || paId1 == null || paId2 == null) {
          const [acc1, acc2] = await Promise.all([
            findPlayerAccountByPhone(p1Phone),
            findPlayerAccountByPhone(p2Phone),
          ]);
          if (userId1 == null) userId1 = acc1?.user_id ?? null;
          if (userId2 == null) userId2 = acc2?.user_id ?? null;
          if (paId1 == null) paId1 = acc1?.id ?? null;
          if (paId2 == null) paId2 = acc2?.id ?? null;
        }

        const { data: players, error: playersError } = await supabase
          .from('players')
          .insert([
            {
              tournament_id: tournament.id,
              category_id: categoryIdForRow,
              name: formData.player1Name,
              email: formData.player1Email,
              phone_number: p1Phone,
              user_id: userId1,
              player_account_id: paId1,
              wants_dinner: formData.player1WantsDinner,
            },
            {
              tournament_id: tournament.id,
              category_id: categoryIdForRow,
              name: formData.player2Name,
              email: formData.player2Email,
              phone_number: p2Phone,
              user_id: userId2,
              player_account_id: paId2,
              wants_dinner: formData.player2WantsDinner,
            },
          ])
          .select();

        if (playersError) throw playersError;
        if (!players || players.length !== 2) throw new Error('Failed to create players');

        const { error: teamError } = await supabase
          .from('teams')
          .insert([
            {
              tournament_id: tournament.id,
              name: formData.teamName.trim(),
              seed: registeredTeamsCount + 1,
              player1_id: players[0].id,
              player2_id: players[1].id,
              category_id: formData.categoryId || null,
              payment_status: 'exempt',
            },
          ]);

        if (teamError) throw teamError;

        await recalculateSeedsByLevel(tournament.id);

        if (formData.player1Email) {
          await sendWelcomeEmail(
            formData.player1Email,
            formData.player1Name,
            formData.player1Phone,
            tournament.name,
            selectedCategory?.name
          );
        }

        if (formData.player2Email) {
          await sendWelcomeEmail(
            formData.player2Email,
            formData.player2Name,
            formData.player2Phone,
            tournament.name,
            selectedCategory?.name
          );
        }

        await notifyOrganizer(
          tournament.id,
          formData.player1Name,
          formData.player2Name,
          selectedCategory?.name,
          true
        );
      }

      setSuccess(true);
      fetchTeamsCount();

      if (!wasAuthenticated) {
        setPendingSignOut(true);
      }
    } catch (err: any) {
      setError(err.message || t.registration.error);
    } finally {
      setLoading(false);
    }
  };

  const spotsRemaining = getCategorySpotsRemaining();
  const isFull = isCategoryFull();

  if (success) {
    const handleClose = async () => {
      if (pendingSignOut) {
        await supabase.auth.signOut();
      }
      const redirectUrl = (tournament as any).registration_redirect_url || 'https://padel1.app';
      window.location.href = redirectUrl;
    };

    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-blue-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-2xl shadow-xl p-8 text-center">
          {logoUrl && (
            <div className="mb-6">
              <img
                src={logoUrl}
                alt="Tournament Logo"
                className="h-20 mx-auto object-contain"
              />
            </div>
          )}
          <div className="w-20 h-20 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-6">
            <CheckCircle className="w-12 h-12 text-green-600" />
          </div>
          <h2 className="text-3xl font-bold text-gray-900 mb-4">{isClubTournamentFormat(tournament.format) ? t.clubTournament.successTitle : t.registration.success}</h2>
          <p className="text-gray-600 mb-2">
            {isClubTournamentFormat(tournament.format) && assignedClubTeamName ? (
              <>{t.clubTournament.successBody.replace('{team}', assignedClubTeamName)}</>
            ) : isIndividualFormat() ? (
              <>Inscricao confirmada no torneio</>
            ) : (
              <>A equipa <span className="font-semibold">{formData.teamName}</span> foi inscrita no torneio</>
            )}
          </p>
          <p className="text-xl font-semibold text-blue-600 mb-6">{tournament.name}</p>

          {newAccountCredentials.length > 0 && (
            <div className="bg-blue-50 border-2 border-blue-200 rounded-lg p-4 mb-6 text-left">
              <h3 className="font-bold text-blue-900 mb-2 text-center">
                {newAccountCredentials.length === 1 ? 'Conta de Jogador Criada!' : 'Contas de Jogadores Criadas!'}
              </h3>
              <p className="text-sm text-blue-800 mb-3">
                {newAccountCredentials.length === 1
                  ? 'Foi criada uma conta para aceder aos torneios e jogos.'
                  : 'Foram criadas contas para cada jogador aceder aos torneios e jogos.'}
              </p>
              <div className="space-y-3">
                {newAccountCredentials.map((cred, index) => (
                  <div key={index} className="bg-white rounded p-3 space-y-2">
                    <div className="font-semibold text-blue-900 border-b border-blue-100 pb-1">
                      {cred.name}
                    </div>
                    <div>
                      <span className="font-semibold text-blue-900">Telefone:</span>
                      <span className="ml-2 text-gray-900">{cred.phone}</span>
                    </div>
                    <div>
                      <span className="font-semibold text-blue-900">Password:</span>
                      <span className="ml-2 text-gray-900 font-mono">{cred.password}</span>
                    </div>
                  </div>
                ))}
              </div>
              <p className="text-xs text-blue-700 mt-3">
                Use estes dados para fazer login como "Jogador" e ver os jogos e estatisticas!
              </p>
            </div>
          )}

          {newAccountCredentials.length === 0 && loggedInPlayer && (
            <div className="bg-green-50 border border-green-200 rounded-lg p-4 mb-6 text-left">
              <p className="text-sm text-green-800">
                Inscricao associada a sua conta. Aceda ao seu painel de jogador para ver os seus jogos.
              </p>
            </div>
          )}

          <button
            onClick={handleClose}
            className="w-full px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium"
          >
            {t.button.back}
          </button>
        </div>
      </div>
    );
  }

  const renderTournamentInfo = () => (
    <div className="bg-white rounded-2xl shadow-lg p-8">
      <h2 className="text-2xl font-bold text-gray-900 mb-6">{t.tournament.viewDetails}</h2>

      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <Calendar className="w-5 h-5 text-blue-600 mt-1 flex-shrink-0" />
          <div>
            <p className="text-sm font-medium text-gray-500">{t.tournament.startDate}</p>
            <p className="text-gray-900">
              {(() => {
                const d = new Date(tournament.start_date);
                return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
              })()}{' '}
              -{' '}
              {(() => {
                const d = new Date(tournament.end_date);
                return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
              })()}
            </p>
          </div>
        </div>

        <div className="flex items-start gap-3">
          <Clock className="w-5 h-5 text-blue-600 mt-1 flex-shrink-0" />
          <div>
            <p className="text-sm font-medium text-gray-500">{t.tournament.startTime}</p>
            <p className="text-gray-900">
              {tournament.start_time} - {tournament.end_time}
            </p>
          </div>
        </div>

        <div className="flex items-start gap-3">
          <Trophy className="w-5 h-5 text-blue-600 mt-1 flex-shrink-0" />
          <div>
            <p className="text-sm font-medium text-gray-500">{t.tournament.format}</p>
            <p className="text-gray-900">
              {t.format[tournament.format as keyof typeof t.format]}
            </p>
          </div>
        </div>

        <div className="flex items-start gap-3">
          <Users className="w-5 h-5 text-blue-600 mt-1 flex-shrink-0" />
          <div className="flex-1">
            <p className={`font-medium text-gray-500 ${isClubTournamentFormat(tournament.format) ? 'text-base' : 'text-sm'}`}>
              {isClubTournamentFormat(tournament.format)
                ? 'Inscritos'
                : (formData.categoryId ? 'Inscritos na categoria' : t.tournament.status)}
            </p>
            <p className={`text-gray-900 ${isClubTournamentFormat(tournament.format) ? 'text-xl font-semibold' : ''}`}>
              {isClubTournamentFormat(tournament.format)
                ? `${registeredTeamsCount} / ${getCategoryMaxSlots()} jogadores`
                : `${formData.categoryId ? categoryPlayersCount : registeredTeamsCount} / ${getCategoryMaxSlots()} ${isIndividualFormat() ? 'jogadores' : t.nav.teams.toLowerCase()}`}
            </p>
            {!isFull && spotsRemaining > 0 && (
              <p className={`text-green-600 font-medium mt-1 ${isClubTournamentFormat(tournament.format) ? 'text-lg' : 'text-sm'}`}>
                {spotsRemaining} {spotsRemaining === 1 ? 'vaga' : 'vagas'} {isClubTournamentFormat(tournament.format) ? 'disponíveis' : 'disponivel'}
              </p>
            )}
            {isFull && <p className={`text-red-600 font-medium mt-1 ${isClubTournamentFormat(tournament.format) ? 'text-lg' : 'text-sm'}`}>{t.registration.tournamentFull}</p>}
            <button
              onClick={() => {
                if (!showRegisteredList && allRegistered.length === 0) {
                  fetchAllRegistered();
                }
                setShowRegisteredList(!showRegisteredList);
              }}
              className="text-sm text-blue-600 hover:text-blue-800 font-medium mt-2 flex items-center gap-1"
            >
              {showRegisteredList ? 'Esconder lista' : 'Ver inscritos'}
              <ChevronDown className={`w-4 h-4 transition-transform ${showRegisteredList ? 'rotate-180' : ''}`} />
            </button>
            {showRegisteredList && (
              <div className="mt-3 bg-gray-50 rounded-lg p-3 max-h-80 overflow-y-auto">
                {allRegistered.length === 0 ? (
                  <p className="text-sm text-gray-500 text-center py-2">Nenhum inscrito ainda</p>
                ) : (
                  <div className="space-y-4">
                    {categories.length > 1
                      ? (() => {
                          const byCategory = categories.map((cat) => ({
                            cat,
                            items: allRegistered.filter((i) => i.category_id === cat.id),
                          }));
                          const uncategorized = allRegistered.filter((i) => !categories.some((c) => c.id === i.category_id));
                          return (
                            <>
                              {byCategory.map(({ cat, items }) =>
                                items.length > 0 ? (
                                  <div key={cat.id}>
                                    <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">{cat.name}</p>
                                    <ul className="space-y-1">
                                      {items.map((item, idx) => (
                                        <li key={item.id} className="text-sm">
                                          <span className="font-medium text-gray-700">{idx + 1}.</span>{' '}
                                          {item.player1_name ? (
                                            <span className="text-gray-900">{item.player1_name} / {item.player2_name}</span>
                                          ) : (
                                            <span className="text-gray-900">{item.name}</span>
                                          )}
                                        </li>
                                      ))}
                                    </ul>
                                  </div>
                                ) : null
                              )}
                              {uncategorized.length > 0 && (
                                <div>
                                  <p className="text-xs font-semibold text-gray-500 uppercase tracking-wide mb-2">Outros</p>
                                  <ul className="space-y-1">
                                    {uncategorized.map((item, idx) => (
                                      <li key={item.id} className="text-sm">
                                        <span className="font-medium text-gray-700">{idx + 1}.</span>{' '}
                                        {item.player1_name ? (
                                          <span className="text-gray-900">{item.player1_name} / {item.player2_name}</span>
                                        ) : (
                                          <span className="text-gray-900">{item.name}</span>
                                        )}
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              )}
                            </>
                          );
                        })()
                      : (
                        <ul className="space-y-2">
                          {allRegistered.map((item, index) => (
                            <li key={item.id} className="text-sm">
                              <span className="font-medium text-gray-700">{index + 1}.</span>{' '}
                              {item.player1_name ? (
                                <span className="text-gray-900">{item.player1_name} / {item.player2_name}</span>
                              ) : (
                                <span className="text-gray-900">{item.name}</span>
                              )}
                            </li>
                          ))}
                        </ul>
                      )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-start gap-3">
          <MapPin className="w-5 h-5 text-blue-600 mt-1 flex-shrink-0" />
          <div>
            <p className="text-sm font-medium text-gray-500">{t.tournament.courts}</p>
            <p className="text-gray-900">{tournament.number_of_courts}</p>
          </div>
        </div>
      </div>

      {tournament.image_url && (
        <div className="mt-6 w-full rounded-xl overflow-hidden shadow-lg" style={{ aspectRatio: '3/4' }}>
          <img
            src={tournament.image_url}
            alt={tournament.name}
            className="w-full h-full object-cover"
          />
        </div>
      )}
    </div>
  );

  const renderCheckAccountStep = () => (
    <div className="bg-white rounded-2xl shadow-lg p-8">
      <div className="text-center mb-8">
        <div className="w-16 h-16 bg-blue-100 rounded-full flex items-center justify-center mx-auto mb-4">
          <User className="w-8 h-8 text-blue-600" />
        </div>
        <h2 className="text-2xl font-bold text-gray-900 mb-2">{t.registration.title}</h2>
        <p className="text-gray-600">{t.registration.enterPhoneToStart}</p>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg mb-6">
          {error}
        </div>
      )}

      <div className="space-y-6">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-2">
            <Phone className="w-4 h-4 inline mr-2" />
            {t.registration.phoneNumber}
          </label>
          <input
            type="tel"
            value={checkPhone}
            onChange={(e) => setCheckPhone(e.target.value)}
            onKeyPress={(e) => e.key === 'Enter' && handleCheckPhone()}
            className="w-full px-4 py-3 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-lg"
            placeholder="+351 912 345 678"
            autoFocus
          />
          <p className="text-xs text-gray-500 mt-2">
            {t.registration.phoneWithCountryCodeHint}
          </p>
        </div>

        <button
          onClick={handleCheckPhone}
          disabled={loading || !checkPhone}
          className="w-full px-6 py-4 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-bold text-lg disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
        >
          {loading ? (
            t.registration.checking
          ) : (
            <>
              {t.registration.continue}
              <ArrowRight className="w-5 h-5" />
            </>
          )}
        </button>

        <div className="relative">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-gray-200"></div>
          </div>
          <div className="relative flex justify-center text-sm">
            <span className="px-4 bg-white text-gray-500">{t.registration.or}</span>
          </div>
        </div>

        <button
          onClick={() => {
            const returnUrl = window.location.href;
            window.location.href = `https://padel1.app/register?returnTo=${encodeURIComponent(returnUrl)}`;
          }}
          className="w-full px-6 py-3 border-2 border-gray-200 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors font-medium"
        >
          {t.registration.newPlayerCreateAccount}
        </button>
      </div>

      <div className="mt-6 text-center">
        <button
          onClick={onClose}
          className="text-gray-500 hover:text-gray-700 transition-colors text-sm"
        >
          {t.registration.back}
        </button>
      </div>
    </div>
  );

  const renderLoginStep = () => (
    <div className="bg-white rounded-2xl shadow-lg p-8">
      <div className="text-center mb-8">
        <div className="w-16 h-16 bg-green-100 rounded-full flex items-center justify-center mx-auto mb-4">
          <LogIn className="w-8 h-8 text-green-600" />
        </div>
        <h2 className="text-2xl sm:text-3xl font-bold text-gray-900 mb-2">{t.registration.accountFound}</h2>
        <p className="text-lg text-gray-700">
          {t.registration.welcomeBack} <span className="font-semibold">{existingAccount?.name}</span>! {t.registration.loginToContinue}
        </p>
      </div>

      {loginError && (
        <div className="bg-red-50 border border-red-200 text-red-800 px-4 py-4 rounded-lg mb-6 text-base sm:text-lg leading-relaxed">
          {loginError}
        </div>
      )}

      <div className="bg-gray-50 rounded-lg p-4 mb-6">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-blue-100 rounded-full flex items-center justify-center">
            <User className="w-5 h-5 text-blue-600" />
          </div>
          <div>
            <p className="font-semibold text-lg text-gray-900">{existingAccount?.name}</p>
            <p className="text-base text-gray-600">{existingAccount?.phone_number}</p>
          </div>
        </div>
      </div>

      <div className="space-y-4">
        <div>
          <label className="block text-lg font-semibold text-gray-800 mb-2">
            {t.registration.accessPinLabel}
          </label>
          <input
            type="password"
            autoComplete="current-password"
            value={loginPassword}
            onChange={(e) => setLoginPassword(e.target.value)}
            onKeyPress={(e) => e.key === 'Enter' && handleLogin()}
            className="w-full px-4 py-4 text-2xl tracking-widest border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            placeholder={t.registration.accessPinPlaceholder}
            autoFocus
          />
          <p className="text-base text-gray-700 mt-3 leading-relaxed">
            {playerLoginNeedsPin(existingAccount?.has_custom_password)
              ? t.registration.accessPinHint
              : t.registration.phoneOnlyLoginHint}
          </p>
        </div>

        <button
          onClick={handleLogin}
          disabled={loginLoading || (playerLoginNeedsPin(existingAccount?.has_custom_password) && !loginPassword.trim())}
          className="w-full px-6 py-4 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors font-bold text-xl disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {loginLoading ? t.registration.loggingIn : t.registration.loginAndRegister}
        </button>

        <div className="relative">
          <div className="absolute inset-0 flex items-center">
            <div className="w-full border-t border-gray-200"></div>
          </div>
          <div className="relative flex justify-center text-sm">
            <span className="px-4 bg-white text-gray-500">{t.registration.or}</span>
          </div>
        </div>

        {!isClubTournamentFormat(tournament.format) && (
        <button
          onClick={handleSkipLogin}
          className="w-full px-6 py-3 border-2 border-gray-200 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors font-medium"
        >
          {t.registration.continueWithoutLogin}
        </button>
        )}

        <button
          onClick={() => {
            setStep('check_account');
            setExistingAccount(null);
            setLoginPassword('');
            setLoginError('');
          }}
          className="w-full text-gray-500 hover:text-gray-700 transition-colors text-sm"
        >
          {t.registration.useAnotherPhone}
        </button>
      </div>
    </div>
  );

  const renderNoAccountStep = () => {
    const returnUrl = window.location.href;
    const playerAppUrl = `https://padel1.app/register?returnTo=${encodeURIComponent(returnUrl)}&phone=${encodeURIComponent(checkPhone)}`;

    return (
      <div className="bg-white rounded-2xl shadow-lg p-8">
        <div className="text-center mb-8">
          <div className="w-16 h-16 bg-amber-100 rounded-full flex items-center justify-center mx-auto mb-4">
            <User className="w-8 h-8 text-amber-600" />
          </div>
          <h2 className="text-2xl font-bold text-gray-900 mb-2">Conta não encontrada</h2>
          <p className="text-gray-600">
            O número <span className="font-semibold">{checkPhone}</span> não está registado na nossa plataforma.
          </p>
        </div>

        <div className="bg-blue-50 border border-blue-200 rounded-lg p-5 mb-6">
          <h3 className="font-semibold text-blue-900 mb-2">Para se inscrever neste torneio:</h3>
          <ol className="text-sm text-blue-800 space-y-2 list-decimal list-inside">
            <li>Crie a sua conta de jogador na app Padel One</li>
            <li>Após criar a conta, volte a esta página</li>
            <li>Insira novamente o seu telefone para se inscrever</li>
          </ol>
        </div>

        <div className="space-y-4">
          <button
            onClick={() => { window.location.href = playerAppUrl; }}
            className="w-full px-6 py-4 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-bold text-lg flex items-center justify-center gap-2"
          >
            Criar Conta de Jogador
            <ArrowRight className="w-5 h-5" />
          </button>

          <button
            onClick={() => {
              setStep('check_account');
              setCheckPhone('');
              setError('');
            }}
            className="w-full px-6 py-3 border-2 border-gray-200 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors font-medium"
          >
            Usar outro número de telefone
          </button>
        </div>

        <div className="mt-6 text-center">
          <button
            onClick={onClose}
            className="text-gray-500 hover:text-gray-700 transition-colors text-sm"
          >
            {t.registration.back}
          </button>
        </div>
      </div>
    );
  };

  const renderRegistrationForm = () => (
    <div className="bg-white rounded-2xl shadow-lg p-8">
      <h2 className="text-2xl font-bold text-gray-900 mb-6">
        {loggedInPlayer ? 'Confirmar Inscricao' : t.registration.title}
      </h2>

      {loggedInPlayer && (
        <div className="bg-green-50 border border-green-200 rounded-lg p-4 mb-6">
          <div className="flex items-center gap-3">
            <CheckCircle className="w-5 h-5 text-green-600" />
            <div>
              <p className="font-medium text-green-900">Sessao iniciada como {loggedInPlayer.name}</p>
              <p className="text-sm text-green-700">Os seus dados serao associados a esta inscricao</p>
            </div>
          </div>
        </div>
      )}

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg mb-6">
          {error}
        </div>
      )}

      {isFull ? (
        <div className="text-center py-8">
          <p className="text-lg text-gray-600 mb-4">
            {t.registration.tournamentFull}
          </p>
          <button
            onClick={onClose}
            className="px-6 py-3 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors font-medium"
          >
            {t.button.back}
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-6">
          {!isIndividualFormat() && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                {t.registration.teamName} *
              </label>
              <input
                type="text"
                required
                value={formData.teamName}
                onChange={(e) => setFormData({ ...formData, teamName: e.target.value })}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                placeholder="e.g., Thunder Strikers"
              />
            </div>
          )}

          {isClubTournamentFormat(tournament.format) ? (
            <div className="space-y-3">
              <p className="text-base font-semibold text-gray-900">{t.clubTournament.chooseTeam}</p>
              {clubTeams.length === 0 ? (
                <p className="text-base text-gray-700 leading-relaxed">{t.clubTournament.noTeamsYet}</p>
              ) : (
                clubTeams.map((team) => {
                  const full = team.spots_left <= 0;
                  const selected = selectedClubTeamId === team.team_id;
                  return (
                    <button
                      key={team.team_id}
                      type="button"
                      onClick={() => {
                        if (full) {
                          setSelectedClubTeamId('');
                          setError(clubTeamFullMessage(clubTeams, team.team_name));
                          return;
                        }
                        setSelectedClubTeamId(team.team_id);
                        setError('');
                      }}
                      className={`w-full text-left border rounded-xl p-4 ${
                        selected ? 'border-emerald-600 bg-emerald-50' : 'border-gray-200 bg-white'
                      } ${full ? 'opacity-70' : ''}`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-lg font-semibold text-gray-900">{team.team_name}</p>
                        <p className="text-base font-medium text-emerald-800 whitespace-nowrap">
                          {full ? t.clubTournament.teamFullShort : `${team.spots_left} ${t.clubTournament.spotsLeft}`}
                        </p>
                      </div>
                      <p className="text-sm text-gray-600 mt-1">
                        {team.player_count}/{team.max_players}
                      </p>
                    </button>
                  );
                })
              )}
            </div>
          ) : categories.length > 0 && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Categoria *
              </label>
              <select
                value={formData.categoryId}
                onChange={(e) => setFormData({ ...formData, categoryId: e.target.value })}
                required
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              >
                <option value="">Selecione uma categoria</option>
                {categories.map((category) => {
                  const currentAccount = loggedInPlayer || existingAccount;
                  const levelError = currentAccount ? checkPlayerLevel(currentAccount, category) : null;
                  const hasCatRestriction = category.accepted_levels && category.accepted_levels.length > 0;
                  const hasRangeRestriction = category.min_level != null || category.max_level != null;
                  return (
                    <option key={category.id} value={category.id} disabled={!!levelError}>
                      {category.name}
                      {isClubTournamentFormat(tournament.format)
                        ? ` (max ${getCategoryMaxSlots()})`
                        : (category.max_teams && ` (max ${category.max_teams})`)}
                      {(() => {
                        const catMp = (category as any).member_price;
                        const catNmp = (category as any).non_member_price;
                        if (catMp || catNmp) {
                          if (playerIsMember === true && catMp) return ` - ${catMp}€`;
                          if (playerIsMember === false && catNmp) return ` - ${catNmp}€`;
                          if (catNmp) return ` - ${catNmp}€`;
                        }
                        if (category.registration_fee && category.registration_fee > 0) return ` - ${category.registration_fee}€`;
                        return '';
                      })()}
                      {hasCatRestriction && ` [${category.accepted_levels!.join('/')}]`}
                      {hasRangeRestriction && ` (${category.min_level ?? '0.5'}–${category.max_level ?? '7.0'})`}
                      {levelError && ' - Nível incompatível'}
                    </option>
                  );
                })}
              </select>

              {formData.categoryId && categoryTeams.length > 0 && (
                <div className="mt-3 p-3 bg-gray-50 rounded-lg border border-gray-200">
                  <p className="text-xs font-medium text-gray-700 mb-2">
                    {categoryTeams.length} {isIndividualFormat()
                      ? (categoryTeams.length === 1 ? 'jogador inscrito' : 'jogadores inscritos')
                      : (categoryTeams.length === 1 ? 'equipa inscrita' : 'equipas inscritas')
                    } nesta categoria:
                  </p>
                  <div className="space-y-1.5 max-h-32 overflow-y-auto">
                    {categoryTeams.map((team) => (
                      <div key={team.id} className="text-xs text-gray-600 bg-white p-2 rounded border border-gray-100">
                        <p className="font-semibold text-gray-900">{team.name}</p>
                        {!team.isPlayer && (
                          <p className="text-gray-500">
                            {team.player1?.name || 'Player 1'} & {team.player2?.name || 'Player 2'}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {getRegistrationFee() > 0 && (
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
              <div className="flex items-start gap-3">
                <CreditCard className="w-5 h-5 text-blue-600 mt-0.5 flex-shrink-0" />
                <div className="flex-1">
                  <p className="text-sm font-semibold text-blue-900">Preço de Inscrição</p>
                  {(() => {
                    const selectedCat = formData.categoryId ? categories.find(c => c.id === formData.categoryId) : null;
                    const memberPrice = Number((selectedCat as any)?.member_price) || Number(tournament.member_price) || 0;
                    const nonMemberPrice = Number((selectedCat as any)?.non_member_price) || Number(tournament.non_member_price) || 0;
                    const hasPrices = memberPrice || nonMemberPrice;
                    if (!hasPrices) return <p className="text-2xl font-bold text-blue-600">{getRegistrationFee()}€</p>;
                    const isTeam = !isIndividualFormat();
                    const p1Fee = getPlayerFee(playerIsMember);
                    const p2Fee = isTeam ? getPlayerFee(player2IsMember) : 0;
                    const total = p1Fee + p2Fee;
                    const p1Known = playerIsMember !== null;
                    const p2Known = player2IsMember !== null;
                    if (isTeam && p1Known) {
                      return (
                        <div className="mt-1 space-y-1">
                          <p className="text-xs text-blue-700">
                            Jogador 1: {playerIsMember ? 'Membro' : 'Não-Membro'} — <span className="font-bold">{p1Fee}€</span>
                          </p>
                          {p2Known ? (
                            <p className="text-xs text-blue-700">
                              Jogador 2: {player2IsMember ? 'Membro' : 'Não-Membro'} — <span className="font-bold">{p2Fee}€</span>
                            </p>
                          ) : (
                            <p className="text-xs text-gray-500">Jogador 2: aguardando telefone</p>
                          )}
                          <p className="text-2xl font-bold text-blue-600">{total}€</p>
                        </div>
                      );
                    }
                    if (p1Known) {
                      return (
                        <div className="mt-1">
                          <p className="text-sm text-gray-600">{playerIsMember ? 'Membro do clube' : 'Não-Membro'}</p>
                          <p className={`text-2xl font-bold ${playerIsMember ? 'text-green-600' : 'text-blue-600'}`}>{p1Fee}€</p>
                        </div>
                      );
                    }
                    return (
                      <div className="space-y-1">
                        {memberPrice > 0 && (
                          <p className="text-sm text-blue-800">Membros: <span className="font-bold">{memberPrice}€{isTeam ? ' /jogador' : ''}</span></p>
                        )}
                        {nonMemberPrice > 0 && (
                          <p className="text-sm text-blue-800">Não-Membros: <span className="font-bold">{nonMemberPrice}€{isTeam ? ' /jogador' : ''}</span></p>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>

              {canPayOnline && canPayAtClub && (
                <div className="mt-4 border-t border-blue-200 pt-4">
                  <p className="text-sm font-medium text-blue-900 mb-3">Como pretende pagar?</p>
                  <div className="space-y-2">
                    <label className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-all ${
                      !payAtClubSelected ? 'border-blue-400 bg-blue-100' : 'border-gray-200 bg-white hover:border-blue-300'
                    }`}>
                      <input
                        type="radio"
                        name="payment_method"
                        checked={!payAtClubSelected}
                        onChange={() => setPayAtClubSelected(false)}
                        className="w-4 h-4 text-blue-600"
                      />
                      <div>
                        <p className="text-sm font-medium text-gray-900">Pagar online agora</p>
                        <p className="text-xs text-gray-500">Pagamento seguro via Stripe</p>
                      </div>
                    </label>
                    <label className={`flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-all ${
                      payAtClubSelected ? 'border-green-400 bg-green-50' : 'border-gray-200 bg-white hover:border-green-300'
                    }`}>
                      <input
                        type="radio"
                        name="payment_method"
                        checked={payAtClubSelected}
                        onChange={() => setPayAtClubSelected(true)}
                        className="w-4 h-4 text-green-600"
                      />
                      <div>
                        <p className="text-sm font-medium text-gray-900">Pagar no clube</p>
                        <p className="text-xs text-gray-500">Pague diretamente no clube antes do torneio</p>
                      </div>
                    </label>
                  </div>
                </div>
              )}

              {canPayOnline && !canPayAtClub && (
                <p className="text-xs text-blue-700 mt-2">Sera redirecionado para pagamento seguro via Stripe</p>
              )}

              {!canPayOnline && canPayAtClub && (
                <p className="text-xs text-green-700 mt-2">Pagamento será efetuado diretamente no clube</p>
              )}
            </div>
          )}

          <div className="border-t border-gray-200 pt-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-4">
              {isIndividualFormat() ? 'Os Seus Dados' : t.registration.player1Name}
            </h3>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">{t.registration.name} *</label>
                <input
                  type="text"
                  required
                  value={formData.player1Name}
                  onChange={(e) => setFormData({ ...formData, player1Name: e.target.value })}
                  className={`w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent ${(!!loggedInPlayer || !!existingAccount) ? 'bg-gray-50' : ''}`}
                  disabled={!!loggedInPlayer || !!existingAccount}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Email {!(loggedInPlayer || existingAccount) && '*'}</label>
                <input
                  type="email"
                  required={!(loggedInPlayer || existingAccount)}
                  value={formData.player1Email}
                  onChange={(e) => setFormData({ ...formData, player1Email: e.target.value })}
                  className={`w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent ${(!!loggedInPlayer || !!existingAccount) ? 'bg-gray-50' : ''}`}
                  placeholder="email@exemplo.com"
                  disabled={!!loggedInPlayer || !!existingAccount}
                />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">{t.registration.phone} *</label>
                <input
                  type="tel"
                  required
                  value={formData.player1Phone}
                  onChange={(e) => setFormData({ ...formData, player1Phone: e.target.value })}
                  className={`w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent ${(!!loggedInPlayer || !!existingAccount) ? 'bg-gray-50' : ''}`}
                  placeholder="+351 912 345 678"
                  disabled={!!loggedInPlayer || !!existingAccount}
                />
                {!(loggedInPlayer || existingAccount) && (
                  <p className="text-xs text-gray-500 mt-1">{t.registration.phoneWithCountryCodeHint}</p>
                )}
              </div>

              {(existingAccount || loggedInPlayer) && (
                <div className="bg-green-50 border border-green-200 rounded-lg p-3 flex items-center gap-2">
                  <CheckCircle className="w-5 h-5 text-green-600 flex-shrink-0" />
                  <p className="text-sm text-green-800">
                    Jogador encontrado no sistema — os dados não podem ser alterados
                  </p>
                </div>
              )}

              {(tournament as any).has_dinner_option && (
                <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
                  <label className="flex items-center gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formData.player1WantsDinner}
                      onChange={(e) => setFormData({ ...formData, player1WantsDinner: e.target.checked })}
                      className="w-5 h-5 text-amber-600 border-gray-300 rounded focus:ring-2 focus:ring-amber-500"
                    />
                    <div>
                      <p className="text-sm font-medium text-amber-900">🍽️ Quero jantar</p>
                      <p className="text-xs text-amber-700">Marque se pretende jantar no evento</p>
                    </div>
                  </label>
                </div>
              )}
            </div>
          </div>

          {!isIndividualFormat() && (
            <div className="border-t border-gray-200 pt-6">
              <h3 className="text-lg font-semibold text-gray-900 mb-4">{t.registration.player2Name}</h3>
              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">{t.registration.phone} *</label>
                  <div className="relative">
                    <input
                      type="tel"
                      required
                      value={formData.player2Phone}
                      onChange={(e) => {
                        setFormData({ ...formData, player2Phone: e.target.value });
                        setPartnerFound(false);
                      }}
                      onBlur={(e) => lookupPartnerByPhone(e.target.value)}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                      placeholder="+351 912 345 678"
                    />
                    {partnerLookupLoading && (
                      <div className="absolute right-3 top-1/2 -translate-y-1/2">
                        <div className="w-5 h-5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
                      </div>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 mt-1">
                    {t.registration.phoneWithCountryCodeHint}
                  </p>
                </div>

                {partnerFound && (
                  <div className="bg-green-50 border border-green-200 rounded-lg p-3 flex items-center gap-2">
                    <CheckCircle className="w-5 h-5 text-green-600 flex-shrink-0" />
                    <p className="text-sm text-green-800">
                      Jogador encontrado: <span className="font-semibold">{formData.player2Name}</span>
                    </p>
                  </div>
                )}

                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">{t.registration.name} *</label>
                  <input
                    type="text"
                    required
                    value={formData.player2Name}
                    onChange={(e) => setFormData({ ...formData, player2Name: e.target.value })}
                    className={`w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent ${partnerFound ? 'bg-gray-50' : ''}`}
                    disabled={partnerFound}
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-2">
                    Email {!partnerFound && '*'}
                  </label>
                  <input
                    type="email"
                    required={!partnerFound}
                    value={formData.player2Email}
                    onChange={(e) => setFormData({ ...formData, player2Email: e.target.value })}
                    className={`w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent ${partnerFound ? 'bg-gray-50' : ''}`}
                    placeholder="email@exemplo.com"
                    disabled={partnerFound}
                  />
                  {!partnerFound && (
                    <p className="text-xs text-gray-500 mt-1">
                      Obrigatorio para novos jogadores receberem as credenciais e instrucoes
                    </p>
                  )}
                </div>

                {(tournament as any).has_dinner_option && (
                  <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
                    <label className="flex items-center gap-3 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={formData.player2WantsDinner}
                        onChange={(e) => setFormData({ ...formData, player2WantsDinner: e.target.checked })}
                        className="w-5 h-5 text-amber-600 border-gray-300 rounded focus:ring-2 focus:ring-amber-500"
                      />
                      <div>
                        <p className="text-sm font-medium text-amber-900">🍽️ Quero jantar</p>
                        <p className="text-xs text-amber-700">Marque se o parceiro pretende jantar no evento</p>
                      </div>
                    </label>
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="flex gap-3 pt-4">
            <button
              type="button"
              onClick={() => {
                if (loggedInPlayer) {
                  onClose();
                } else {
                  setStep('check_account');
                  setExistingAccount(null);
                }
              }}
              className="flex-1 px-6 py-3 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors font-medium"
            >
              {t.button.cancel}
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex-1 px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading
                ? t.message.saving
                : getRegistrationFee() > 0
                  ? (canPayAtClub && (payAtClubSelected || !canPayOnline)
                      ? 'Inscrever (Pagar no Clube)'
                      : `Pagar ${getRegistrationFee()}€`)
                  : isClubTournamentFormat(tournament.format)
                    ? t.clubTournament.confirmSignup
                    : t.registration.submit
              }
            </button>
          </div>
        </form>
      )}
    </div>
  );

  // Mostrar página de torneio cancelado
  if (tournament.status === 'cancelled') {
    return (
      <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-red-50 flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-2xl shadow-xl p-8 text-center">
          {logoUrl && (
            <div className="mb-6">
              <img
                src={logoUrl}
                alt="Tournament Logo"
                className="h-20 mx-auto object-contain"
              />
            </div>
          )}
          <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-6">
            <svg className="w-8 h-8 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </div>
          <h1 className="text-2xl font-bold text-gray-900 mb-2">{tournament.name}</h1>
          <div className="inline-flex items-center px-4 py-2 bg-red-100 text-red-800 rounded-full font-semibold mb-4">
            <span className="w-2 h-2 bg-red-500 rounded-full mr-2"></span>
            TORNEIO CANCELADO
          </div>
          <p className="text-gray-600 mb-6">
            Este torneio foi cancelado e as inscrições estão encerradas.
          </p>
          <button
            onClick={onClose}
            className="px-6 py-3 bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 transition-colors font-medium"
          >
            {t.button.back}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-blue-50">
      <div className="max-w-6xl mx-auto px-4 py-12">
        <div className="text-center mb-12">
          {logoUrl && (
            <div className="mb-6">
              <img
                src={logoUrl}
                alt="Tournament Logo"
                className="h-24 mx-auto object-contain"
              />
            </div>
          )}
          <h1 className="text-4xl md:text-5xl font-bold text-gray-900 mb-4">{tournament.name}</h1>
          {tournament.description && (
            <div
              translate="no"
              className="notranslate text-lg text-gray-600 max-w-2xl mx-auto [&_b]:font-bold [&_strong]:font-bold [&_i]:italic [&_em]:italic [&_u]:underline [&_ul]:list-disc [&_ul]:pl-6 [&_ol]:list-decimal [&_ol]:pl-6 [&_li]:mb-1 [&_a]:text-blue-600 [&_a]:underline [&_br]:block [&_p]:mb-2"
              dangerouslySetInnerHTML={{ __html: tournament.description }}
            />
          )}
        </div>

        <div className="grid md:grid-cols-2 gap-8 mb-12">
          {renderTournamentInfo()}

          {step === 'check_account' && renderCheckAccountStep()}
          {step === 'login' && renderLoginStep()}
          {step === 'no_account' && renderNoAccountStep()}
          {step === 'register' && renderRegistrationForm()}
        </div>

        <div className="text-center">
          <button
            onClick={onClose}
            className="text-gray-600 hover:text-gray-900 transition-colors"
          >
            {t.button.back}
          </button>
        </div>
      </div>
    </div>
  );
}
