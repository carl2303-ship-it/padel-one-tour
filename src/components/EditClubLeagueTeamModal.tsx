import React, { useEffect, useRef, useState } from 'react';
import { X, Save, Crown, Plus, Trash2, Loader2, Search } from 'lucide-react';
import { supabase } from '../lib/supabase';
import type { ClubLeaguePlayer, ClubLeagueTeam } from '../lib/supabase';
import { normalizePhone, normalizePhoneKey } from '../lib/phoneUtils';
import { HOME_WEEKDAY_OPTIONS, normalizeHomeTime, parseEuTime } from '../lib/clubLeagueScheduler';

type PlayerAccount = {
  id: string;
  name: string;
  email: string | null;
  phone_number: string | null;
};

type PlayerRow = {
  id: string | null; // null = new player
  name: string;
  phone: string;
  fpp: string;
  isCaptain: boolean;
  playerAccountId: string | null;
};

type TeamWithPlayers = ClubLeagueTeam & { club_league_players?: ClubLeaguePlayer[] };

type Props = {
  team: TeamWithPlayers;
  variant?: 'league' | 'tournament';
  maxPlayers?: number;
  onClose: () => void;
  onSuccess: () => void;
};

const emptyPlayer = (captain = false): PlayerRow => ({
  id: null,
  name: '',
  phone: '',
  fpp: '',
  isCaptain: captain,
  playerAccountId: null,
});

