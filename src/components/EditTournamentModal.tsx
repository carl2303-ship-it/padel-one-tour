import { useState, useEffect } from 'react';
import { supabase, Tournament, DailyScheduleEntry } from '../lib/supabase';
import { useI18n } from '../lib/i18nContext';
import { X, Upload, TrendingUp, Plus, Trash2, MapPin } from 'lucide-react';
import { useAuth } from '../lib/authContext';
import RichTextEditor from './RichTextEditor';
import TimeInput24h from './TimeInput24h';
import { compressImage, formatFileSize } from '../lib/imageCompressor';
import { parseClubIds } from '../lib/parseClubIds';
import { geocodeAddress } from '../lib/geocoding';
import { notifyTournamentPlayers } from '../lib/notifyTournament';
import OrganizerVenuePicker, { clubIdsFromOrganizerVenues } from './OrganizerVenuePicker';
import { isClubEngineFormat, isClubLeagueFormat, isClubTournamentFormat } from '../lib/clubFormats';
import {
  clampClubTournamentQuantity,
  clubTournamentQuantityDraft,
  type ClubTournamentQuantityDraft,
} from '../lib/clubTournamentRules';

type EditTournamentModalProps = {
  tournament: Tournament;
  onClose: () => void;
  onSuccess: (updated: Tournament) => void;
  isIndependentOrganizer?: boolean;
};

type HostOption =
  | { kind: 'club'; id: string; name: string; ownerId: string | null }
  | { kind: 'organizer'; id: string; name: string; userId: string };

