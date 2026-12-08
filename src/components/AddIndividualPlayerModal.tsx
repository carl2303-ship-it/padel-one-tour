import { useState, useEffect, useMemo } from 'react';
import { supabase, TournamentCategory } from '../lib/supabase';
import { useAuth } from '../lib/authContext';
import { Search, X } from 'lucide-react';
import { createClient } from '@supabase/supabase-js';
import { formatPlayerPickerLabel, isSameOrganizerPlayer } from '../lib/organizerPlayerSearch';
import { normalizePhone } from '../lib/phoneUtils';
import { recalculateSeedsByLevel } from '../lib/levelSeeding';
import { ensureOrganizerPlayerAccount, parseLevelInput } from '../lib/organizerPlayerAccount';
import PlayerLevelCategoryFields from './PlayerLevelCategoryFields';

const sendWelcomeEmail = async (
  playerEmail: string,
  tournamentName: string,
  categoryName?: string,
  extra?: { playerName?: string; phoneNumber?: string; showCredentials?: boolean }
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
          ...extra,
        }),
      }
    );

    if (!response.ok) {
      const error = await response.json();
      console.error('Failed to send welcome email:', error);
    }
  } catch (error) {
    console.error('Error sending welcome email:', error);
  }
};

type AddIndividualPlayerModalProps = {
  tournamentId: string;
  categoryId?: string | null;
  onClose: () => void;
  onSuccess: () => void;
};

type ExistingPlayer = {
  id: string;
  name: string;
  phone_number: string | null;
  email?: string | null;
  level?: number | null;
  player_account_id?: string | null;
  player_category?: string | null;
};

type PlayerInsert = {
  tournament_id: string;
  category_id: string;
  name: string;
  email?: string | null;
  phone_number?: string | null;
  seed: number | null;
  user_id: null;
  player_account_id?: string | null;
  wants_dinner: boolean;
};

function normalizePlayerName(name: string): string {
  return name.toLowerCase().trim().replace(/\s+/g, ' ');
}

type Tournament = {
  id: string;
  name: string;
  has_dinner_option?: boolean;
};