export default function EditClubLeagueTeamModal({
  team,
  variant = 'league',
  maxPlayers,
  onClose,
  onSuccess,
}: Props) {
  const isTournament = variant === 'tournament';
  const [teamName, setTeamName] = useState(team.name);
  const [homeWeekday, setHomeWeekday] = useState<number | ''>(
    team.home_weekday != null ? team.home_weekday : ''
  );
  const [homeTime, setHomeTime] = useState(
    normalizeHomeTime(team.home_time) || '20:00'
  );
  const [players, setPlayers] = useState<PlayerRow[]>(() => {
    const roster = [...(team.club_league_players || [])].sort((a, b) => a.player_order - b.player_order);
    if (roster.length === 0) {
      return isTournament ? [] : [emptyPlayer(true)];
    }
    return roster.map(p => ({
      id: p.id,
      name: p.name,
      phone: p.phone_number || '',
      fpp: String(p.fpp_points ?? ''),
      isCaptain: p.is_captain,
      playerAccountId: p.player_account_id,
    }));
  });
  const [removedIds, setRemovedIds] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [allAccounts, setAllAccounts] = useState<PlayerAccount[]>([]);
  const [searchQuery, setSearchQuery] = useState<Record<number, string>>({});
  const [activeSearch, setActiveSearch] = useState<number | null>(null);
  const searchRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    supabase
      .from('player_accounts')
      .select('id, name, email, phone_number')
      .order('name')
      .then(({ data }) => { if (data) setAllAccounts(data); });
  }, []);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (activeSearch !== null) {
        const ref = searchRefs.current[activeSearch];
        if (ref && !ref.contains(e.target as Node)) setActiveSearch(null);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [activeSearch]);

  const getFilteredAccounts = (index: number) => {
    const query = (searchQuery[index] || '').toLowerCase().trim();
    if (!query) return allAccounts.slice(0, 20);
    return allAccounts.filter(a =>
      a.name.toLowerCase().includes(query) ||
      (a.phone_number && a.phone_number.includes(query))
    ).slice(0, 15);
  };

  const selectAccount = (index: number, account: PlayerAccount) => {
    setPlayers(prev => {
      const updated = [...prev];
      updated[index] = {
        ...updated[index],
        name: account.name,
        phone: account.phone_number || '',
        playerAccountId: account.id,
      };
      return updated;
    });
    setActiveSearch(null);
    setSearchQuery(prev => {
      const next = { ...prev };
      delete next[index];
      return next;
    });
  };

  const updatePlayer = (index: number, field: keyof PlayerRow, value: string | boolean) => {
    setPlayers(prev => {
      const updated = [...prev];
      updated[index] = { ...updated[index], [field]: value as never };
      if (field === 'isCaptain' && value === true) {
        updated.forEach((p, i) => { if (i !== index) p.isCaptain = false; });
      }
      return updated;
    });
  };

  const addPlayer = () => setPlayers(prev => [...prev, emptyPlayer()]);

  const removePlayer = (index: number) => {
    setPlayers(prev => {
      if (prev.length <= 1) return prev;
      const target = prev[index];
      if (target?.id) setRemovedIds(ids => [...ids, target.id!]);
      const updated = prev.filter((_, i) => i !== index);
      if (!updated.some(p => p.isCaptain) && updated[0]) updated[0].isCaptain = true;
      return updated;
    });
  };

  const handleSubmit = async () => {
    setError('');
    if (!teamName.trim()) { setError('Introduza o nome do clube/equipa'); return; }

    if (isTournament) {
      setLoading(true);
      try {
        const { error: teamError } = await supabase
          .from('club_league_teams')
          .update({
            name: teamName.trim(),
            updated_at: new Date().toISOString(),
          })
          .eq('id', team.id);
        if (teamError) throw teamError;

        const roster = players.filter(p => p.id);
        const captain = roster.find(p => p.isCaptain);
        await supabase
          .from('club_league_teams')
          .update({ captain_player_id: null })
          .eq('id', team.id);

        for (const p of roster) {
          const { error: upError } = await supabase
            .from('club_league_players')
            .update({ is_captain: !!captain && p.id === captain.id })
            .eq('id', p.id!);
          if (upError) throw upError;
        }

        if (captain?.id) {
          await supabase
            .from('club_league_teams')
            .update({ captain_player_id: captain.id })
            .eq('id', team.id);
        }

        onSuccess();
      } catch (err: unknown) {
        const msg =
          err && typeof err === 'object' && 'message' in err
            ? String((err as { message: string }).message)
            : err instanceof Error
              ? err.message
              : 'Erro ao guardar equipa';
        setError(msg);
      } finally {
        setLoading(false);
      }
      return;
    }

    if (!homeWeekday) { setError('Escolha o dia da semana dos jogos em casa'); return; }
    const homeTimeParsed = parseEuTime(homeTime);
    if (!homeTimeParsed) { setError('Hora dos jogos em casa inválida (usa HH:mm, ex: 20:00)'); return; }
    if (players.length < 1) { setError('É preciso pelo menos o capitão'); return; }

    for (let i = 0; i < players.length; i++) {
      if (!players[i].name.trim()) { setError(`Nome em falta no jogador ${i + 1}`); return; }
      if (!players[i].phone.trim()) { setError(`Telefone em falta no jogador ${i + 1}`); return; }
      const fpp = Number(players[i].fpp);
      if (players[i].fpp === '' || Number.isNaN(fpp) || fpp < 0) {
        setError(`Pontos FPP inválidos no jogador ${i + 1}`);
        return;
      }
    }
    if (!players.some(p => p.isCaptain)) { setError('Selecione um capitão'); return; }
    if (isTournament && maxPlayers && players.length > maxPlayers) {
      setError(`Máximo ${maxPlayers} jogadores por equipa`);
      return;
    }

    const phones = players.map(p => normalizePhone(p.phone));
    if (new Set(phones).size !== phones.length) {
      setError('Cada jogador deve ter um telefone diferente');
      return;
    }

    setLoading(true);
    try {
      const { error: teamError } = await supabase
        .from('club_league_teams')
        .update({
          name: teamName.trim(),
          home_weekday: homeWeekday,
          home_time: homeTimeParsed,
          updated_at: new Date().toISOString(),
        })
        .eq('id', team.id);
      if (teamError) throw teamError;

      // Clear captain FK before deleting players who might be captain
      await supabase
        .from('club_league_teams')
        .update({ captain_player_id: null })
        .eq('id', team.id);

      if (removedIds.length > 0) {
        const { error: delError } = await supabase
          .from('club_league_players')
          .delete()
          .in('id', removedIds);
        if (delError) throw delError;
      }

      let captainId: string | null = null;

      for (let i = 0; i < players.length; i++) {
        const p = players[i];
        const phone = normalizePhone(p.phone) || p.phone.trim();
        let playerAccountId = p.playerAccountId;
        if (!playerAccountId && phone) {
          const { data: byExact } = await supabase
            .from('player_accounts')
            .select('id')
            .eq('phone_number', phone)
            .maybeSingle();
          if (byExact) {
            playerAccountId = byExact.id;
          } else {
            const key = normalizePhoneKey(phone);
            if (key.length >= 9) {
              const { data: byKey } = await supabase
                .from('player_accounts')
                .select('id')
                .ilike('phone_number', `%${key}`)
                .limit(1)
                .maybeSingle();
              if (byKey) playerAccountId = byKey.id;
            }
          }
        }

        if (p.id) {
          const { error: upError } = await supabase
            .from('club_league_players')
            .update({
              name: p.name.trim(),
              phone_number: phone,
              email: null,
              fpp_points: Number(p.fpp),
              is_captain: p.isCaptain,
              player_order: i + 1,
              player_account_id: playerAccountId,
            })
            .eq('id', p.id);
          if (upError) throw upError;
          if (p.isCaptain) captainId = p.id;
        } else {
          const { data: inserted, error: insError } = await supabase
            .from('club_league_players')
            .insert({
              team_id: team.id,
              player_account_id: playerAccountId,
              name: p.name.trim(),
              email: null,
              phone_number: phone,
              fpp_points: Number(p.fpp),
              is_captain: p.isCaptain,
              player_order: i + 1,
            })
            .select('id')
            .single();
          if (insError) throw insError;
          if (p.isCaptain && inserted) captainId = inserted.id;
        }
      }

      if (captainId) {
        await supabase
          .from('club_league_teams')
          .update({ captain_player_id: captainId })
          .eq('id', team.id);
      }

      onSuccess();
    } catch (err: unknown) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: string }).message)
          : err instanceof Error
            ? err.message
            : 'Erro ao guardar equipa';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b sticky top-0 bg-white z-10">
          <h2 className="text-lg font-semibold">
            {isTournament ? 'Editar equipa — Torneio Clubes' : 'Editar clube — Liga de Clubes'}
          </h2>
          <button type="button" onClick={onClose} className="p-1 hover:bg-gray-100 rounded">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {error && (
            <div className="bg-red-50 text-red-700 text-sm px-3 py-2 rounded">{error}</div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-sm font-medium mb-1">
                {isTournament ? 'Nome da equipa' : 'Nome do clube'}
              </label>
              <input
                value={teamName}
                onChange={e => setTeamName(e.target.value)}
                className="w-full border rounded-lg px-3 py-2"
              />
            </div>
            {!isTournament && (
            <>
            <div>
              <label className="block text-sm font-medium mb-1">Dia dos jogos em casa *</label>
              <select
                value={homeWeekday === '' ? '' : String(homeWeekday)}
                onChange={e => setHomeWeekday(e.target.value ? Number(e.target.value) : '')}
                className="w-full border rounded-lg px-3 py-2"
              >
                <option value="">Escolher dia…</option>
                {HOME_WEEKDAY_OPTIONS.map(o => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium mb-1">Hora em casa * (24h)</label>
              <input
                type="text"
                inputMode="numeric"
                placeholder="20:00"
                value={homeTime}
                onChange={e => setHomeTime(e.target.value)}
                onBlur={e => {
                  const parsed = parseEuTime(e.target.value);
                  if (parsed) setHomeTime(parsed);
                }}
                className="w-full border rounded-lg px-3 py-2 font-mono"
              />
            </div>
            </>
            )}
          </div>

          {isTournament ? (
            <div className="space-y-3">
              <div>
                <h3 className="font-medium">Capitão</h3>
                <p className="text-sm text-gray-600 leading-relaxed">
                  Depois das inscrições, escolhe o jogador que vai nomear as duplas de cada jornada. Para adicionar ou retirar jogadores, usa os botões no cartão da equipa.
                </p>
              </div>
              {players.filter(p => p.id).length === 0 ? (
                <p className="text-sm text-gray-500">Ainda não há jogadores inscritos nesta equipa.</p>
              ) : (
                <div className="space-y-2">
                  {players.filter(p => p.id).map(p => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => updatePlayer(players.findIndex(row => row.id === p.id), 'isCaptain', true)}
                      className={`w-full text-left border rounded-lg px-3 py-3 flex items-center justify-between ${
                        p.isCaptain ? 'border-amber-400 bg-amber-50' : 'border-gray-200'
                      }`}
                    >
                      <span className="text-base font-medium text-gray-900">{p.name}</span>
                      <span className={`text-sm ${p.isCaptain ? 'text-amber-800 font-semibold' : 'text-gray-500'}`}>
                        {p.isCaptain ? 'Capitão' : 'Definir capitão'}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
          <div>
            <div className="flex items-center justify-between mb-2">
              <div>
                <h3 className="font-medium">Plantel — telefone + FPP</h3>
                <p className="text-xs text-gray-500">
                  {players.length < 6
                    ? `${players.length}/6 — faltam ${6 - players.length} para poder submeter lineups`
                    : `${players.length} jogadores — plantel pronto para lineups`}
                </p>
              </div>
              <button
                type="button"
                onClick={addPlayer}
                className="text-sm flex items-center gap-1 text-emerald-700 hover:underline"
              >
                <Plus className="w-4 h-4" /> Jogador
              </button>
            </div>

            <div className="space-y-3">
              {players.map((p, index) => (
                <div key={p.id || `new-${index}`} className="border rounded-lg p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">
                      Jogador {index + 1}
                      {!p.id && <span className="ml-2 text-xs text-emerald-600">novo</span>}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => updatePlayer(index, 'isCaptain', true)}
                        className={`flex items-center gap-1 text-xs px-2 py-1 rounded ${
                          p.isCaptain ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-600'
                        }`}
                      >
                        <Crown className="w-3 h-3" /> Capitão
                      </button>
                      {players.length > 1 && (
                        <button type="button" onClick={() => removePlayer(index)} className="text-red-500 p-1">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="relative" ref={el => { searchRefs.current[index] = el; }}>
                    <div className="flex items-center gap-1 border rounded-lg px-2">
                      <Search className="w-4 h-4 text-gray-400" />
                      <input
                        value={activeSearch === index ? (searchQuery[index] ?? p.name) : p.name}
                        onFocus={() => {
                          setActiveSearch(index);
                          setSearchQuery(prev => ({ ...prev, [index]: prev[index] ?? p.name }));
                        }}
                        onChange={e => {
                          setSearchQuery(prev => ({ ...prev, [index]: e.target.value }));
                          updatePlayer(index, 'name', e.target.value);
                          setActiveSearch(index);
                        }}
                        placeholder="Pesquisar ou escrever nome"
                        className="flex-1 py-2 outline-none text-sm"
                      />
                    </div>
                    {activeSearch === index && (
                      <div className="absolute z-10 mt-1 w-full bg-white border rounded-lg shadow max-h-40 overflow-y-auto">
                        {getFilteredAccounts(index).map(a => (
                          <button
                            key={a.id}
                            type="button"
                            className="w-full text-left px-3 py-2 text-sm hover:bg-gray-50"
                            onClick={() => selectAccount(index, a)}
                          >
                            {a.name} {a.phone_number ? `· ${a.phone_number}` : ''}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      value={p.phone}
                      onChange={e => updatePlayer(index, 'phone', e.target.value)}
                      placeholder="Telefone *"
                      className="border rounded-lg px-3 py-2 text-sm"
                    />
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={p.fpp}
                      onChange={e => updatePlayer(index, 'fpp', e.target.value)}
                      placeholder="Pontos FPP *"
                      className="border rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
          )}
        </div>

        <div className="flex justify-end gap-2 p-4 border-t sticky bottom-0 bg-white">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg border">
            Cancelar
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={handleSubmit}
            className="px-4 py-2 rounded-lg bg-emerald-600 text-white flex items-center gap-2 disabled:opacity-50"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Guardar
          </button>
        </div>
      </div>
    </div>
  );
}