export default function EditTournamentModal({ tournament, onClose, onSuccess, isIndependentOrganizer }: EditTournamentModalProps) {
  const { t } = useI18n();
  const { user } = useAuth();
  const [formData, setFormData] = useState({
    name: tournament.name,
    description: tournament.description || '',
    image_url: (tournament as any).image_url || '',
    start_date: tournament.start_date,
    end_date: tournament.end_date,
    start_time: (tournament as any).start_time || '09:00',
    end_time: (tournament as any).end_time || '12:00',
    daily_start_time: (tournament as any).daily_start_time || '09:00',
    daily_end_time: (tournament as any).daily_end_time || '21:00',
    max_teams: tournament.max_teams,
    number_of_courts: ((tournament as any).number_of_courts || 1) as ClubTournamentQuantityDraft,
    status: tournament.status,
    member_price: (tournament as any).member_price || 0,
    non_member_price: (tournament as any).non_member_price || 0,
    allow_club_payment: (tournament as any).allow_club_payment || false,
    has_dinner_option: (tournament as any).has_dinner_option || false,
    allow_public_registration: (tournament as any).allow_public_registration || false,
    visibility: (tournament as any).visibility || 'public',
    registration_deadline: (tournament as any).registration_deadline ? new Date((tournament as any).registration_deadline).toISOString().split('T')[0] : '',
    registration_redirect_url: (tournament as any).registration_redirect_url || '',
    mixed_knockout: (tournament as any).mixed_knockout || false,
    format: tournament.format || 'round_robin',
    round_robin_type: (tournament as any).round_robin_type || null,
    swiss_rounds: (tournament as any).swiss_rounds ?? 5,
    club_max_players_per_team: ((tournament as any).club_max_players_per_team ?? 12) as ClubTournamentQuantityDraft,
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string>(tournament.image_url || '');
  const [uploading, setUploading] = useState(false);
  const [dailySchedules, setDailySchedules] = useState<DailyScheduleEntry[]>(((tournament as any).daily_schedules || []) as DailyScheduleEntry[]);
  const [expandedDayIndex, setExpandedDayIndex] = useState<number | null>(null);
  const [leagues, setLeagues] = useState<Array<{ id: string; name: string; categories?: string[] }>>([]);
  const [selectedLeagues, setSelectedLeagues] = useState<Map<string, { category: string | null; groupFilter: string | null }>>(new Map());
  const [clubs, setClubs] = useState<Array<{ id: string; name: string; owner_id: string | null; city?: string | null }>>([]);
  const [hostOptions, setHostOptions] = useState<HostOption[]>([]);
  const [selectedHostKey, setSelectedHostKey] = useState<string>(
    !isIndependentOrganizer && (tournament as any).club_id ? `club:${(tournament as any).club_id}` : ''
  );
  const [ownerOrganizerName, setOwnerOrganizerName] = useState('');
  const [selectedClubId, setSelectedClubId] = useState<string>((tournament as any).club_id || '');
  const parsedLadderVenues = parseClubIds((tournament as any).club_ids, (tournament as any).club_id);
  const initialLadderClubIds =
    tournament.format === 'ladder' ? (parsedLadderVenues.length > 0 ? parsedLadderVenues : []) : [];
  const [selectedClubIds, setSelectedClubIds] = useState<string[]>(initialLadderClubIds);
  const [selectedVenueIds, setSelectedVenueIds] = useState<string[]>([]);
  const [clubCourts, setClubCourts] = useState<Array<{ id: string; name: string; type: string; is_active: boolean }>>([]);
  const [selectedCourtNames, setSelectedCourtNames] = useState<string[]>((tournament as any).court_names || []);
  const [manualCourtNames, setManualCourtNames] = useState<string[]>(
    !(tournament as any).club_id && (tournament as any).court_names ? (tournament as any).court_names : []
  );
  const [newCourtName, setNewCourtName] = useState('');
  const [venueAddress, setVenueAddress] = useState((tournament as any).venue_address || '');
  const [visibilityRadiusKm, setVisibilityRadiusKm] = useState((tournament as any).visibility_radius_km || 50);
  const [geocodingStatus, setGeocodingStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');

  useEffect(() => {
    if (user) {
      fetchLeagues();
      fetchTournamentLeagues();
      fetchHosts();
    }
  }, [user]);

  const selectedHost = hostOptions.find(h => selectedHostKey === `${h.kind}:${h.id}`);
  const isOrganizerHost = selectedHostKey
    ? selectedHostKey.startsWith('organizer:')
    : !!isIndependentOrganizer;
  const organizerHostUserId =
    selectedHost?.kind === 'organizer'
      ? selectedHost.userId
      : isIndependentOrganizer
        ? user?.id || null
        : ((tournament as any).user_id as string | null) || null;

  // Map tournament.club_ids → organizer venue ids for organizer hosts
  useEffect(() => {
    if (!isOrganizerHost || !organizerHostUserId) return;
    const clubIds = parseClubIds((tournament as any).club_ids, (tournament as any).club_id);
    if (clubIds.length === 0) return;
    (async () => {
      const { data } = await supabase
        .from('organizer_venues')
        .select('id, club_id')
        .eq('user_id', organizerHostUserId)
        .in('club_id', clubIds);
      if (data) setSelectedVenueIds(data.map(v => v.id));
    })();
  }, [isOrganizerHost, organizerHostUserId, tournament]);

  useEffect(() => {
    if (selectedClubId) {
      fetchClubCourts(selectedClubId);
    } else {
      setClubCourts([]);
    }
  }, [selectedClubId]);

  const fetchHosts = async () => {
    const [{ data: clubData }, { data: orgData }] = await Promise.all([
      supabase.from('clubs').select('id, name, owner_id, city').eq('is_active', true).order('name'),
      supabase
        .from('organizers')
        .select('id, name, club_name, user_id, is_active')
        .eq('is_active', true)
        .order('name'),
    ]);

    const clubList = clubData || [];
    setClubs(clubList);

    const organizers = (orgData || []).filter(o => o.user_id);
    const options: HostOption[] = [
      ...clubList.map(c => ({
        kind: 'club' as const,
        id: c.id,
        name: c.name,
        ownerId: c.owner_id,
      })),
      ...organizers.map(o => ({
        kind: 'organizer' as const,
        id: o.id,
        name: o.name || o.club_name || 'Organizador',
        userId: o.user_id as string,
      })),
    ].sort((a, b) => a.name.localeCompare(b.name, 'pt'));
    setHostOptions(options);

    const ownerId = ((tournament as any).user_id as string | null) || (isIndependentOrganizer ? user?.id : null);
    const owner = organizers.find(o => o.user_id === ownerId);
    if (owner) setOwnerOrganizerName(owner.name || owner.club_name || '');

    setSelectedHostKey(prev => {
      if (prev) return prev;
      if (isIndependentOrganizer && owner) return `organizer:${owner.id}`;
      if ((tournament as any).club_id) return `club:${(tournament as any).club_id}`;
      return owner ? `organizer:${owner.id}` : '';
    });
  };

  const fetchClubCourts = async (clubId: string) => {
    const club = clubs.find(c => c.id === clubId);
    if (!club) {
      const { data: clubData } = await supabase
        .from('clubs')
        .select('owner_id')
        .eq('id', clubId)
        .maybeSingle();

      if (clubData) {
        const { data: courts } = await supabase
          .from('club_courts')
          .select('id, name, type, is_active')
          .eq('user_id', clubData.owner_id)
          .eq('is_active', true)
          .order('sort_order');

        if (courts) {
          setClubCourts(courts);
        }
      }
    } else {
      const { data: courts } = await supabase
        .from('club_courts')
        .select('id, name, type, is_active')
        .eq('user_id', club.owner_id)
        .eq('is_active', true)
        .order('sort_order');

      if (courts) {
        setClubCourts(courts);
      }
    }
  };

  const fetchLeagues = async () => {
    const { data } = await supabase
      .from('leagues')
      .select('id, name, categories')
      .eq('user_id', user?.id)
      .eq('status', 'active')
      .order('name');

    if (data) {
      setLeagues(data);
    }
  };

  const fetchTournamentLeagues = async () => {
    const { data } = await supabase
      .from('tournament_leagues')
      .select('league_id, league_category, group_filter')
      .eq('tournament_id', tournament.id);

    if (data) {
      const newMap = new Map<string, { category: string | null; groupFilter: string | null }>();
      data.forEach(d => {
        newMap.set(d.league_id, { category: d.league_category, groupFilter: d.group_filter });
      });
      setSelectedLeagues(newMap);
    }
  };

  const toggleLeague = (leagueId: string) => {
    setSelectedLeagues(prev => {
      const newMap = new Map(prev);
      if (newMap.has(leagueId)) {
        newMap.delete(leagueId);
      } else {
        newMap.set(leagueId, { category: null, groupFilter: null });
      }
      return newMap;
    });
  };

  const setLeagueCategory = (leagueId: string, category: string | null) => {
    setSelectedLeagues(prev => {
      const newMap = new Map(prev);
      const existing = newMap.get(leagueId) || { category: null, groupFilter: null };
      newMap.set(leagueId, { ...existing, category });
      return newMap;
    });
  };

  const setLeagueGroupFilter = (leagueId: string, groupFilter: string | null) => {
    setSelectedLeagues(prev => {
      const newMap = new Map(prev);
      const existing = newMap.get(leagueId) || { category: null, groupFilter: null };
      newMap.set(leagueId, { ...existing, groupFilter });
      return newMap;
    });
  };

  const toggleCourtSelection = (courtName: string) => {
    setSelectedCourtNames(prev => {
      if (prev.includes(courtName)) {
        return prev.filter(n => n !== courtName);
      } else {
        return [...prev, courtName];
      }
    });
  };

  const selectAllCourts = () => {
    setSelectedCourtNames(clubCourts.map(c => c.name));
  };

  const clearCourtSelection = () => {
    setSelectedCourtNames([]);
  };

  const toggleLadderClub = (clubId: string) => {
    setSelectedClubIds((prev) =>
      prev.includes(clubId) ? prev.filter((id) => id !== clubId) : [...prev, clubId]
    );
  };

  const generateDailySchedules = (startDate: string, endDate: string) => {
    if (!startDate || !endDate) return;

    const start = new Date(startDate);
    const end = new Date(endDate);
    const schedules: DailyScheduleEntry[] = [];

    const existingMap = new Map(dailySchedules.map(s => [s.date, s]));

    const current = new Date(start);
    while (current <= end) {
      const dateStr = current.toISOString().split('T')[0];
      const existing = existingMap.get(dateStr);
      schedules.push({
        date: dateStr,
        start_time: existing?.start_time || formData.daily_start_time,
        end_time: existing?.end_time || formData.daily_end_time,
        court_names: existing?.court_names,
      });
      current.setDate(current.getDate() + 1);
    }

    setDailySchedules(schedules);
  };

  const handleImageChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const maxSize = 2 * 1024 * 1024;

    if (file.size > 10 * 1024 * 1024) {
      setError('Imagem muito grande (max 10MB antes de compressao)');
      return;
    }

    try {
      setError('');
      const compressed = await compressImage(file);

      if (compressed.size > maxSize) {
        setError(`Imagem ainda muito grande apos compressao: ${formatFileSize(compressed.size)}. Tente uma imagem mais pequena.`);
        return;
      }

      setImageFile(compressed);
      const reader = new FileReader();
      reader.onloadend = () => {
        setImagePreview(reader.result as string);
      };
      reader.readAsDataURL(compressed);
    } catch {
      setError('Erro ao processar imagem');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    const isClubLeague = isClubEngineFormat(formData.format);
    const needsDates = !isClubLeague;
    const needsTimes = !isClubLeague && formData.format !== 'ladder';

    if (needsDates) {
      if (!formData.start_date || !formData.end_date) {
        setError('Indica a data de início e fim do torneio.');
        setLoading(false);
        return;
      }
      if (new Date(formData.end_date) < new Date(formData.start_date)) {
        setError('End date must be after start date');
        setLoading(false);
        return;
      }
    }

    if (formData.format === 'ladder' && selectedClubIds.length === 0) {
      setError(t.tournament.errorSelectLadderClubs);
      setLoading(false);
      return;
    }

    let imageUrl = formData.image_url;

    if (imageFile) {
      setUploading(true);
      const fileExt = imageFile.name.split('.').pop();
      const fileName = `${Math.random().toString(36).substring(2)}-${Date.now()}.${fileExt}`;
      const filePath = `${fileName}`;

      const { error: uploadError } = await supabase.storage
        .from('tournament-images')
        .upload(filePath, imageFile);

      if (uploadError) {
        setError(`Upload error: ${uploadError.message}`);
        setLoading(false);
        setUploading(false);
        return;
      }

      const { data: { publicUrl } } = supabase.storage
        .from('tournament-images')
        .getPublicUrl(filePath);

      imageUrl = publicUrl;
      setUploading(false);
    }

    const isLadderFmt = formData.format === 'ladder';
    const isClubLeagueFmt = isClubEngineFormat(formData.format);
    const isClubTournamentFmt = isClubTournamentFormat(formData.format);
    const clubMaxPlayers = clampClubTournamentQuantity(formData.club_max_players_per_team, 2, 99);
    const todayIso = new Date().toISOString().slice(0, 10);
    const startDateVal = isClubLeagueFmt ? (formData.start_date || todayIso) : formData.start_date;
    const endDateVal = isClubLeagueFmt ? (formData.end_date || todayIso) : formData.end_date;
    const startTimeVal = needsTimes ? formData.daily_start_time : '09:00';
    const endTimeVal = needsTimes ? formData.daily_end_time : '21:00';

    let primaryClubId: string | null = null;
    let resolvedClubIds: string[] | null = null;
    let effectiveCourtNames: string[] = [];

    if (isLadderFmt) {
      primaryClubId = selectedClubIds[0] || null;
      resolvedClubIds = selectedClubIds;
      effectiveCourtNames = [];
    } else if (isClubLeagueFmt) {
      if (isOrganizerHost) {
        resolvedClubIds = await clubIdsFromOrganizerVenues(selectedVenueIds);
        primaryClubId = resolvedClubIds[0] || selectedClubId || null;
      } else {
        primaryClubId = selectedClubId || null;
        resolvedClubIds = selectedClubId ? [selectedClubId] : null;
      }
      effectiveCourtNames = [];
    } else if (isOrganizerHost) {
      resolvedClubIds = await clubIdsFromOrganizerVenues(selectedVenueIds);
      primaryClubId = resolvedClubIds[0] || null;
      effectiveCourtNames = selectedCourtNames;
      if (selectedVenueIds.length === 0) {
        setError('Selecione pelo menos um clube.');
        setLoading(false);
        return;
      }
      if (effectiveCourtNames.length === 0) {
        setError(t.tournament.errorSelectCourts);
        setLoading(false);
        return;
      }
    } else {
      primaryClubId = selectedClubId || null;
      resolvedClubIds = selectedClubId ? [selectedClubId] : null;
      effectiveCourtNames = selectedClubId ? selectedCourtNames : manualCourtNames;
    }

    let venueLat: number | null = (tournament as any).venue_lat || null;
    let venueLng: number | null = (tournament as any).venue_lng || null;
    if (isIndependentOrganizer && venueAddress.trim() && venueAddress !== (tournament as any).venue_address) {
      setGeocodingStatus('loading');
      const geo = await geocodeAddress(venueAddress.trim());
      if (geo) {
        venueLat = geo.lat;
        venueLng = geo.lng;
        setGeocodingStatus('success');
      } else {
        setGeocodingStatus('error');
      }
    }

    const { error: submitError } = await supabase
      .from('tournaments')
      .update({
        name: formData.name,
        description: formData.description,
        image_url: imageUrl,
        start_date: startDateVal,
        end_date: endDateVal,
        start_time: startTimeVal,
        end_time: endTimeVal,
        daily_start_time: startTimeVal,
        daily_end_time: endTimeVal,
        daily_schedules: needsTimes && dailySchedules.length > 0 ? dailySchedules : null,
        number_of_courts: isClubTournamentFmt
          ? clampClubTournamentQuantity(formData.number_of_courts, 1, 12)
          : isLadderFmt || isClubLeagueFmt
            ? 1
            : effectiveCourtNames.length > 0
              ? effectiveCourtNames.length
              : formData.number_of_courts,
        status: formData.status,
        member_price: formData.member_price || null,
        non_member_price: formData.non_member_price || null,
        allow_club_payment: formData.allow_club_payment,
        has_dinner_option: formData.has_dinner_option,
        visibility: isClubLeagueFormat(formData.format) ? 'invite_only' : formData.visibility,
        allow_public_registration: isClubLeagueFormat(formData.format)
          ? false
          : (formData.visibility === 'invite_only' ? false : formData.allow_public_registration),
        club_max_players_per_team: isClubTournamentFmt ? clubMaxPlayers : ((tournament as any).club_max_players_per_team ?? null),
        registration_deadline: formData.registration_deadline ? new Date(formData.registration_deadline).toISOString() : null,
        registration_redirect_url: formData.registration_redirect_url || null,
        mixed_knockout: formData.mixed_knockout,
        format: formData.format,
        round_robin_type: isLadderFmt ? null : formData.round_robin_type,
        swiss_rounds: formData.format === 'swiss_teams'
          ? Math.min(9, Math.max(3, formData.swiss_rounds || 5))
          : null,
        club_id: primaryClubId || null,
        club_ids: resolvedClubIds && resolvedClubIds.length > 0 ? resolvedClubIds : null,
        court_names: effectiveCourtNames.length > 0 ? effectiveCourtNames : null,
        venue_address: isIndependentOrganizer ? (venueAddress.trim() || null) : ((tournament as any).venue_address || null),
        venue_lat: venueLat,
        venue_lng: venueLng,
        visibility_radius_km: isIndependentOrganizer && formData.visibility === 'public'
          ? visibilityRadiusKm
          : ((tournament as any).visibility_radius_km || 50),
      })
      .eq('id', tournament.id);

    if (submitError) {
      setError(submitError.message);
      setLoading(false);
      return;
    }

    if (isClubTournamentFormat(formData.format)) {
      const categoryName = t.tournament.clubTournamentCategoryName;
      const { data: existingCategories, error: categoryReadError } = await supabase
        .from('tournament_categories')
        .select('id')
        .eq('tournament_id', tournament.id);
      if (categoryReadError) {
        setError(categoryReadError.message);
        setLoading(false);
        return;
      }
      if (existingCategories && existingCategories.length > 0) {
        const { error: categoryUpdateError } = await supabase
          .from('tournament_categories')
          .update({ name: categoryName, format: 'club_tournament', max_teams: clubMaxPlayers * 2 })
          .eq('tournament_id', tournament.id);
        if (categoryUpdateError) {
          setError(categoryUpdateError.message);
          setLoading(false);
          return;
        }
      } else {
        const { error: categoryInsertError } = await supabase.from('tournament_categories').insert({
          tournament_id: tournament.id,
          name: categoryName,
          format: 'club_tournament',
          number_of_groups: 0,
          max_teams: clubMaxPlayers * 2,
          knockout_stage: null,
          qualified_per_group: null,
          game_format: '2sets_stb',
        });
        if (categoryInsertError) {
          setError(categoryInsertError.message);
          setLoading(false);
          return;
        }
      }
    }

    if (formData.status === 'cancelled' && tournament.status !== 'cancelled') {
      await supabase
        .from('court_bookings')
        .update({ status: 'cancelled' })
        .eq('tournament_id', tournament.id)
        .neq('status', 'cancelled');
    }

    await supabase
      .from('tournament_leagues')
      .delete()
      .eq('tournament_id', tournament.id);

    if (selectedLeagues.size > 0) {
      const leagueAssociations = Array.from(selectedLeagues.entries()).map(([leagueId, config]) => ({
        tournament_id: tournament.id,
        league_id: leagueId,
        league_category: config.category,
        group_filter: config.groupFilter
      }));

      const { error: leagueError } = await supabase
        .from('tournament_leagues')
        .insert(leagueAssociations);

      if (leagueError) {
        console.error('Error associating leagues:', leagueError);
      }
    }

    // Fetch the updated tournament to pass to onSuccess
    const { data: updatedTournament } = await supabase
      .from('tournaments')
      .select('*')
      .eq('id', tournament.id)
      .single();

    setLoading(false);
    if (updatedTournament) {
      // Push only when tournament is first activated (not while draft)
      const becameActive =
        formData.status === 'active' &&
        tournament.status !== 'active' &&
        formData.visibility !== 'invite_only' &&
        !!formData.allow_public_registration;
      if (becameActive) {
        notifyTournamentPlayers({ tournamentId: tournament.id })
          .then((r) => console.log('[Push] notify on activate:', r))
          .catch((err) => console.error('[Push] activate notify error:', err));
      }
      onSuccess(updatedTournament);
    }
    onClose();
  };

  const needsDates = !isClubEngineFormat(formData.format);
  const needsTimes = !isClubEngineFormat(formData.format) && formData.format !== 'ladder';

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        <div className="sticky top-0 bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between">
          <h2 className="text-2xl font-bold text-gray-900">{t.tournament.edit}</h2>
          <button
            onClick={onClose}
            className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
          >
            <X className="w-5 h-5 text-gray-500" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-6">
          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg">
              {error}
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">
              {t.tournament.name} *
            </label>
            <input
              type="text"
              required
              value={formData.name}
              onChange={(e) => setFormData({ ...formData, name: e.target.value })}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">{t.tournament.description}</label>
            <RichTextEditor
              value={formData.description}
              onChange={(value) => setFormData({ ...formData, description: value })}
              placeholder="Adicione detalhes sobre o torneio..."
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">{t.tournament.format || 'Formato'}</label>
            <p className="text-xs text-gray-500 mb-2">{t.tournament.formatHelper || 'Escolha o formato principal do torneio.'}</p>
            <select
              value={
                formData.format === 'round_robin' && formData.round_robin_type === 'individual'
                  ? 'round_robin_individual'
                  : formData.format === 'round_robin' && formData.round_robin_type === 'teams'
                    ? 'round_robin_teams'
                    : formData.format
              }
              onChange={(e) => {
                const val = e.target.value;
                if (val === 'round_robin_individual') {
                  setFormData({ ...formData, format: 'round_robin', round_robin_type: 'individual' });
                  setSelectedClubIds([]);
                  if (formData.start_date && formData.end_date) {
                    generateDailySchedules(formData.start_date, formData.end_date);
                  }
                } else if (val === 'round_robin_teams') {
                  setFormData({ ...formData, format: 'round_robin', round_robin_type: 'teams' });
                  setSelectedClubIds([]);
                  if (formData.start_date && formData.end_date) {
                    generateDailySchedules(formData.start_date, formData.end_date);
                  }
                } else if (val === 'ladder') {
                  setFormData({ ...formData, format: 'ladder', round_robin_type: null });
                  setDailySchedules([]);
                  setSelectedCourtNames([]);
                  setSelectedClubIds((prev) => {
                    if (prev.length > 0) return prev;
                    return selectedClubId ? [selectedClubId] : [];
                  });
                } else if (val === 'club_league') {
                  setFormData({ ...formData, format: 'club_league', round_robin_type: null });
                  setDailySchedules([]);
                  setSelectedClubIds([]);
                } else if (val === 'club_tournament') {
                  setFormData({ ...formData, format: 'club_tournament', round_robin_type: null });
                  setDailySchedules([]);
                  setSelectedClubIds([]);
                } else {
                  setFormData({ ...formData, format: val, round_robin_type: null });
                  setSelectedClubIds([]);
                  if (formData.start_date && formData.end_date) {
                    generateDailySchedules(formData.start_date, formData.end_date);
                  }
                }
              }}
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            >
              <optgroup label={t.tournament.formatOptgroupIndividual}>
                <option value="round_robin_individual">{t.tournament.formatOption_round_robin_individual}</option>
                <option value="individual_groups_knockout">{t.tournament.formatOption_individual_groups_knockout}</option>
                <option value="mixed_american">{t.tournament.formatOption_mixed_american}</option>
              </optgroup>
              <optgroup label={t.tournament.formatOptgroupTeams}>
                <option value="round_robin_teams">{t.tournament.formatOption_round_robin_teams}</option>
                <option value="groups_knockout">{t.tournament.formatOption_groups_knockout}</option>
                <option value="swiss_teams">{t.tournament.formatOption_swiss_teams}</option>
                <option value="single_elimination">{t.tournament.formatOption_single_elimination}</option>
                <option value="crossed_playoffs_teams">{t.tournament.formatOption_crossed_playoffs_teams}</option>
                <option value="super_teams">{t.tournament.formatOption_super_teams}</option>
                <option value="club_league">{t.tournament.formatOption_club_league}</option>
                <option value="club_tournament">{t.tournament.formatOption_club_tournament}</option>
                <option value="ladder">{t.tournament.formatOption_ladder}</option>
              </optgroup>
            </select>
          </div>

          {formData.format === 'club_league' && (
            <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm px-3 py-2 rounded-lg">
              Liga de Clubes: inscrição só pelo organizador; o capitão submete a lineup na app Padel1 (secreta até 30 min antes do jogo); jogos ao melhor de 2 sets + Super TB.
            </div>
          )}

          {formData.format === 'club_tournament' && (
            <div className="space-y-3">
              <div className="bg-emerald-50 border border-emerald-200 text-emerald-900 text-base px-3 py-3 rounded-lg leading-relaxed">
                {t.tournament.clubTournamentHelp}
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  {t.tournament.clubTournamentMaxPlayersLabel}
                </label>
                <input
                  type="number"
                  min={2}
                  max={99}
                  value={formData.club_max_players_per_team}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      club_max_players_per_team: clubTournamentQuantityDraft(e.target.value),
                    })
                  }
                  onBlur={() =>
                    setFormData((prev) => ({
                      ...prev,
                      club_max_players_per_team: clampClubTournamentQuantity(prev.club_max_players_per_team, 2, 99),
                    }))
                  }
                  className="w-32 px-3 py-2 border border-gray-300 rounded-lg text-base"
                />
                <p className="text-sm text-gray-600 mt-1">{t.tournament.clubTournamentMaxPlayersHelp}</p>
              </div>
              <div>
                <label className="block text-base font-medium text-gray-700 mb-1">
                  Campos disponíveis
                </label>
                <input
                  type="number"
                  min={1}
                  max={12}
                  value={formData.number_of_courts}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      number_of_courts: clubTournamentQuantityDraft(e.target.value),
                    })
                  }
                  onBlur={() =>
                    setFormData((prev) => ({
                      ...prev,
                      number_of_courts: clampClubTournamentQuantity(prev.number_of_courts, 1, 12),
                    }))
                  }
                  className="w-32 px-3 py-3 border border-gray-300 rounded-lg text-lg"
                />
                <p className="text-base text-gray-600 mt-1 leading-relaxed">
                  Em cada jornada jogam ao mesmo tempo tantas duplas quantos os campos, sem passar os pares que cada equipa consegue formar.
                </p>
              </div>
            </div>
          )}

          {formData.format === 'swiss_teams' && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">
                {t.tournament.swissRoundsLabel}
              </label>
              <p className="text-xs text-gray-500 mb-2">{t.tournament.swissRoundsHelp}</p>
              <input
                type="number"
                min={3}
                max={9}
                value={formData.swiss_rounds}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    swiss_rounds: Math.min(9, Math.max(3, parseInt(e.target.value, 10) || 5)),
                  })
                }
                className="w-32 px-3 py-2 border border-gray-300 rounded-lg"
              />
            </div>
          )}

          {needsDates && (
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                {t.tournament.startDate} *
              </label>
              <input
                type="date"
                required={needsDates}
                value={formData.start_date}
                onChange={(e) => {
                  setFormData({ ...formData, start_date: e.target.value });
                  if (needsTimes && e.target.value && formData.end_date) {
                    generateDailySchedules(e.target.value, formData.end_date);
                  }
                }}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">{t.tournament.endDate} *</label>
              <input
                type="date"
                required={needsDates}
                value={formData.end_date}
                onChange={(e) => {
                  setFormData({ ...formData, end_date: e.target.value });
                  if (needsTimes && formData.start_date && e.target.value) {
                    generateDailySchedules(formData.start_date, e.target.value);
                  }
                }}
                className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
              />
            </div>
          </div>
          )}

          {formData.format === 'club_league' && (
            <p className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-100 rounded-lg px-3 py-2">
              Na Liga de Clubes as datas e horários definem-se no calendário da liga (por jornada / jogo em casa), não aqui.
            </p>
          )}

          {formData.format === 'club_tournament' && (
            <p className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-100 rounded-lg px-3 py-2">
              {t.tournament.clubTournamentDatesHint}
            </p>
          )}

          {formData.format === 'ladder' && (
            <p className="text-xs text-gray-600">
              Escada: só precisa do período (início/fim). Não há horário diário de campos.
            </p>
          )}

          {needsTimes && (
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                {t.tournament.dailyStartTime} *
              </label>
              <TimeInput24h
                value={formData.daily_start_time}
                onChange={(value) => {
                  setFormData({
                    ...formData,
                    daily_start_time: value,
                    start_time: value
                  });
                }}
              />
              <p className="text-xs text-gray-500 mt-1">{t.tournament.dailyStartTimeHelper}</p>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-2">
                {t.tournament.dailyEndTime} *
              </label>
              <TimeInput24h
                value={formData.daily_end_time}
                onChange={(value) => {
                  setFormData({
                    ...formData,
                    daily_end_time: value,
                    end_time: value
                  });
                }}
              />
              <p className="text-xs text-gray-500 mt-1">{t.tournament.dailyEndTimeHelper}</p>
            </div>
          </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">Ligas (opcional)</label>
            {leagues.length > 0 ? (
              <div className="border border-gray-300 rounded-lg p-3 space-y-2 max-h-80 overflow-y-auto bg-gray-50">
                {leagues.map((league) => {
                  const isSelected = selectedLeagues.has(league.id);
                  const hasCategories = league.categories && league.categories.length > 0;
                  const leagueConfig = selectedLeagues.get(league.id);
                  const selectedCategory = leagueConfig?.category;
                  const selectedGroupFilter = leagueConfig?.groupFilter;

                  return (
                    <div key={league.id} className={`p-2 rounded transition-colors ${isSelected ? 'bg-blue-50 border border-blue-200' : 'hover:bg-white'}`}>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleLeague(league.id)}
                          className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-2 focus:ring-blue-500"
                        />
                        <span className="text-sm text-gray-700 font-medium">{league.name}</span>
                        {hasCategories && (
                          <span className="text-xs text-gray-500">({league.categories?.join(', ')})</span>
                        )}
                      </label>

                      {isSelected && (
                        <div className="mt-2 ml-6 space-y-2">
                          {hasCategories && (
                            <div>
                              <label className="block text-xs font-medium text-gray-600 mb-1">
                                Categoria para pontuacao:
                              </label>
                              <select
                                value={selectedCategory || ''}
                                onChange={(e) => setLeagueCategory(league.id, e.target.value || null)}
                                className="w-full px-2 py-1 text-sm border border-gray-300 rounded focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                              >
                                <option value="">Selecionar categoria...</option>
                                {league.categories?.map(cat => (
                                  <option key={cat} value={cat}>{cat}</option>
                                ))}
                              </select>
                            </div>
                          )}

                          {formData.mixed_knockout && (
                            <div>
                              <label className="block text-xs font-medium text-gray-600 mb-1">
                                Filtrar por grupo (Torneio Misto):
                              </label>
                              <select
                                value={selectedGroupFilter || ''}
                                onChange={(e) => setLeagueGroupFilter(league.id, e.target.value || null)}
                                className="w-full px-2 py-1 text-sm border border-gray-300 rounded focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                              >
                                <option value="">Todos os jogadores</option>
                                <option value="A">Apenas Grupo A</option>
                                <option value="B">Apenas Grupo B</option>
                              </select>
                              <p className="text-xs text-gray-500 mt-1">
                                Ex: Liga feminina = Grupo A, Liga masculina = Grupo B
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className="text-sm text-gray-500 italic">Nenhuma liga ativa disponivel</p>
            )}
            <p className="text-xs text-gray-500 mt-1">
              Associe este torneio a uma ou mais ligas para contribuir para as classificacoes
            </p>
          </div>

          {isIndependentOrganizer && (
            <div className="border-t border-gray-200 pt-6 space-y-4">
              <h3 className="text-lg font-semibold text-gray-900 flex items-center gap-2">
                <MapPin className="w-5 h-5 text-blue-600" />
                Local do Torneio
              </h3>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Morada / Local</label>
                <input
                  type="text"
                  value={venueAddress}
                  onChange={(e) => { setVenueAddress(e.target.value); setGeocodingStatus('idle'); }}
                  placeholder="Ex: Pavilhão Municipal, Rua da Escola, Lisboa"
                  className="w-full px-3 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                />
                <p className="text-xs text-gray-500 mt-1">
                  A morada será convertida em coordenadas{formData.visibility === 'public' ? ' para a descoberta por zona' : ''}.
                  {geocodingStatus === 'success' && <span className="text-green-600 ml-1">Localização encontrada.</span>}
                  {geocodingStatus === 'error' && <span className="text-amber-600 ml-1">Morada não encontrada.</span>}
                </p>
              </div>
              {formData.visibility === 'public' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Raio de visibilidade</label>
                  <div className="flex items-center gap-3">
                    <input
                      type="range"
                      min="5"
                      max="200"
                      step="5"
                      value={visibilityRadiusKm}
                      onChange={(e) => setVisibilityRadiusKm(parseInt(e.target.value))}
                      className="flex-1"
                    />
                    <span className="text-sm font-semibold text-gray-700 w-16 text-right">{visibilityRadiusKm} km</span>
                  </div>
                  <p className="text-xs text-gray-500 mt-1">
                    Jogadores até {visibilityRadiusKm} km verão este torneio automaticamente.
                  </p>
                </div>
              )}
            </div>
          )}

          <div className="border-t border-gray-200 pt-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-4">
              {formData.format === 'ladder' ? `${t.tournament.ladderVenuesLabel} *` : 'Clube e Campos'}
            </h3>

            {formData.format === 'ladder' ? (
              <div className="space-y-3">
                <p className="text-xs text-gray-600">{t.tournament.ladderVenuesHint}</p>
                <div className="border border-gray-200 rounded-lg p-3 space-y-2 max-h-64 overflow-y-auto bg-gray-50">
                  {clubs.map((club) => (
                    <label
                      key={club.id}
                      className={`flex items-center gap-3 p-2 rounded-lg cursor-pointer ${
                        selectedClubIds.includes(club.id)
                          ? 'bg-blue-50 border border-blue-200'
                          : 'border border-transparent hover:bg-white'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={selectedClubIds.includes(club.id)}
                        onChange={() => toggleLadderClub(club.id)}
                        className="w-4 h-4 text-blue-600 border-gray-300 rounded"
                      />
                      <span className="text-sm font-medium text-gray-800">
                        {club.name}{club.city ? ` · ${club.city}` : ''}
                      </span>
                    </label>
                  ))}
                </div>
                <p className="text-xs text-green-700 font-medium">
                  {selectedClubIds.length} {t.tournament.ladderClubsSelectedSuffix}
                </p>
              </div>
            ) : (
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">Clube ou Organizador</label>
                {ownerOrganizerName && (
                  <p className="text-xs text-gray-500 mb-2">
                    Organizador do torneio: <span className="font-semibold text-gray-700">{ownerOrganizerName}</span>
                  </p>
                )}
                <select
                  value={selectedHostKey}
                  onChange={(e) => {
                    const key = e.target.value;
                    setSelectedHostKey(key);
                    setSelectedCourtNames([]);
                    setSelectedVenueIds([]);
                    setManualCourtNames([]);
                    setSelectedClubId(key.startsWith('club:') ? key.slice(5) : '');
                  }}
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                >
                  <option value="">{(t.tournament as any).noClubOption || '-- Sem clube (organizador independente) --'}</option>
                  {hostOptions.map((opt) => (
                    <option key={`${opt.kind}:${opt.id}`} value={`${opt.kind}:${opt.id}`}>
                      {opt.kind === 'organizer' ? `Organizador · ${opt.name}` : `Clube · ${opt.name}`}
                    </option>
                  ))}
                </select>
              </div>

              {isOrganizerHost && organizerHostUserId && (
                <OrganizerVenuePicker
                  userId={organizerHostUserId}
                  selectedVenueIds={selectedVenueIds}
                  onChangeVenues={setSelectedVenueIds}
                  selectedCourtNames={selectedCourtNames}
                  onChangeCourts={setSelectedCourtNames}
                  hideCourts={isClubEngineFormat(formData.format)}
                  selectOnly
                />
              )}

              {!isOrganizerHost && selectedClubId && clubCourts.length > 0 && !isClubEngineFormat(formData.format) && (
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <label className="block text-sm font-medium text-gray-700">Campos do Torneio</label>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={selectAllCourts}
                        className="text-xs text-blue-600 hover:text-blue-800"
                      >
                        Selecionar todos
                      </button>
                      <span className="text-gray-300">|</span>
                      <button
                        type="button"
                        onClick={clearCourtSelection}
                        className="text-xs text-gray-600 hover:text-gray-800"
                      >
                        Limpar
                      </button>
                    </div>
                  </div>
                  <div className="border border-gray-300 rounded-lg p-3 space-y-2 bg-gray-50">
                    {clubCourts.map((court) => (
                      <label
                        key={court.id}
                        className={`flex items-center gap-3 p-2 rounded cursor-pointer transition-colors ${
                          selectedCourtNames.includes(court.name)
                            ? 'bg-blue-50 border border-blue-200'
                            : 'hover:bg-white'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={selectedCourtNames.includes(court.name)}
                          onChange={() => toggleCourtSelection(court.name)}
                          className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-2 focus:ring-blue-500"
                        />
                        <span className="text-sm text-gray-700 font-medium">{court.name}</span>
                        <span className={`text-xs px-2 py-0.5 rounded-full ${
                          court.type === 'indoor'
                            ? 'bg-blue-100 text-blue-700'
                            : court.type === 'outdoor'
                            ? 'bg-green-100 text-green-700'
                            : 'bg-yellow-100 text-yellow-700'
                        }`}>
                          {court.type}
                        </span>
                      </label>
                    ))}
                  </div>
                  <p className="text-xs text-gray-500 mt-1">
                    {selectedCourtNames.length} campo(s) selecionado(s)
                  </p>
                </div>
              )}

              {!isOrganizerHost && selectedClubId && clubCourts.length === 0 && !isClubEngineFormat(formData.format) && (
                <p className="text-sm text-amber-600 bg-amber-50 p-3 rounded-lg">
                  Este clube nao tem campos configurados. Configure os campos na gestao do clube.
                </p>
              )}

              {!isOrganizerHost && selectedClubId && formData.format === 'club_league' && (
                <p className="text-xs text-emerald-800 bg-emerald-50 p-3 rounded-lg">
                  Liga de Clubes: os jogos e horários definem-se depois no calendário da liga.
                </p>
              )}

              {!isOrganizerHost && selectedClubId && formData.format === 'club_tournament' && (
                <p className="text-sm text-emerald-800 bg-emerald-50 p-3 rounded-lg">
                  {t.tournament.clubTournamentVenueHint}
                </p>
              )}

              {!isOrganizerHost && !selectedClubId && !isClubEngineFormat(formData.format) && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">
                    {(t.tournament as any).manualCourts || 'Campos do Torneio'} *
                  </label>
                  <p className="text-xs text-gray-500 mb-3">
                    {(t.tournament as any).manualCourtsHint || 'Adicione os campos onde o torneio vai decorrer.'}
                  </p>
                  {manualCourtNames.length > 0 && (
                    <div className="space-y-2 mb-3">
                      {manualCourtNames.map((name, idx) => (
                        <div key={idx} className="flex items-center gap-2">
                          <input
                            type="text"
                            value={name}
                            onChange={(e) => {
                              const updated = [...manualCourtNames];
                              updated[idx] = e.target.value;
                              setManualCourtNames(updated);
                            }}
                            className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                          />
                          <button
                            type="button"
                            onClick={() => setManualCourtNames(prev => prev.filter((_, i) => i !== idx))}
                            className="p-2 text-red-500 hover:bg-red-50 rounded-lg transition"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={newCourtName}
                      onChange={(e) => setNewCourtName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && newCourtName.trim()) {
                          e.preventDefault();
                          setManualCourtNames(prev => [...prev, newCourtName.trim()]);
                          setNewCourtName('');
                        }
                      }}
                      placeholder={(t.tournament as any).courtNamePlaceholder || 'Nome do campo (ex: Campo 1)'}
                      className="flex-1 px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (newCourtName.trim()) {
                          setManualCourtNames(prev => [...prev, newCourtName.trim()]);
                          setNewCourtName('');
                        }
                      }}
                      className="px-3 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition text-sm font-medium flex items-center gap-1"
                    >
                      <Plus className="w-4 h-4" />
                      {(t.tournament as any).addCourt || 'Adicionar'}
                    </button>
                  </div>
                  {manualCourtNames.length > 0 && (
                    <p className="text-xs text-green-600 mt-2 font-medium">
                      {manualCourtNames.length} campo(s) adicionado(s)
                    </p>
                  )}
                </div>
              )}
            </div>
            )}
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">{t.tournament.imageUrl}</label>

            {imagePreview ? (
              <div className="relative">
                <img src={imagePreview} alt="Preview" className="w-full h-48 object-cover rounded-lg" />
                <button
                  type="button"
                  onClick={() => {
                    setImageFile(null);
                    setImagePreview('');
                    setFormData({ ...formData, image_url: '' });
                  }}
                  className="absolute top-2 right-2 bg-red-500 text-white p-2 rounded-full hover:bg-red-600 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <label className="flex flex-col items-center justify-center w-full h-48 border-2 border-gray-300 border-dashed rounded-lg cursor-pointer bg-gray-50 hover:bg-gray-100 transition-colors">
                <div className="flex flex-col items-center justify-center pt-5 pb-6">
                  <Upload className="w-10 h-10 text-gray-400 mb-3" />
                  <p className="mb-2 text-sm text-gray-500">
                    <span className="font-semibold">Click to upload</span> or drag and drop
                  </p>
                  <p className="text-xs text-gray-500">PNG, JPG ate 2MB (comprimido automaticamente)</p>
                </div>
                <input
                  type="file"
                  className="hidden"
                  accept="image/*"
                  onChange={handleImageChange}
                />
              </label>
            )}
            <p className="text-xs text-gray-500 mt-1">{t.tournament.imageUrlHelper}</p>
          </div>

          {needsTimes && dailySchedules.length > 0 && (
            <div className="bg-gray-50 border border-gray-200 rounded-lg p-4">
              <h3 className="text-sm font-semibold text-gray-700 mb-3">{t.tournament.customizeSchedule}</h3>
              <p className="text-xs text-gray-600 mb-3">{t.tournament.customizeScheduleHelper}</p>
              <div className="space-y-2 max-h-[400px] overflow-y-auto">
                {dailySchedules.map((schedule, index) => {
                  const allCourtNames = selectedClubId ? selectedCourtNames : manualCourtNames;
                  const dayCourtNames = schedule.court_names || allCourtNames;
                  const isExpanded = expandedDayIndex === index;
                  const hasCustomCourts = !!schedule.court_names && schedule.court_names.length > 0;
                  return (
                    <div key={index} className="bg-white rounded border border-gray-200">
                      <div className="grid grid-cols-3 gap-2 items-center p-2">
                        <div className="text-sm font-medium text-gray-700">
                          {(() => {
                            const d = new Date(schedule.date + 'T00:00:00');
                            return `${String(d.getDate()).padStart(2, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${d.getFullYear()}`;
                          })()}
                        </div>
                        <TimeInput24h
                          value={schedule.start_time}
                          onChange={(value) => {
                            const updated = [...dailySchedules];
                            updated[index] = { ...updated[index], start_time: value };
                            setDailySchedules(updated);
                          }}
                        />
                        <TimeInput24h
                          value={schedule.end_time}
                          onChange={(value) => {
                            const updated = [...dailySchedules];
                            updated[index] = { ...updated[index], end_time: value };
                            setDailySchedules(updated);
                          }}
                        />
                      </div>
                      {(clubCourts.length > 0 || manualCourtNames.length > 0) && (
                        <div className="px-2 pb-2">
                          <button
                            type="button"
                            onClick={() => setExpandedDayIndex(isExpanded ? null : index)}
                            className={`text-xs px-2 py-1 rounded transition-colors ${
                              hasCustomCourts
                                ? 'text-blue-700 bg-blue-50 hover:bg-blue-100'
                                : 'text-gray-500 hover:text-gray-700 hover:bg-gray-100'
                            }`}
                          >
                            {hasCustomCourts
                              ? `Campos: ${dayCourtNames.length} personalizados`
                              : `Campos: ${allCourtNames.length} (global)`
                            }
                            <span className="ml-1">{isExpanded ? '▲' : '▼'}</span>
                          </button>
                          {isExpanded && (
                            <div className="mt-2 p-2 bg-gray-50 rounded border border-gray-100">
                              <div className="flex items-center justify-between mb-2">
                                <span className="text-xs font-medium text-gray-600">Campos para este dia</span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const updated = [...dailySchedules];
                                    updated[index] = { ...updated[index], court_names: undefined };
                                    setDailySchedules(updated);
                                  }}
                                  className="text-xs text-gray-500 hover:text-gray-700"
                                >
                                  Usar global
                                </button>
                              </div>
                              <div className="space-y-1">
                                {(selectedClubId ? clubCourts.map(c => ({ name: c.name, type: c.type })) : manualCourtNames.map(n => ({ name: n, type: '' }))).map((court) => (
                                  <label
                                    key={court.name}
                                    className={`flex items-center gap-2 p-1.5 rounded cursor-pointer text-xs transition-colors ${
                                      dayCourtNames.includes(court.name)
                                        ? 'bg-blue-50 border border-blue-200'
                                        : 'hover:bg-white border border-transparent'
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={dayCourtNames.includes(court.name)}
                                      onChange={() => {
                                        const updated = [...dailySchedules];
                                        const currentCourts = updated[index].court_names || [...allCourtNames];
                                        const newCourts = currentCourts.includes(court.name)
                                          ? currentCourts.filter(n => n !== court.name)
                                          : [...currentCourts, court.name];
                                        updated[index] = { ...updated[index], court_names: newCourts };
                                        setDailySchedules(updated);
                                      }}
                                      className="w-3.5 h-3.5 text-blue-600 border-gray-300 rounded"
                                    />
                                    <span className="text-gray-700">{court.name}</span>
                                    {court.type && <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${
                                      court.type === 'indoor'
                                        ? 'bg-blue-100 text-blue-700'
                                        : court.type === 'outdoor'
                                        ? 'bg-green-100 text-green-700'
                                        : 'bg-yellow-100 text-yellow-700'
                                    }`}>
                                      {court.type}
                                    </span>}
                                  </label>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="bg-gray-50 border border-gray-200 rounded-lg p-4">
            <h3 className="text-base font-semibold text-gray-900 mb-3">Preço de Inscrição</h3>
            <p className="text-xs text-gray-500 mb-4">Defina preços diferenciados para membros e não-membros do clube</p>
            
            <div className="grid grid-cols-2 gap-4 mb-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Preço Membros (€)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={formData.member_price}
                  onChange={(e) =>
                    setFormData({ ...formData, member_price: parseFloat(e.target.value) || 0 })
                  }
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  placeholder="0.00"
                />
                <p className="text-xs text-gray-500 mt-1">Preço para membros do clube</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  Preço Não-Membros (€)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={formData.non_member_price}
                  onChange={(e) =>
                    setFormData({ ...formData, non_member_price: parseFloat(e.target.value) || 0 })
                  }
                  className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                  placeholder="0.00"
                />
                <p className="text-xs text-gray-500 mt-1">Preço para não-membros</p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              <input
                type="checkbox"
                id="edit_allow_club_payment"
                checked={formData.allow_club_payment}
                onChange={(e) => setFormData({ ...formData, allow_club_payment: e.target.checked })}
                className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-2 focus:ring-blue-500"
              />
              <label htmlFor="edit_allow_club_payment" className="text-sm font-medium text-gray-700">
                Permitir pagamento no clube
              </label>
            </div>
            <p className="text-xs text-gray-500 mt-1 ml-7">
              Se ativo, os jogadores podem escolher pagar no local em vez de pagar online. Pode marcar o pagamento como pago na lista de inscritos deste torneio.
            </p>

            <div className="flex items-center gap-3 mt-3">
              <input
                type="checkbox"
                id="edit_has_dinner_option"
                checked={formData.has_dinner_option}
                onChange={(e) => setFormData({ ...formData, has_dinner_option: e.target.checked })}
                className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-2 focus:ring-blue-500"
              />
              <label htmlFor="edit_has_dinner_option" className="text-sm font-medium text-gray-700">
                🍽️ Opção de jantar
              </label>
            </div>
            <p className="text-xs text-gray-500 mt-1 ml-7">
              Se ativo, os jogadores podem indicar na inscrição se querem jantar.
            </p>
          </div>

          <div className="border-t border-gray-200 pt-6">
            <h3 className="text-lg font-semibold text-gray-900 mb-4">{t.tournament.publicRegistrationSettings}</h3>

            <div className="space-y-4">
              {/* Visibility selector */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  {t.tournament.visibility || 'Visibilidade'}
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, visibility: 'public' })}
                    className={`py-2.5 px-3 rounded-lg text-sm font-medium border transition-colors ${
                      formData.visibility === 'public'
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                    }`}
                  >
                    {t.tournament.visibilityPublic || 'Na minha zona'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, visibility: 'players_only' })}
                    className={`py-2.5 px-3 rounded-lg text-sm font-medium border transition-colors ${
                      formData.visibility === 'players_only'
                        ? 'bg-blue-600 text-white border-blue-600'
                        : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                    }`}
                  >
                    {t.tournament.visibilityPlayersOnly || 'Só os meus jogadores'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setFormData({ ...formData, visibility: 'invite_only' })}
                    className={`py-2.5 px-3 rounded-lg text-sm font-medium border transition-colors ${
                      formData.visibility === 'invite_only'
                        ? 'bg-amber-600 text-white border-amber-600'
                        : 'bg-white text-gray-700 border-gray-300 hover:bg-gray-50'
                    }`}
                  >
                    {t.tournament.visibilityInviteOnly || 'Por Convite'}
                  </button>
                </div>
                <p className="text-xs text-gray-500 mt-1.5">
                  {formData.visibility === 'invite_only'
                    ? (t.tournament.visibilityInviteOnlyHelper || 'Apenas jogadores convidados verão este torneio na app Player.')
                    : formData.visibility === 'players_only'
                      ? (t.tournament.visibilityPlayersOnlyHelper || 'Apenas contactos da tua lista de jogadores vêem este torneio.')
                      : (t.tournament.visibilityPublicHelper || 'Jogadores na zona do local vêem este torneio automaticamente.')}
                </p>
              </div>

              {formData.visibility !== 'invite_only' && (
                <>
                  <div className="flex items-center gap-3">
                    <input
                      type="checkbox"
                      id="allow_public_registration"
                      checked={formData.allow_public_registration}
                      onChange={(e) => setFormData({ ...formData, allow_public_registration: e.target.checked })}
                      className="w-4 h-4 text-blue-600 border-gray-300 rounded focus:ring-2 focus:ring-blue-500"
                    />
                    <label htmlFor="allow_public_registration" className="text-sm font-medium text-gray-700">
                      {t.tournament.allowPublicRegistration}
                    </label>
                  </div>
                  <p className="text-xs text-gray-500 -mt-2 ml-7">
                    {t.tournament.allowPublicRegistrationHelper}
                  </p>
                </>
              )}

              {formData.visibility !== 'invite_only' && formData.allow_public_registration && (
                <>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      {t.tournament.registrationDeadline}
                    </label>
                    <input
                      type="date"
                      value={formData.registration_deadline}
                      onChange={(e) => setFormData({ ...formData, registration_deadline: e.target.value })}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                    />
                    <p className="text-xs text-gray-500 mt-1">
                      {t.tournament.registrationDeadlineHelper}
                    </p>
                  </div>

                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-2">
                      {t.tournament.redirectUrl}
                    </label>
                    <input
                      type="url"
                      value={formData.registration_redirect_url}
                      onChange={(e) => setFormData({ ...formData, registration_redirect_url: e.target.value })}
                      className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                      placeholder="https://chat.whatsapp.com/..."
                    />
                    <p className="text-xs text-gray-500 mt-1">
                      {t.tournament.redirectUrlHelper}
                    </p>
                  </div>
                </>
              )}
            </div>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-2">{t.tournament.status} *</label>
            <select
              value={formData.status}
              onChange={(e) =>
                setFormData({
                  ...formData,
                  status: e.target.value as 'draft' | 'active' | 'completed' | 'cancelled',
                })
              }
              className="w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent"
            >
              <option value="draft">{t.status.draft}</option>
              <option value="active">{t.status.active}</option>
              <option value="completed">{t.status.completed}</option>
              <option value="cancelled">{t.status.cancelled}</option>
            </select>
          </div>

          {/* Acções avançadas */}
          <div className="pt-4 border-t border-gray-200">
            <p className="text-xs font-semibold text-gray-500 uppercase mb-2">Acções avançadas</p>
            <button
              type="button"
              disabled
              title="Desativado temporariamente: esta operação reseta contadores e reprocessa ratings de TODOS os torneios da plataforma sem desfazer com segurança os deltas já aplicados anteriormente (duplicava rating a cada execução). Requer correcção arquitetural antes de ser reactivado."
              onClick={() => {
                alert('Esta função foi desativada temporariamente por segurança: recalculava ratings de TODOS os torneios sem desfazer os deltas anteriores, duplicando pontos a cada execução. Contacta o suporte técnico se precisares de recalcular ratings.');
              }}
              className="flex items-center gap-2 px-3 py-2 text-sm bg-gray-300 text-gray-500 rounded-lg cursor-not-allowed opacity-60"
            >
              <TrendingUp className="w-4 h-4" />
              Recalcular TODOS os Torneios (desativado)
            </button>
          </div>

          <div className="flex gap-3 pt-4">
            <button
              type="button"
              onClick={onClose}
              className="flex-1 px-6 py-3 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 transition-colors font-medium"
            >
              {t.button.cancel}
            </button>
            <button
              type="submit"
              disabled={loading}
              className="flex-1 px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 transition-colors font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {loading ? t.message.saving : t.button.saveChanges}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