export default function AddIndividualPlayerModal({
  tournamentId,
  categoryId,
  onClose,
  onSuccess,
}: AddIndividualPlayerModalProps) {
  const { user } = useAuth();
  const [mode, setMode] = useState<'select' | 'new'>('select');
  const [selectedPlayerId, setSelectedPlayerId] = useState<string>('');
  const [existingPlayers, setExistingPlayers] = useState<ExistingPlayer[]>([]);
  const [categories, setCategories] = useState<TournamentCategory[]>([]);
  const [tournament, setTournament] = useState<Tournament | null>(null);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>(
    categoryId && categoryId !== 'no-category' ? categoryId : ''
  );
  const [formData, setFormData] = useState({
    name: '',
    email: '',
    phone: '',
    level: '',
    category: '',
  });
  const [seed, setSeed] = useState<number | ''>('');
  const [wantsDinner, setWantsDinner] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [searchTerm, setSearchTerm] = useState('');

  useEffect(() => {
    if (user) {
      fetchExistingPlayers();
    }
    fetchCategories();
    fetchTournament();
  }, [user]);

  const filteredPlayers = useMemo(() => {
    const term = searchTerm.trim().toLocaleLowerCase('pt');
    const matches = !term
      ? existingPlayers
      : existingPlayers.filter((player) =>
          player.name.toLocaleLowerCase('pt').includes(term)
        );
    const selected = existingPlayers.find((player) => player.id === selectedPlayerId);
    if (!selected || matches.some((player) => player.id === selected.id)) {
      return matches;
    }
    return [selected, ...matches];
  }, [existingPlayers, searchTerm, selectedPlayerId]);

  const fetchCategories = async () => {
    // Buscar todas as categorias do torneio
    const { data } = await supabase
      .from('tournament_categories')
      .select('*')
      .eq('tournament_id', tournamentId)
      .order('name');

    if (data) {
      // Filtrar apenas categorias com formatos individuais
      const individualCategories = data.filter(cat =>
        cat.format === 'round_robin' ||
        cat.format === 'individual_groups_knockout' ||
        cat.format === 'mixed_american'
      );
      setCategories(individualCategories);
    }
  };

  const fetchTournament = async () => {
    const { data } = await supabase
      .from('tournaments')
      .select('id, name, has_dinner_option')
      .eq('id', tournamentId)
      .single();

    if (data) {
      setTournament(data);
    }
  };

  const fetchExistingPlayers = async () => {
    if (!user?.id) return;

    const { data: userTournaments } = await supabase
      .from('tournaments')
      .select('id')
      .eq('user_id', user.id);

    const tournamentIds = userTournaments?.map(t => t.id) || [];

    const [playersResult, organizerResult, accountsResult] = await Promise.all([
      tournamentIds.length > 0
        ? supabase
            .from('players')
            .select('id, name, phone_number, email')
            .in('tournament_id', tournamentIds)
        : Promise.resolve({ data: [] as { id: string; name: string; phone_number: string | null; email: string | null }[] }),
      supabase
        .from('organizer_players')
        .select('name, email, phone_number')
        .eq('organizer_id', user.id),
      supabase
        .from('player_accounts')
        .select('id, name, email, phone_number, level, player_category'),
    ]);

    const accountsByPhone = new Map<string, {
      id: string;
      name: string;
      email: string | null;
      phone_number: string;
      level: number | null;
      player_category: string | null;
    }>();
    for (const acc of accountsResult.data || []) {
      const key = normalizePhone(acc.phone_number);
      if (key) {
        accountsByPhone.set(key, {
          ...acc,
          level: acc.level == null ? null : Number(acc.level),
          player_category: acc.player_category ?? null,
        });
      }
    }

    const playerMap = new Map<string, ExistingPlayer>();

    const addPlayer = (name: string, phone: string | null | undefined, email: string | null | undefined) => {
      if (!name?.trim()) return;

      const phoneKey = normalizePhone(phone);
      const normalizedName = normalizePlayerName(name);
      const account = phoneKey ? accountsByPhone.get(phoneKey) : undefined;
      const displayName = (account?.name || name).trim();
      const displayPhone = phoneKey || phone || null;
      const displayEmail = email || account?.email || null;
      const displayLevel = account?.level ?? null;

      if (!phoneKey) {
        const duplicateWithPhone = Array.from(playerMap.values()).find(
          (p) => p.phone_number && normalizePlayerName(p.name) === normalizedName
        );
        if (duplicateWithPhone) {
          if (account?.name) duplicateWithPhone.name = account.name;
          if (!duplicateWithPhone.email && displayEmail) duplicateWithPhone.email = displayEmail;
          if (duplicateWithPhone.level == null && displayLevel != null) duplicateWithPhone.level = displayLevel;
          return;
        }
      }

      const dedupeKey = phoneKey || `name:${normalizedName}`;

      const existing = playerMap.get(dedupeKey);
      if (existing) {
        if (account?.name) existing.name = account.name;
        if (!existing.email && displayEmail) existing.email = displayEmail;
        if (!existing.phone_number && displayPhone) existing.phone_number = displayPhone;
        if (existing.level == null && displayLevel != null) existing.level = displayLevel;
        return;
      }

      if (phoneKey) {
        const nameOnlyKey = `name:${normalizePlayerName(displayName)}`;
        if (playerMap.has(nameOnlyKey)) {
          playerMap.delete(nameOnlyKey);
        }
      }

      playerMap.set(dedupeKey, {
        id: dedupeKey,
        name: displayName,
        phone_number: displayPhone,
        email: displayEmail,
        level: displayLevel,
        player_account_id: account?.id ?? null,
        player_category: account?.player_category ?? null,
      });
    };

    for (const p of playersResult.data || []) {
      addPlayer(p.name, p.phone_number, p.email);
    }

    for (const op of organizerResult.data || []) {
      addPlayer(op.name, op.phone_number, op.email);
    }

    const uniquePlayers = Array.from(playerMap.values()).sort((a, b) =>
      a.name.localeCompare(b.name, 'pt')
    );

    setExistingPlayers(uniquePlayers);
    if (uniquePlayers.length === 0) {
      setMode('new');
    }
  };

  const getRegistrationConflict = async (candidate: {
    name: string;
    email?: string | null;
    phone_number?: string | null;
  }): Promise<string | null> => {
    const { data, error: lookupError } = await supabase
      .from('players')
      .select('name, email, phone_number, player_account_id')
      .eq('tournament_id', tournamentId)
      .eq('category_id', selectedCategoryId);

    if (lookupError) return lookupError.message;
    return (data || []).some(player => isSameOrganizerPlayer(candidate, player))
      ? 'Este jogador já está inscrito nesta categoria.'
      : null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    if (!selectedCategoryId) {
      setError('Please select a category');
      setLoading(false);
      return;
    }

    if (mode === 'select') {
      if (!selectedPlayerId) {
        setError('Please select a player');
        setLoading(false);
        return;
      }

      const selectedPlayer = existingPlayers.find(p => p.id === selectedPlayerId);
      if (!selectedPlayer) {
        setError('Player not found');
        setLoading(false);
        return;
      }

      // Organizer manual add: category eligibility intentionally bypassed (DB trigger overrides for tournament owner).

      const normalizedPhone = normalizePhone(selectedPlayer.phone_number) || null;
      const registrationConflict = await getRegistrationConflict({
        name: selectedPlayer.name,
        email: selectedPlayer.email,
        phone_number: normalizedPhone,
      });
      if (registrationConflict) {
        setError(registrationConflict);
        setLoading(false);
        return;
      }

      const insertData: PlayerInsert = {
        tournament_id: tournamentId,
        category_id: selectedCategoryId,
        name: selectedPlayer.name,
        email: selectedPlayer.email || null,
        phone_number: normalizedPhone,
        seed: seed === '' ? null : seed,
        user_id: null,
        player_account_id: selectedPlayer.player_account_id || null,
        wants_dinner: wantsDinner,
      };


      // Use a fresh client without auth headers for anonymous inserts
      const clientToUse = user
        ? supabase
        : createClient(
            import.meta.env.VITE_SUPABASE_URL,
            import.meta.env.VITE_SUPABASE_ANON_KEY,
            {
              auth: { persistSession: false }
            }
          );

      const { error: submitError } = await clientToUse.from('players').insert([insertData]);

      if (submitError) {
        console.error('[PLAYER INSERT ERROR - NEW]:', submitError);
        setError(submitError.message);
        setLoading(false);
      } else {
        await recalculateSeedsByLevel(tournamentId);
        onSuccess();
        onClose();
      }
    } else {
      if (!formData.name.trim()) {
        setError('Player name is required');
        setLoading(false);
        return;
      }

      if (!formData.email.trim()) {
        setError('Email is required');
        setLoading(false);
        return;
      }

      const newPlayerLevel = parseLevelInput(formData.level);
      if (!formData.category || newPlayerLevel == null) {
        setError('Indique a categoria (M1–M6 / F1–F6) e o nível (0.5–7.0) do jogador');
        setLoading(false);
        return;
      }

      const normalizedPhone = normalizePhone(formData.phone) || null;
      let linkedAccountId: string | null = null;

      if (formData.phone.trim()) {
        const { data: existingAccount } = await supabase
          .from('player_accounts')
          .select('id, name, player_category, level')
          .eq('phone_number', normalizedPhone)
          .maybeSingle();

        if (existingAccount && existingAccount.name?.toLowerCase() !== formData.name.trim().toLowerCase()) {
          setError(`Este número já está registado para "${existingAccount.name}". Use o modo "Select Existing" ou corrija o número.`);
          setLoading(false);
          return;
        }

        if (existingAccount) {
          linkedAccountId = existingAccount.id;
        }
      }

      // Organizer manual add: category eligibility intentionally bypassed (DB trigger overrides for tournament owner).

      const registrationConflict = await getRegistrationConflict({
        name: formData.name.trim(),
        email: formData.email.trim() || null,
        phone_number: normalizedPhone,
      });
      if (registrationConflict) {
        setError(registrationConflict);
        setLoading(false);
        return;
      }

      let showCredentials = true;
      try {
        const account = await ensureOrganizerPlayerAccount({
          tournamentId,
          name: formData.name,
          email: formData.email,
          phone: normalizedPhone || formData.phone,
          level: newPlayerLevel,
          playerCategory: formData.category,
        });
        linkedAccountId = account.accountId;
        showCredentials = account.showCredentials;
      } catch (accountError) {
        setError(accountError instanceof Error ? accountError.message : String(accountError));
        setLoading(false);
        return;
      }

      const insertData: PlayerInsert = {
        tournament_id: tournamentId,
        category_id: selectedCategoryId,
        name: formData.name.trim(),
        seed: seed === '' ? null : seed,
        user_id: null,
        player_account_id: linkedAccountId,
        wants_dinner: wantsDinner,
      };

      if (formData.email.trim()) {
        insertData.email = formData.email.trim();
      }
      if (normalizedPhone) insertData.phone_number = normalizedPhone;


      // Use a fresh client without auth headers for anonymous inserts
      const clientToUse = user
        ? supabase
        : createClient(
            import.meta.env.VITE_SUPABASE_URL,
            import.meta.env.VITE_SUPABASE_ANON_KEY,
            {
              auth: { persistSession: false }
            }
          );

      const { error: submitError } = await clientToUse.from('players').insert([insertData]);

      if (submitError) {
        console.error('[PLAYER INSERT ERROR - EXISTING]:', submitError);
        setError(submitError.message);
        setLoading(false);
      } else {
        if (formData.email.trim() && tournament) {
          const selectedCategory = categories.find(c => c.id === selectedCategoryId);
          await sendWelcomeEmail(
            formData.email.trim(),
            tournament.name,
            selectedCategory?.name,
            {
              playerName: formData.name.trim(),
              phoneNumber: normalizedPhone || undefined,
              showCredentials,
            }
          );
        }

        await recalculateSeedsByLevel(tournamentId);
        onSuccess();
        onClose();
      }
    }
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-xl max-w-md w-full">
        <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between rounded-t-xl">
          <h2 className="text-2xl font-bold text-gray-900">Add Player</h2>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
          >
            <X className="w-5 h-5 text-gray-500" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg">
              {error}
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Category *
            </label>
            <select
              value={selectedCategoryId}
              onChange={(e) => setSelectedCategoryId(e.target.value)}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              required
            >
              <option value="">Select a category...</option>
              {categories.map((category) => {
                return (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                );
              })}
            </select>
            {categories.length === 0 && (
              <p className="text-sm text-amber-600 mt-1">
                Nenhuma categoria individual encontrada. Crie primeiro uma categoria com formato individual (Round Robin, Individual Groups + Knockout, Crossed Playoffs ou Mixed Gender).
              </p>
            )}
          </div>

          {existingPlayers.length > 0 && (
            <div className="flex gap-2 mb-4">
              <button
                type="button"
                onClick={() => setMode('select')}
                className={`flex-1 px-4 py-2 rounded-lg font-medium transition-colors ${
                  mode === 'select'
                    ? 'bg-blue-600 text-white'
                    : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                }`}
              >
                Select Existing
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('new');
                  setSearchTerm('');
                }}
                className={`flex-1 px-4 py-2 rounded-lg font-medium transition-colors ${
                  mode === 'new'
                    ? 'bg-blue-600 text-white'
                    : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                }`}
              >
                Create New
              </button>
            </div>
          )}

          {mode === 'select' ? (
            <div className="space-y-2">
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Select Player *
              </label>
              <div className="relative">
                <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-gray-400" />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  className="w-full pl-10 pr-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  placeholder="Pesquisar por nome..."
                  autoComplete="off"
                />
              </div>
              {searchTerm.trim() && (
                <p className="text-xs text-gray-500">
                  {filteredPlayers.length} jogador{filteredPlayers.length === 1 ? '' : 'es'}
                </p>
              )}
              <select
                value={selectedPlayerId}
                onChange={(e) => setSelectedPlayerId(e.target.value)}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                required
              >
                <option value="">Choose a player...</option>
                {filteredPlayers.map((player) => (
                  <option key={player.id} value={player.id}>
                    {formatPlayerPickerLabel(player, { includePhone: !!player.phone_number })}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Player Name *
                </label>
                <input
                  type="text"
                  required
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  placeholder="John Doe"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Email *
                </label>
                <input
                  type="email"
                  required
                  value={formData.email}
                  onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  placeholder="john@example.com"
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Phone *
                </label>
                <input
                  type="tel"
                  required
                  value={formData.phone}
                  onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  placeholder="+351 912 345 678"
                />
              </div>

              <PlayerLevelCategoryFields
                level={formData.level}
                category={formData.category}
                onChange={(next) => setFormData({ ...formData, ...next })}
              />
              <p className="text-xs text-gray-500">
                É criada a conta Padel1 Player (password Player + 4 últimos dígitos do telemóvel + !) e enviado o email de acesso. Se já existir conta, é usada a existente.
              </p>
            </>
          )}

          {tournament?.has_dinner_option && (
            <label className="flex items-center gap-3 cursor-pointer py-1">
              <input
                type="checkbox"
                checked={wantsDinner}
                onChange={(e) => setWantsDinner(e.target.checked)}
                className="w-4 h-4 text-amber-600 border-gray-300 rounded focus:ring-amber-500"
              />
              <span className="text-sm text-gray-700">🍽️ Quero jantar</span>
            </label>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              Seed (opcional)
            </label>
            <input
              type="number"
              min="1"
              max="120"
              value={seed}
              onChange={(e) => setSeed(e.target.value === '' ? '' : parseInt(e.target.value))}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              placeholder="1-120"
            />
            <p className="text-sm text-gray-500 mt-1">
              Cabeca de serie para posicionamento no quadro
            </p>
          </div>

          <div className="flex gap-3 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 px-6 py-3 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors font-medium"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading || categories.length === 0}
              className="flex-1 px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? 'Adding...' : 'Add Player'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
