import { useState, useEffect } from 'react';
import { supabase, TournamentCategory, CategoryScheduleEntry } from '../lib/supabase';
import { fetchActiveClubCourts } from '../lib/clubCourts';
import { useI18n } from '../lib/i18nContext';
import KnockoutPhaseDurationFields from './KnockoutPhaseDurationFields';
import { X, Plus, Trash2, Edit2, Calendar, Clock } from 'lucide-react';

type ManageCategoriesModalProps = {
  tournamentId: string;
  onClose: () => void;
  onCategoriesUpdated: () => void;
};

export default function ManageCategoriesModal({ tournamentId, onClose, onCategoriesUpdated }: ManageCategoriesModalProps) {
  const { t } = useI18n();
  const [categories, setCategories] = useState<TournamentCategory[]>([]);
  const [loading, setLoading] = useState(false);
  const [editingCategory, setEditingCategory] = useState<TournamentCategory | null>(null);
  const [clubCourts, setClubCourts] = useState<Array<{ id: string; name: string; type: string }>>([]);
  const [tournamentDates, setTournamentDates] = useState<{ start_date: string; end_date: string }>({ start_date: '', end_date: '' });
  const [newCategory, setNewCategory] = useState({
    name: '',
    number_of_groups: 0,
    max_teams: 16,
    knockout_stage: 'quarterfinals' as 'none' | 'round_of_16' | 'quarterfinals' | 'semifinals' | 'final',
    qualified_per_group: 2,
    swiss_rounds: 5,
    court_names: [] as string[],
    category_schedule: [] as CategoryScheduleEntry[],
    match_duration_minutes: null as number | null,
    knockout_match_duration_minutes: null as number | null,
    knockout_round_durations: null as TournamentCategory['knockout_round_durations'],
    has_cuadro_b: false,
    has_third_place_match: true,
    accepted_levels: [] as string[],
    min_level: null as number | null,
    max_level: null as number | null
  });

  const ALL_PLAYER_LEVELS = ['M6', 'M5', 'M4', 'M3', 'M2', 'M1', 'F6', 'F5', 'F4', 'F3', 'F2', 'F1'];

  const [tournamentFormat, setTournamentFormat] = useState<string>('groups_knockout');
  const [tournamentRoundRobinType, setTournamentRoundRobinType] = useState<string | null>(null);
  const [tournamentSwissRounds, setTournamentSwissRounds] = useState<number>(5);

  const reconcileCourtNames = (saved: string[] | null | undefined, courts: Array<{ name: string }>) => {
    const clubNames = courts.map(court => court.name);
    if (clubNames.length === 0) return saved || [];
    const matched = (saved || []).filter(name => clubNames.includes(name));
    if (matched.length > 0) return matched;
    if (saved && saved.length > 0) return [...clubNames];
    return [];
  };

  const individualFormats = ['individual_groups_knockout', 'mixed_american'];
  const isGroupsFormat = (fmt: string) => ['groups_knockout', 'individual_groups_knockout', 'super_teams', 'crossed_playoffs_teams', 'mixed_american'].includes(fmt);
  const isSwissFormat = (fmt: string) => fmt === 'swiss_teams';
  const isIndividualFormat = (fmt: string, rrType: string | null) =>
    individualFormats.includes(fmt) || (fmt === 'round_robin' && rrType === 'individual');

  useEffect(() => {
    loadCategories();
    fetchClubCourts();
    fetchTournamentType();
  }, [tournamentId]);

  useEffect(() => {
    if (clubCourts.length === 0) return;
    setCategories(prev => {
      let changed = false;
      const next = prev.map(category => {
        const court_names = reconcileCourtNames(category.court_names, clubCourts);
        const same = court_names.length === (category.court_names || []).length
          && court_names.every((name, index) => name === category.court_names?.[index]);
        if (!same) changed = true;
        return same ? category : { ...category, court_names };
      });
      return changed ? next : prev;
    });
    setEditingCategory(prev => {
      if (!prev) return prev;
      const court_names = reconcileCourtNames(prev.court_names, clubCourts);
      const same = court_names.length === (prev.court_names || []).length
        && court_names.every((name, index) => name === prev.court_names?.[index]);
      return same ? prev : { ...prev, court_names };
    });
  }, [clubCourts]);

  const fetchTournamentType = async () => {
    const { data } = await supabase
      .from('tournaments')
      .select('format, round_robin_type, start_date, end_date, swiss_rounds')
      .eq('id', tournamentId)
      .single();
    if (data) {
      setTournamentFormat((data as any).format || 'groups_knockout');
      setTournamentRoundRobinType((data as any).round_robin_type);
      setTournamentSwissRounds(
        Math.min(9, Math.max(3, Number((data as any).swiss_rounds) || 5))
      );
      setTournamentDates({
        start_date: (data as any).start_date || '',
        end_date: (data as any).end_date || ''
      });
    }
  };

  // Helper to get all dates between start and end
  const getTournamentDateRange = (): string[] => {
    if (!tournamentDates.start_date || !tournamentDates.end_date) return [];
    const dates: string[] = [];
    const start = new Date(tournamentDates.start_date);
    const end = new Date(tournamentDates.end_date);
    const current = new Date(start);
    while (current <= end) {
      dates.push(current.toISOString().split('T')[0]);
      current.setDate(current.getDate() + 1);
    }
    return dates;
  };

  const formatDateLabel = (dateStr: string): string => {
    const date = new Date(dateStr + 'T00:00:00');
    const dayNames = ['Domingo', 'Segunda', 'Terça', 'Quarta', 'Quinta', 'Sexta', 'Sábado'];
    const day = date.getDate().toString().padStart(2, '0');
    const month = (date.getMonth() + 1).toString().padStart(2, '0');
    return `${dayNames[date.getDay()]} ${day}/${month}`;
  };

  const fetchClubCourts = async () => {
    const { data: tournament } = await supabase
      .from('tournaments')
      .select('club_id')
      .eq('id', tournamentId)
      .single();

    if (!tournament?.club_id) {
      setClubCourts([]);
      return;
    }

    const courts = await fetchActiveClubCourts(tournament.club_id);
    setClubCourts(courts.map(({ id, name, type }) => ({ id, name, type })));
  };

  const loadCategories = async () => {
    const { data, error } = await supabase
      .from('tournament_categories')
      .select('*')
      .eq('tournament_id', tournamentId)
      .order('name');

    if (error) {
      console.error('Error loading categories:', error);
      return;
    }

    setCategories((data || []).map(category => ({
      ...category,
      court_names: reconcileCourtNames(category.court_names, clubCourts),
    })));
  };

  const handleAddCategory = async () => {
    if (!newCategory.name.trim()) {
      alert('Please enter a category name');
      return;
    }

    setLoading(true);

    try {
      const hasGroups = isGroupsFormat(tournamentFormat);
      const baseData: Record<string, any> = {
        tournament_id: tournamentId,
        name: newCategory.name,
        format: tournamentFormat,
        number_of_groups: hasGroups ? Math.max(1, Number(newCategory.number_of_groups) || 1) : 0,
        max_teams: newCategory.max_teams,
        knockout_stage: hasGroups ? newCategory.knockout_stage : null,
        qualified_per_group:
          hasGroups && newCategory.knockout_stage !== 'none' ? newCategory.qualified_per_group : null,
        swiss_rounds: isSwissFormat(tournamentFormat)
          ? Math.min(9, Math.max(3, newCategory.swiss_rounds || tournamentSwissRounds || 5))
          : null,
        court_names: newCategory.court_names.length > 0 ? newCategory.court_names : null,
        category_schedule: newCategory.category_schedule.length > 0 ? newCategory.category_schedule : null,
        match_duration_minutes: newCategory.match_duration_minutes || null,
        knockout_match_duration_minutes: newCategory.knockout_match_duration_minutes || null,
        knockout_round_durations: newCategory.knockout_round_durations || null,
        has_cuadro_b: newCategory.has_cuadro_b,
        has_third_place_match: newCategory.has_third_place_match,
        accepted_levels: newCategory.accepted_levels.length > 0 ? newCategory.accepted_levels : null,
        min_level: newCategory.min_level,
        max_level: newCategory.max_level,
        ...(tournamentFormat === 'club_league' ? { game_format: '2sets_stb' } : {}),
        ...(tournamentFormat === 'club_tournament' ? { game_format: '1set' } : {}),
      };
      let { error } = await supabase.from('tournament_categories').insert(baseData);
      if (error?.code === 'PGRST204' && error.message?.includes('has_third_place_match')) {
        delete baseData.has_third_place_match;
        ({ error } = await supabase.from('tournament_categories').insert(baseData));
      }
      if (error) throw error;

      setNewCategory({
        name: '',
        number_of_groups: 0,
        max_teams: 16,
        knockout_stage: 'quarterfinals',
        qualified_per_group: 2,
        swiss_rounds: tournamentSwissRounds || 5,
        court_names: [],
        category_schedule: [],
        match_duration_minutes: null,
        knockout_match_duration_minutes: null,
        knockout_round_durations: null,
        has_cuadro_b: false,
        has_third_place_match: true,
        accepted_levels: [],
        min_level: null,
        max_level: null
      });

      await loadCategories();
      onCategoriesUpdated();
    } catch (error) {
      console.error('Error adding category:', error);
      alert('Failed to add category');
    } finally {
      setLoading(false);
    }
  };

  const clearCategoryDrawData = async (categoryId: string) => {
    const [{ error: matchesError }, { error: teamsError }, { error: playersError }] = await Promise.all([
      supabase.from('matches').delete().eq('tournament_id', tournamentId).eq('category_id', categoryId),
      supabase.from('teams').update({ group_name: null }).eq('tournament_id', tournamentId).eq('category_id', categoryId),
      supabase.from('players').update({ group_name: null }).eq('tournament_id', tournamentId).eq('category_id', categoryId),
    ]);
    if (matchesError) throw matchesError;
    if (teamsError) throw teamsError;
    if (playersError) throw playersError;
  };

  const handleUpdateCategory = async () => {
    if (!editingCategory) return;

    const previous = categories.find((c) => c.id === editingCategory.id);
    const hasGroups = isGroupsFormat(tournamentFormat);
    const nextGroups = hasGroups ? Math.max(1, Number(editingCategory.number_of_groups) || 1) : 0;
    const nextKnockout = hasGroups ? (editingCategory.knockout_stage || 'quarterfinals') : null;
    const structureChanged =
      !!previous &&
      hasGroups &&
      (Number(previous.number_of_groups || 0) !== nextGroups ||
        (previous.knockout_stage || 'quarterfinals') !== nextKnockout);

    if (structureChanged) {
      const [{ count: matchCount }, { count: teamGroupCount }, { count: playerGroupCount }] = await Promise.all([
        supabase
          .from('matches')
          .select('id', { count: 'exact', head: true })
          .eq('tournament_id', tournamentId)
          .eq('category_id', editingCategory.id),
        supabase
          .from('teams')
          .select('id', { count: 'exact', head: true })
          .eq('tournament_id', tournamentId)
          .eq('category_id', editingCategory.id)
          .not('group_name', 'is', null),
        supabase
          .from('players')
          .select('id', { count: 'exact', head: true })
          .eq('tournament_id', tournamentId)
          .eq('category_id', editingCategory.id)
          .not('group_name', 'is', null),
      ]);

      const hasDrawData = (matchCount || 0) > 0 || (teamGroupCount || 0) > 0 || (playerGroupCount || 0) > 0;
      if (hasDrawData) {
        const ok = confirm(
          'Já existe sorteio/jogos nesta categoria. Ao alterar o número de grupos ou a fase eliminatória, os jogos e as atribuições de grupo desta categoria serão limpos. Depois é preciso voltar a sortear. Continuar?'
        );
        if (!ok) return;
      }
    }

    setLoading(true);

    try {
      const updateData: Record<string, any> = {
        name: editingCategory.name,
        format: tournamentFormat,
        number_of_groups: nextGroups,
        max_teams: editingCategory.max_teams,
        knockout_stage: nextKnockout,
        qualified_per_group: hasGroups && nextKnockout !== 'none' ? (editingCategory.qualified_per_group || 2) : null,
        swiss_rounds: isSwissFormat(tournamentFormat)
          ? Math.min(9, Math.max(3, Number((editingCategory as any).swiss_rounds) || tournamentSwissRounds || 5))
          : null,
        court_names: editingCategory.court_names && editingCategory.court_names.length > 0 ? editingCategory.court_names : null,
        category_schedule: editingCategory.category_schedule && editingCategory.category_schedule.length > 0 ? editingCategory.category_schedule : null,
        match_duration_minutes: editingCategory.match_duration_minutes || null,
        knockout_match_duration_minutes: editingCategory.knockout_match_duration_minutes || null,
        knockout_round_durations: editingCategory.knockout_round_durations || null,
        has_cuadro_b: editingCategory.has_cuadro_b === true,
        has_third_place_match: (editingCategory as any).has_third_place_match ?? true,
        accepted_levels: editingCategory.accepted_levels && editingCategory.accepted_levels.length > 0 ? editingCategory.accepted_levels : null,
        min_level: editingCategory.min_level ?? null,
        max_level: editingCategory.max_level ?? null
      };
      let { error } = await supabase.from('tournament_categories').update(updateData).eq('id', editingCategory.id);
      if (error?.code === 'PGRST204' && error.message?.includes('has_third_place_match')) {
        delete updateData.has_third_place_match;
        ({ error } = await supabase.from('tournament_categories').update(updateData).eq('id', editingCategory.id));
      }
      if (error) throw error;

      if (structureChanged) {
        await clearCategoryDrawData(editingCategory.id);
      } else {
        const wantsThirdPlace = (editingCategory as any).has_third_place_match ?? true;
        if (!wantsThirdPlace) {
          // Remover residual de classificação / pequena final quando a config a desactiva
          await supabase
            .from('matches')
            .delete()
            .eq('tournament_id', tournamentId)
            .eq('category_id', editingCategory.id)
            .in('round', [
              '3rd_place',
              'mixed_3rd_place',
              'third_place',
              'crossed_r3_3rd_place',
              '5th_semi',
              '5th_place',
              '7th_place',
              'consolation',
            ]);
        }
      }

      setEditingCategory(null);
      await loadCategories();
      onCategoriesUpdated();
    } catch (error: any) {
      console.error('Error updating category:', error);
      const detail = error?.message || error?.details || error?.hint || '';
      alert(detail ? `Falha ao actualizar categoria: ${detail}` : 'Failed to update category');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteCategory = async (categoryId: string) => {
    if (!confirm('Are you sure you want to delete this category? Teams and matches in this category will be unassigned.')) {
      return;
    }

    setLoading(true);

    try {
      const { error } = await supabase
        .from('tournament_categories')
        .delete()
        .eq('id', categoryId);

      if (error) throw error;

      await loadCategories();
      onCategoriesUpdated();
    } catch (error) {
      console.error('Error deleting category:', error);
      alert('Failed to delete category');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
          <h2 className="text-xl font-bold text-gray-900">{t.category.manage}</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600">
            <X className="w-6 h-6" />
          </button>
        </div>

        <div className="p-6 space-y-6">
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
            <p className="text-sm text-blue-800">
              Categories allow you to organize teams into different divisions (e.g., M1, M2, F1, F2). Each category can have its own format.
            </p>
          </div>

          <div className="space-y-4">
            <h3 className="font-semibold text-gray-900">{t.category.add}</h3>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  {t.category.name}
                </label>
                <input
                  type="text"
                  value={newCategory.name}
                  onChange={(e) => setNewCategory({ ...newCategory, name: e.target.value })}
                  placeholder="e.g., M1, F1, Open"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
              </div>

                          {isGroupsFormat(tournamentFormat) && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      {t.category.groups}
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="10"
                      value={newCategory.number_of_groups}
                      onChange={(e) => setNewCategory({ ...newCategory, number_of_groups: Math.max(1, parseInt(e.target.value) || 1) })}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      {t.category.qualifiedPerGroup || 'Qualified per Group'}
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="4"
                      value={newCategory.qualified_per_group}
                      onChange={(e) => setNewCategory({ ...newCategory, qualified_per_group: parseInt(e.target.value) || 2 })}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                      disabled={newCategory.knockout_stage === 'none'}
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">
                      {t.category.knockoutStage || 'Knockout Stage'}
                    </label>
                    <select
                      value={newCategory.knockout_stage}
                      onChange={(e) => setNewCategory({ ...newCategory, knockout_stage: e.target.value as any })}
                      className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                    >
                      <option value="none">{t.knockout?.none || 'Só grupos (sem eliminatórias)'}</option>
                      <option value="final">{t.knockout?.final || 'Final'}</option>
                      <option value="semifinals">{t.knockout?.semifinals || 'Semifinals'}</option>
                      <option value="quarterfinals">{t.knockout?.quarterfinals || 'Quarterfinals'}</option>
                      <option value="round_of_16">{t.knockout?.round_of_16 || 'Round of 16'}</option>
                    </select>
                  </div>
                  {newCategory.knockout_stage !== 'none' && newCategory.knockout_stage !== 'final' && (
                    <div className="flex items-center gap-2 mt-2">
                      <input
                        type="checkbox"
                        id="has_third_place"
                        checked={newCategory.has_third_place_match}
                        onChange={(e) => setNewCategory({ ...newCategory, has_third_place_match: e.target.checked })}
                        className="h-4 w-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                      />
                      <label htmlFor="has_third_place" className="text-sm text-gray-700">
                        Incluir jogo de 3°/4° lugar (pequena final)
                      </label>
                    </div>
                  )}
                </>
              )}

              {isSwissFormat(tournamentFormat) && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    {t.tournament.swissRoundsLabel}
                  </label>
                  <p className="text-xs text-gray-500 mb-1">{t.tournament.swissRoundsHelp}</p>
                  <input
                    type="number"
                    min={3}
                    max={9}
                    value={newCategory.swiss_rounds}
                    onChange={(e) =>
                      setNewCategory({
                        ...newCategory,
                        swiss_rounds: Math.min(9, Math.max(3, parseInt(e.target.value, 10) || 5)),
                      })
                    }
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                </div>
              )}

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  {t.category.maxTeams}
                </label>
                <input
                  type="number"
                  min="2"
                  max="64"
                  value={newCategory.max_teams}
                  onChange={(e) => setNewCategory({ ...newCategory, max_teams: parseInt(e.target.value) || 16 })}
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
              </div>

            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Níveis aceites ({newCategory.accepted_levels.length > 0 ? newCategory.accepted_levels.join(', ') : 'todos'})
              </label>
              <div className="border border-gray-300 rounded-lg p-3 bg-gray-50">
                <div className="text-xs text-gray-600 mb-2">
                  Se nenhum nível for selecionado, qualquer jogador pode inscrever-se
                </div>
                <div className="flex flex-wrap gap-2">
                  {ALL_PLAYER_LEVELS.map((level) => {
                    const isSelected = newCategory.accepted_levels.includes(level);
                    return (
                      <label
                        key={level}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full cursor-pointer text-sm font-medium transition-colors ${
                          isSelected ? 'bg-blue-100 text-blue-700 border border-blue-300' : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => {
                            setNewCategory(prev => ({
                              ...prev,
                              accepted_levels: isSelected
                                ? prev.accepted_levels.filter(l => l !== level)
                                : [...prev.accepted_levels, level]
                            }));
                          }}
                          className="sr-only"
                        />
                        {level}
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                Intervalo de nível (ranking numérico 0.5 – 7.0)
              </label>
              <div className="flex items-center gap-3">
                <div className="flex-1">
                  <label className="block text-xs text-gray-500 mb-1">Mínimo</label>
                  <input
                    type="number"
                    min="0.5"
                    max="7.0"
                    step="0.1"
                    value={newCategory.min_level ?? ''}
                    onChange={(e) => setNewCategory({ ...newCategory, min_level: e.target.value ? parseFloat(e.target.value) : null })}
                    placeholder="Ex: 2.0"
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                  />
                </div>
                <span className="text-gray-400 mt-5">–</span>
                <div className="flex-1">
                  <label className="block text-xs text-gray-500 mb-1">Máximo</label>
                  <input
                    type="number"
                    min="0.5"
                    max="7.0"
                    step="0.1"
                    value={newCategory.max_level ?? ''}
                    onChange={(e) => setNewCategory({ ...newCategory, max_level: e.target.value ? parseFloat(e.target.value) : null })}
                    placeholder="Ex: 4.5"
                    className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                  />
                </div>
              </div>
              <p className="text-xs text-gray-500 mt-1">Se vazio, sem restrição de nível numérico</p>
            </div>

            {clubCourts.length > 0 && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Campos para esta Categoria ({newCategory.court_names.length > 0 ? newCategory.court_names.length : 'todos'} selecionado{newCategory.court_names.length !== 1 ? 's' : ''})
                </label>
                <div className="border border-gray-300 rounded-lg p-3 space-y-2 bg-gray-50">
                  <div className="text-xs text-gray-600 mb-2">
                    Se nenhum campo for selecionado, todos os campos do torneio serão usados
                  </div>
                  {clubCourts.map((court) => {
                    const isSelected = newCategory.court_names.includes(court.name);
                    return (
                      <label
                        key={court.id}
                        className={`flex items-center gap-3 p-2 rounded cursor-pointer transition-colors ${
                          isSelected ? 'bg-blue-50 border border-blue-200' : 'hover:bg-white'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => {
                            setNewCategory(prev => ({
                              ...prev,
                              court_names: isSelected
                                ? prev.court_names.filter(n => n !== court.name)
                                : [...prev.court_names, court.name]
                            }));
                          }}
                          className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-2 focus:ring-blue-500"
                        />
                        <span className="text-sm text-gray-700 font-medium">{court.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Schedule por Categoria */}
            <div>
              <label className="flex items-center gap-2 text-sm font-medium text-gray-700 mb-2">
                <Calendar className="w-4 h-4" />
                Horário da Categoria
              </label>
              <div className="border border-gray-300 rounded-lg p-3 bg-gray-50 space-y-3">
                <div className="text-xs text-gray-600">
                  Defina os dias e horários em que esta categoria joga. Se não definir, usa o horário geral do torneio.
                </div>

                {/* Duração do jogo por categoria */}
                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">
                    Duração do jogo (min) — opcional, sobrepõe o valor do torneio
                  </label>
                  <input
                    type="number"
                    min="10"
                    max="180"
                    step="5"
                    value={newCategory.match_duration_minutes || ''}
                    onChange={(e) => setNewCategory({ ...newCategory, match_duration_minutes: e.target.value ? parseInt(e.target.value) : null })}
                    placeholder="Ex: 30, 60, 90"
                    className="w-32 px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-gray-600 mb-1">
                    {t.tournament.knockoutMatchDuration} (min) — {t.tournament.knockoutMatchDurationHelper}
                  </label>
                  <input
                    type="number"
                    min="10"
                    max="180"
                    step="5"
                    value={newCategory.knockout_match_duration_minutes || ''}
                    onChange={(e) => setNewCategory({ ...newCategory, knockout_match_duration_minutes: e.target.value ? parseInt(e.target.value) : null })}
                    placeholder={t.tournament.knockoutMatchDurationSame}
                    className="w-full max-w-xs px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  />
                </div>

                <KnockoutPhaseDurationFields
                  value={newCategory.knockout_round_durations}
                  emptyLabel={t.tournament.knockoutMatchDurationSame}
                  hint={t.tournament.knockoutPhaseDurationHint}
                  onChange={(next) => setNewCategory({ ...newCategory, knockout_round_durations: next })}
                />
                {(tournamentFormat === 'single_elimination' || tournamentFormat === 'groups_knockout') && (
                  <label className="flex items-center gap-2 text-sm text-gray-700">
                    <input
                      type="checkbox"
                      checked={newCategory.has_cuadro_b}
                      onChange={(e) => setNewCategory({ ...newCategory, has_cuadro_b: e.target.checked })}
                    />
                    <span title={t.tournament.cuadroBHelp}>{t.tournament.cuadroB}</span>
                  </label>
                )}

                {/* Lista de slots de schedule */}
                {newCategory.category_schedule.map((entry, idx) => (
                  <div key={idx} className="flex items-center gap-2 bg-white p-2 rounded border border-gray-200">
                    <div className="flex-1">
                      <select
                        value={entry.date}
                        onChange={(e) => {
                          const updated = [...newCategory.category_schedule];
                          updated[idx] = { ...updated[idx], date: e.target.value };
                          setNewCategory({ ...newCategory, category_schedule: updated });
                        }}
                        className="w-full px-2 py-1.5 text-sm border border-gray-300 rounded focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                      >
                        <option value="">Selecionar dia...</option>
                        {getTournamentDateRange().map(d => (
                          <option key={d} value={d}>{formatDateLabel(d)}</option>
                        ))}
                      </select>
                    </div>
                    <div className="flex items-center gap-1">
                      <Clock className="w-3 h-3 text-gray-400" />
                      <input
                        type="time"
                        value={entry.start_time}
                        onChange={(e) => {
                          const updated = [...newCategory.category_schedule];
                          updated[idx] = { ...updated[idx], start_time: e.target.value };
                          setNewCategory({ ...newCategory, category_schedule: updated });
                        }}
                        className="px-2 py-1.5 text-sm border border-gray-300 rounded focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                      />
                      <span className="text-gray-400 text-sm">–</span>
                      <input
                        type="time"
                        value={entry.end_time}
                        onChange={(e) => {
                          const updated = [...newCategory.category_schedule];
                          updated[idx] = { ...updated[idx], end_time: e.target.value };
                          setNewCategory({ ...newCategory, category_schedule: updated });
                        }}
                        className="px-2 py-1.5 text-sm border border-gray-300 rounded focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const updated = newCategory.category_schedule.filter((_, i) => i !== idx);
                        setNewCategory({ ...newCategory, category_schedule: updated });
                      }}
                      className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}

                <button
                  type="button"
                  onClick={() => {
                    const defaultDate = getTournamentDateRange()[0] || '';
                    setNewCategory({
                      ...newCategory,
                      category_schedule: [
                        ...newCategory.category_schedule,
                        { date: defaultDate, start_time: '09:00', end_time: '13:00' }
                      ]
                    });
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-blue-600 hover:text-blue-700 hover:bg-blue-50 rounded-lg transition-colors font-medium"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Adicionar Dia/Horário
                </button>
              </div>
            </div>

            <button
              onClick={handleAddCategory}
              disabled={loading}
              className="flex items-center gap-2 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium disabled:opacity-50"
            >
              <Plus className="w-4 h-4" />
              {t.category.add}
            </button>
          </div>

          <div className="space-y-4">
            <h3 className="font-semibold text-gray-900">{t.tournament.categories}</h3>

            {categories.length === 0 ? (
              <p className="text-gray-500 text-sm">{t.category.noCategories}</p>
            ) : (
              <div className="space-y-2">
                {categories.map((category) => (
                  <div key={category.id}>
                    {editingCategory?.id === category.id ? (
                      <div className="p-4 border-2 border-blue-500 rounded-lg space-y-4">
                        <div className="grid grid-cols-2 gap-4">
                          <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                              {t.category.name}
                            </label>
                            <input
                              type="text"
                              value={editingCategory.name}
                              onChange={(e) => setEditingCategory({ ...editingCategory, name: e.target.value })}
                              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                            />
                          </div>

                          {isGroupsFormat(tournamentFormat) && (
                            <>
                              <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                  {t.category.groups}
                                </label>
                                <input
                                  type="number"
                                  min="1"
                                  max="10"
                                  value={editingCategory.number_of_groups}
                                  onChange={(e) => setEditingCategory({ ...editingCategory, number_of_groups: Math.max(1, parseInt(e.target.value) || 1) })}
                                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                />
                              </div>
                              <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                  {t.category.qualifiedPerGroup || 'Qualified per Group'}
                                </label>
                                <input
                                  type="number"
                                  min="1"
                                  max="4"
                                  value={editingCategory.qualified_per_group || 2}
                                  onChange={(e) => setEditingCategory({ ...editingCategory, qualified_per_group: parseInt(e.target.value) || 2 })}
                                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                  disabled={(editingCategory.knockout_stage || 'quarterfinals') === 'none'}
                                />
                              </div>
                              <div>
                                <label className="block text-sm font-medium text-gray-700 mb-1">
                                  {t.category.knockoutStage || 'Knockout Stage'}
                                </label>
                                <select
                                  value={editingCategory.knockout_stage || 'quarterfinals'}
                                  onChange={(e) => setEditingCategory({ ...editingCategory, knockout_stage: e.target.value as any })}
                                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                >
                                  <option value="none">{t.knockout?.none || 'Só grupos (sem eliminatórias)'}</option>
                                  <option value="final">{t.knockout?.final || 'Final'}</option>
                                  <option value="semifinals">{t.knockout?.semifinals || 'Semifinals'}</option>
                                  <option value="quarterfinals">{t.knockout?.quarterfinals || 'Quarterfinals'}</option>
                                  <option value="round_of_16">{t.knockout?.round_of_16 || 'Round of 16'}</option>
                                </select>
                              </div>
                              {(editingCategory.knockout_stage || 'quarterfinals') !== 'none' && (editingCategory.knockout_stage || 'quarterfinals') !== 'final' && (
                                <div className="flex items-center gap-2 mt-2">
                                  <input
                                    type="checkbox"
                                    id={`edit_has_third_place_${editingCategory.id}`}
                                    checked={(editingCategory as any).has_third_place_match ?? true}
                                    onChange={(e) => setEditingCategory({ ...editingCategory, has_third_place_match: e.target.checked } as any)}
                                    className="h-4 w-4 text-blue-600 border-gray-300 rounded focus:ring-blue-500"
                                  />
                                  <label htmlFor={`edit_has_third_place_${editingCategory.id}`} className="text-sm text-gray-700">
                                    Incluir jogo de 3°/4° lugar (pequena final)
                                  </label>
                                </div>
                              )}
                            </>
                          )}

                          {isSwissFormat(tournamentFormat) && (
                            <div>
                              <label className="block text-sm font-medium text-gray-700 mb-1">
                                {t.tournament.swissRoundsLabel}
                              </label>
                              <p className="text-xs text-gray-500 mb-1">{t.tournament.swissRoundsHelp}</p>
                              <input
                                type="number"
                                min={3}
                                max={9}
                                value={(editingCategory as any).swiss_rounds ?? tournamentSwissRounds ?? 5}
                                onChange={(e) =>
                                  setEditingCategory({
                                    ...editingCategory,
                                    swiss_rounds: Math.min(9, Math.max(3, parseInt(e.target.value, 10) || 5)),
                                  } as any)
                                }
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                              />
                            </div>
                          )}

                          <div>
                            <label className="block text-sm font-medium text-gray-700 mb-1">
                              {t.category.maxTeams}
                            </label>
                            <input
                              type="number"
                              min="2"
                              max="64"
                              value={editingCategory.max_teams}
                              onChange={(e) => setEditingCategory({ ...editingCategory, max_teams: parseInt(e.target.value) || 16 })}
                              className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                            />
                          </div>

                        </div>

                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-2">
                            Níveis aceites ({editingCategory.accepted_levels && editingCategory.accepted_levels.length > 0 ? editingCategory.accepted_levels.join(', ') : 'todos'})
                          </label>
                          <div className="border border-gray-300 rounded-lg p-3 bg-gray-50">
                            <div className="text-xs text-gray-600 mb-2">
                              Se nenhum nível for selecionado, qualquer jogador pode inscrever-se
                            </div>
                            <div className="flex flex-wrap gap-2">
                              {ALL_PLAYER_LEVELS.map((level) => {
                                const isSelected = editingCategory.accepted_levels?.includes(level) || false;
                                return (
                                  <label
                                    key={level}
                                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full cursor-pointer text-sm font-medium transition-colors ${
                                      isSelected ? 'bg-blue-100 text-blue-700 border border-blue-300' : 'bg-white text-gray-600 border border-gray-200 hover:bg-gray-50'
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isSelected}
                                      onChange={() => {
                                        setEditingCategory(prev => {
                                          if (!prev) return prev;
                                          const current = prev.accepted_levels || [];
                                          return {
                                            ...prev,
                                            accepted_levels: isSelected
                                              ? current.filter(l => l !== level)
                                              : [...current, level]
                                          };
                                        });
                                      }}
                                      className="sr-only"
                                    />
                                    {level}
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        </div>

                        <div>
                          <label className="block text-sm font-medium text-gray-700 mb-2">
                            Intervalo de nível (ranking numérico 0.5 – 7.0)
                          </label>
                          <div className="flex items-center gap-3">
                            <div className="flex-1">
                              <label className="block text-xs text-gray-500 mb-1">Mínimo</label>
                              <input
                                type="number"
                                min="0.5"
                                max="7.0"
                                step="0.1"
                                value={editingCategory.min_level ?? ''}
                                onChange={(e) => setEditingCategory({ ...editingCategory, min_level: e.target.value ? parseFloat(e.target.value) : null })}
                                placeholder="Ex: 2.0"
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                              />
                            </div>
                            <span className="text-gray-400 mt-5">–</span>
                            <div className="flex-1">
                              <label className="block text-xs text-gray-500 mb-1">Máximo</label>
                              <input
                                type="number"
                                min="0.5"
                                max="7.0"
                                step="0.1"
                                value={editingCategory.max_level ?? ''}
                                onChange={(e) => setEditingCategory({ ...editingCategory, max_level: e.target.value ? parseFloat(e.target.value) : null })}
                                placeholder="Ex: 4.5"
                                className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent text-sm"
                              />
                            </div>
                          </div>
                          <p className="text-xs text-gray-500 mt-1">Se vazio, sem restrição de nível numérico</p>
                        </div>

                        {clubCourts.length > 0 && (
                          <div>
                            <label className="block text-sm font-medium text-gray-700 mb-2">
                              Campos para esta Categoria ({editingCategory.court_names && editingCategory.court_names.length > 0 ? editingCategory.court_names.length : 'todos'} selecionado{editingCategory.court_names && editingCategory.court_names.length !== 1 ? 's' : ''})
                            </label>
                            <div className="border border-gray-300 rounded-lg p-3 space-y-2 bg-gray-50">
                              <div className="text-xs text-gray-600 mb-2">
                                Se nenhum campo for selecionado, todos os campos do torneio serão usados
                              </div>
                              {clubCourts.map((court) => {
                                const isSelected = editingCategory.court_names?.includes(court.name) || false;
                                return (
                                  <label
                                    key={court.id}
                                    className={`flex items-center gap-3 p-2 rounded cursor-pointer transition-colors ${
                                      isSelected ? 'bg-blue-50 border border-blue-200' : 'hover:bg-white'
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isSelected}
                                      onChange={() => {
                                        setEditingCategory(prev => {
                                          if (!prev) return prev;
                                          const currentNames = prev.court_names || [];
                                          return {
                                            ...prev,
                                            court_names: isSelected
                                              ? currentNames.filter(n => n !== court.name)
                                              : [...currentNames, court.name]
                                          };
                                        });
                                      }}
                                      className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-2 focus:ring-blue-500"
                                    />
                                    <span className="text-sm text-gray-700 font-medium">{court.name}</span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {/* Schedule por Categoria (edição) */}
                        <div>
                          <label className="flex items-center gap-2 text-sm font-medium text-gray-700 mb-2">
                            <Calendar className="w-4 h-4" />
                            Horário da Categoria
                          </label>
                          <div className="border border-gray-300 rounded-lg p-3 bg-gray-50 space-y-3">
                            <div className="text-xs text-gray-600">
                              Defina os dias e horários em que esta categoria joga.
                            </div>

                            {/* Duração do jogo por categoria */}
                            <div>
                              <label className="block text-xs font-medium text-gray-600 mb-1">
                                Duração do jogo (min) — opcional
                              </label>
                              <input
                                type="number"
                                min="10"
                                max="180"
                                step="5"
                                value={editingCategory.match_duration_minutes || ''}
                                onChange={(e) => setEditingCategory({ ...editingCategory, match_duration_minutes: e.target.value ? parseInt(e.target.value) : null })}
                                placeholder="Ex: 30, 60, 90"
                                className="w-32 px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                              />
                            </div>

                            <div>
                              <label className="block text-xs font-medium text-gray-600 mb-1">
                                {t.tournament.knockoutMatchDuration} (min)
                              </label>
                              <p className="text-xs text-gray-500 mb-1">{t.tournament.knockoutMatchDurationHelper}</p>
                              <input
                                type="number"
                                min="10"
                                max="180"
                                step="5"
                                value={editingCategory.knockout_match_duration_minutes || ''}
                                onChange={(e) => setEditingCategory({ ...editingCategory, knockout_match_duration_minutes: e.target.value ? parseInt(e.target.value) : null })}
                                placeholder={t.tournament.knockoutMatchDurationSame}
                                className="w-full max-w-xs px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                              />
                            </div>

                            <KnockoutPhaseDurationFields
                              value={editingCategory.knockout_round_durations}
                              emptyLabel={t.tournament.knockoutMatchDurationSame}
                              hint={t.tournament.knockoutPhaseDurationHint}
                              onChange={(next) => setEditingCategory({ ...editingCategory, knockout_round_durations: next })}
                            />
                            {(tournamentFormat === 'single_elimination' || tournamentFormat === 'groups_knockout') && (
                              <label className="flex items-center gap-2 text-sm text-gray-700">
                                <input
                                  type="checkbox"
                                  checked={editingCategory.has_cuadro_b === true}
                                  onChange={(e) => setEditingCategory({ ...editingCategory, has_cuadro_b: e.target.checked })}
                                />
                                <span title={t.tournament.cuadroBHelp}>{t.tournament.cuadroB}</span>
                              </label>
                            )}

                            {(editingCategory.category_schedule || []).map((entry, idx) => (
                              <div key={idx} className="flex items-center gap-2 bg-white p-2 rounded border border-gray-200">
                                <div className="flex-1">
                                  <select
                                    value={entry.date}
                                    onChange={(e) => {
                                      const updated = [...(editingCategory.category_schedule || [])];
                                      updated[idx] = { ...updated[idx], date: e.target.value };
                                      setEditingCategory({ ...editingCategory, category_schedule: updated });
                                    }}
                                    className="w-full px-2 py-1.5 text-sm border border-gray-300 rounded focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                  >
                                    <option value="">Selecionar dia...</option>
                                    {getTournamentDateRange().map(d => (
                                      <option key={d} value={d}>{formatDateLabel(d)}</option>
                                    ))}
                                  </select>
                                </div>
                                <div className="flex items-center gap-1">
                                  <Clock className="w-3 h-3 text-gray-400" />
                                  <input
                                    type="time"
                                    value={entry.start_time}
                                    onChange={(e) => {
                                      const updated = [...(editingCategory.category_schedule || [])];
                                      updated[idx] = { ...updated[idx], start_time: e.target.value };
                                      setEditingCategory({ ...editingCategory, category_schedule: updated });
                                    }}
                                    className="px-2 py-1.5 text-sm border border-gray-300 rounded focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                  />
                                  <span className="text-gray-400 text-sm">–</span>
                                  <input
                                    type="time"
                                    value={entry.end_time}
                                    onChange={(e) => {
                                      const updated = [...(editingCategory.category_schedule || [])];
                                      updated[idx] = { ...updated[idx], end_time: e.target.value };
                                      setEditingCategory({ ...editingCategory, category_schedule: updated });
                                    }}
                                    className="px-2 py-1.5 text-sm border border-gray-300 rounded focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                  />
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const updated = (editingCategory.category_schedule || []).filter((_, i) => i !== idx);
                                    setEditingCategory({ ...editingCategory, category_schedule: updated });
                                  }}
                                  className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded transition-colors"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                            ))}

                            <button
                              type="button"
                              onClick={() => {
                                const defaultDate = getTournamentDateRange()[0] || '';
                                setEditingCategory({
                                  ...editingCategory,
                                  category_schedule: [
                                    ...(editingCategory.category_schedule || []),
                                    { date: defaultDate, start_time: '09:00', end_time: '13:00' }
                                  ]
                                });
                              }}
                              className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-blue-600 hover:text-blue-700 hover:bg-blue-50 rounded-lg transition-colors font-medium"
                            >
                              <Plus className="w-3.5 h-3.5" />
                              Adicionar Dia/Horário
                            </button>
                          </div>
                        </div>

                        <div className="flex gap-2">
                          <button
                            onClick={handleUpdateCategory}
                            disabled={loading}
                            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium disabled:opacity-50"
                          >
                            Save
                          </button>
                          <button
                            onClick={() => setEditingCategory(null)}
                            disabled={loading}
                            className="px-4 py-2 bg-gray-200 text-gray-700 rounded-lg hover:bg-gray-300 transition-colors font-medium disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between p-4 border border-gray-200 rounded-lg">
                        <div>
                          <div className="font-semibold text-gray-900">{category.name}</div>
                          <div className="text-sm text-gray-600">
                            {category.number_of_groups > 0 && `${category.number_of_groups} ${t.category.groups.toLowerCase()}`}
                            {category.knockout_stage && (
                              <>{category.number_of_groups > 0 ? ' • ' : ''}{category.knockout_stage === 'round_of_16' ? 'R16' : category.knockout_stage === 'quarterfinals' ? 'QF' : category.knockout_stage === 'semifinals' ? 'SF' : 'F'}</>
                            )}
                            {(category.number_of_groups > 0 || category.knockout_stage) ? ' • ' : ''}
                            Max {category.max_teams} {isIndividualFormat(tournamentFormat, tournamentRoundRobinType) ? 'players' : 'teams'}
                            {category.court_names && category.court_names.length > 0 && (
                              <> • {category.court_names.length} campo{category.court_names.length !== 1 ? 's' : ''}</>
                            )}
                            {category.match_duration_minutes && (
                              <> • {category.match_duration_minutes}min</>
                            )}
                            {category.knockout_match_duration_minutes && (
                              <> • KO {category.knockout_match_duration_minutes}min</>
                            )}
                            {category.accepted_levels && category.accepted_levels.length > 0 && (
                              <> • Níveis: {category.accepted_levels.join(', ')}</>
                            )}
                            {(category.min_level != null || category.max_level != null) && (
                              <> • Rating: {category.min_level ?? '0.5'}–{category.max_level ?? '7.0'}</>
                            )}
                          </div>
                          {category.category_schedule && category.category_schedule.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 mt-1">
                              {category.category_schedule.map((entry, idx) => (
                                <span key={idx} className="inline-flex items-center gap-1 px-2 py-0.5 bg-indigo-50 text-indigo-700 text-xs rounded-full font-medium">
                                  <Calendar className="w-3 h-3" />
                                  {formatDateLabel(entry.date)} {entry.start_time}–{entry.end_time}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="flex gap-2">
                          <button
                            onClick={() => {
                              const catCopy = { ...category };
                              // Map round_robin to round_robin_teams for display if tournament is teams type
                              if (catCopy.format === 'round_robin' && tournamentRoundRobinType === 'teams') {
                                (catCopy as any).format = 'round_robin_teams';
                              }
                              setEditingCategory(catCopy as any);
                            }}
                            disabled={loading}
                            className="text-blue-600 hover:text-blue-700 transition-colors disabled:opacity-50"
                          >
                            <Edit2 className="w-5 h-5" />
                          </button>
                          <button
                            onClick={() => handleDeleteCategory(category.id)}
                            disabled={loading}
                            className="text-red-600 hover:text-red-700 transition-colors disabled:opacity-50"
                          >
                            <Trash2 className="w-5 h-5" />
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
