import { useState, useRef, useEffect, useCallback } from 'react';
import { Match, Team, Player, IndividualPlayer, Tournament, TournamentCategory, supabase } from '../lib/supabase';
import { ArrowUpDown, Printer, Calendar, Users, Clock, Edit2, LayoutGrid, Sun } from 'lucide-react';
import { useI18n } from '../lib/i18nContext';
import {
  buildCourtsTimelineModel,
  matchGridRowTimestamp,
  timelineDropTimestamp,
  formatGridTimeLabel,
  type DayScheduleWindow,
} from '../lib/courtsGridModel';
import { resolveMatchDurationMinutes, type DurationSource } from '../lib/matchDuration';
import EditMatchScheduleModal from './EditMatchScheduleModal';

type TeamWithPlayers = Team & {
  player1: Player;
  player2: Player;
};

type MatchWithTeams = Match & {
  team1: TeamWithPlayers | null;
  team2: TeamWithPlayers | null;
};

type SortOption = 'time' | 'court' | 'group' | 'courts_grid';

/** Player/team keys that occupy a match (for conflict detection). */
function getMatchOccupantIds(match: MatchWithTeams, isIndividual: boolean): string[] {
  const ids: string[] = [];
  if (isIndividual) {
    const m = match as MatchWithTeams & {
      player1_individual_id?: string | null;
      player2_individual_id?: string | null;
      player3_individual_id?: string | null;
      player4_individual_id?: string | null;
    };
    for (const id of [
      m.player1_individual_id,
      m.player2_individual_id,
      m.player3_individual_id,
      m.player4_individual_id,
    ]) {
      if (id) ids.push(`p:${id}`);
    }
    return ids;
  }

  const pushPlayer = (player: Player | null | undefined) => {
    if (player?.id) ids.push(`p:${player.id}`);
  };
  pushPlayer(match.team1?.player1);
  pushPlayer(match.team1?.player2);
  pushPlayer(match.team2?.player1);
  pushPlayer(match.team2?.player2);
  // Fallback when team nested players are not hydrated yet
  if (ids.length === 0) {
    if (match.team1_id) ids.push(`t:${match.team1_id}`);
    if (match.team2_id) ids.push(`t:${match.team2_id}`);
  }
  return ids;
}

/**
 * Same player/team on two matches with overlapping time windows on different courts.
 * Marks ALL matches involved (both sides). Cancelled / BYE / unscheduled skipped.
 */
function computePlayerConflictMatchIds(
  list: MatchWithTeams[],
  durationOf: (match: MatchWithTeams) => number,
  isIndividual: boolean
): Set<string> {
  type Entry = {
    id: string;
    court: string;
    start: number;
    end: number;
    occupants: string[];
  };

  const entries: Entry[] = [];
  for (const m of list) {
    if (!m.scheduled_time || m.status === 'cancelled') continue;
    const court = (m.court || '').trim();
    if (!court || court === 'BYE') continue;
    const occupants = getMatchOccupantIds(m, isIndividual);
    if (occupants.length === 0) continue;
    const start = new Date(m.scheduled_time).getTime();
    if (Number.isNaN(start)) continue;
    const durationMs = Math.max(1, durationOf(m)) * 60 * 1000;
    entries.push({
      id: m.id,
      court,
      start,
      end: start + durationMs,
      occupants,
    });
  }

  const conflicting = new Set<string>();
  for (let i = 0; i < entries.length; i++) {
    const a = entries[i];
    for (let j = i + 1; j < entries.length; j++) {
      const b = entries[j];
      if (a.court === b.court) continue;
      if (!(a.start < b.end && b.start < a.end)) continue;
      const aSet = new Set(a.occupants);
      if (!b.occupants.some((id) => aSet.has(id))) continue;
      conflicting.add(a.id);
      conflicting.add(b.id);
    }
  }
  return conflicting;
}

type MatchScheduleViewProps = {
  matches: MatchWithTeams[];
  isIndividualRoundRobin: boolean;
  individualPlayers: IndividualPlayer[];
  onMatchClick: (matchId: string) => void;
  categories?: TournamentCategory[];
  showCategoryLabels?: boolean;
  printTitle?: string;
  onScheduleUpdate?: () => void;
  onViewModeChange?: (isGrid: boolean) => void;
  controlledSortBy?: SortOption;
  onSortByChange?: (sortBy: SortOption) => void;
  matchDurationMinutes?: number;
  knockoutMatchDurationMinutes?: number | null;
  tournamentDurations?: DurationSource | Tournament | null;
  dayStartTime?: string;
  /** Predicted end of the day window (tournament/daily schedule). */
  dayEndTime?: string;
  /** Per-day windows when the tournament uses daily_schedules. */
  dailySchedules?: DayScheduleWindow[];
  /** Court keys (name and/or "1","2"…) that are outdoor. Empty = hide outdoor badges. */
  outdoorCourtKeys?: string[];
  /** Prefer full match list for outdoor counts when `matches` is filtered. */
  outdoorCountMatches?: MatchWithTeams[];
};

export default function MatchScheduleView({
  matches,
  isIndividualRoundRobin,
  individualPlayers,
  onMatchClick,
  categories = [],
  showCategoryLabels = false,
  printTitle,
  onScheduleUpdate,
  onViewModeChange,
  controlledSortBy,
  onSortByChange,
  matchDurationMinutes = 30,
  knockoutMatchDurationMinutes = null,
  tournamentDurations = null,
  dayStartTime = '09:00',
  dayEndTime = '21:00',
  dailySchedules = [],
  outdoorCourtKeys = [],
  outdoorCountMatches,
}: MatchScheduleViewProps) {
  const { t } = useI18n();
  const [internalSortBy, setInternalSortBy] = useState<SortOption>('time');
  const sortBy = controlledSortBy ?? internalSortBy;
  const setSortBy = useCallback((v: SortOption) => {
    setInternalSortBy(v);
    onSortByChange?.(v);
  }, [onSortByChange]);
  const printAreaRef = useRef<HTMLDivElement>(null);
  const [editingMatch, setEditingMatch] = useState<{ id: string; scheduledTime: string; court: string } | null>(null);

  const [localMatches, setLocalMatches] = useState<MatchWithTeams[]>(matches);
  const pendingDropRef = useRef(false);
  useEffect(() => {
    if (pendingDropRef.current) {
      pendingDropRef.current = false;
      return;
    }
    setLocalMatches(matches);
  }, [matches]);

  const durationOfMatch = useCallback((match: MatchWithTeams): number => {
    const category = match.category_id
      ? categories.find((c) => c.id === match.category_id)
      : undefined;
    const tournament: DurationSource = tournamentDurations || {
      match_duration_minutes: matchDurationMinutes,
      knockout_match_duration_minutes: knockoutMatchDurationMinutes,
    };
    return resolveMatchDurationMinutes(match.round, tournament, category, matchDurationMinutes);
  }, [categories, tournamentDurations, matchDurationMinutes, knockoutMatchDurationMinutes]);

  const outdoorKeySet = new Set(
    (outdoorCourtKeys || []).map((k) => k.trim()).filter(Boolean)
  );
  const showOutdoorBadges = outdoorKeySet.size > 0;

  const isOutdoorCourt = (court: string | null | undefined): boolean => {
    if (!court || !showOutdoorBadges) return false;
    return outdoorKeySet.has(court.trim());
  };

  /** teamId or playerId → outdoor match count (all scheduled/completed, excl. bye/cancelled) */
  const outdoorGamesById = (() => {
    const counts = new Map<string, number>();
    if (!showOutdoorBadges) return counts;
    const source = outdoorCountMatches && outdoorCountMatches.length > 0
      ? outdoorCountMatches
      : localMatches;
    const bump = (id: string | null | undefined) => {
      if (!id) return;
      counts.set(id, (counts.get(id) || 0) + 1);
    };
    for (const m of source) {
      if (m.status === 'cancelled') continue;
      if (!isOutdoorCourt(m.court)) continue;
      if (m.court === 'BYE') continue;
      if (isIndividualRoundRobin) {
        bump((m as any).player1_individual_id);
        bump((m as any).player2_individual_id);
        bump((m as any).player3_individual_id);
        bump((m as any).player4_individual_id);
      } else {
        if (m.team1_id && m.team2_id) {
          bump(m.team1_id);
          bump(m.team2_id);
        }
      }
    }
    return counts;
  })();

  const OutdoorBadge = ({ id }: { id: string | null | undefined }) => {
    if (!showOutdoorBadges || !id) return null;
    const n = outdoorGamesById.get(id) || 0;
    return (
      <span
        className="inline-flex items-center gap-0.5 ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-100 text-amber-900 align-middle whitespace-nowrap"
        title={`${n} jogo${n === 1 ? '' : 's'} em campo outdoor`}
      >
        <Sun className="w-3 h-3 print:hidden" />
        <span className="print:inline hidden print:mr-0.5">☀</span>
        {n}
      </span>
    );
  };

  useEffect(() => {
    onViewModeChange?.(sortBy === 'courts_grid');
  }, [sortBy, onViewModeChange]);

  // ── Drag-and-drop state for courts grid ──
  const [dragMatchId, setDragMatchId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{ time: string; court: string } | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const wasDraggedRef = useRef(false);
  const dragMatchIdRef = useRef<string | null>(null);

  /** Same row as the courts grid: the match's scheduled minute. */
  const gridRowTs = useCallback((scheduledTime: string): number => {
    return matchGridRowTimestamp(scheduledTime);
  }, []);

  const handleDragStart = useCallback((e: React.DragEvent, matchId: string) => {
    e.dataTransfer.setData('text/plain', matchId);
    e.dataTransfer.effectAllowed = 'move';
    dragMatchIdRef.current = matchId;
    setDragMatchId(matchId);
    setIsDragging(true);
    wasDraggedRef.current = true;
  }, []);

  const handleDragEnd = useCallback(() => {
    dragMatchIdRef.current = null;
    setDragMatchId(null);
    setDropTarget(null);
    setIsDragging(false);
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent, time: string, court: string) => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    setDropTarget((prev) => (prev?.time === time && prev?.court === court ? prev : { time, court }));
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    // Não limpar ao passar de célula → card filha (senão o drop falha)
    const related = e.relatedTarget as Node | null;
    if (related && (e.currentTarget as Node).contains(related)) return;
    setDropTarget(null);
  }, []);

  const moveMatchTo = useCallback(async (matchId: string, targetTime: string, targetCourt: string) => {
    setDropTarget(null);
    setIsDragging(false);
    dragMatchIdRef.current = null;
    setDragMatchId(null);
    if (!matchId) return;

    const draggedMatch = localMatches.find(m => m.id === matchId);
    if (!draggedMatch?.scheduled_time) return;

    const targetCourtTrim = targetCourt.trim();
    const targetSlotTs = matchGridRowTimestamp(targetTime);
    const draggedSlotTs = gridRowTs(draggedMatch.scheduled_time);
    const prevCourt = (draggedMatch.court || '').trim();
    const sameSlot = draggedSlotTs === targetSlotTs;
    const samePosition = sameSlot && prevCourt === targetCourtTrim;
    if (samePosition) return;

    // Puxar para baixo no mesmo campo: o jogo e todos os seguintes desse campo
    // avançam o mesmo intervalo. A troca não se aplica neste caso.
    const shiftLaterOnCourt = prevCourt === targetCourtTrim && targetSlotTs > draggedSlotTs;
    if (shiftLaterOnCourt) {
      const deltaMs = targetSlotTs - draggedSlotTs;
      const shifted = localMatches.filter((m) => {
        if (!m.scheduled_time) return false;
        if ((m.court || '').trim() !== prevCourt) return false;
        return gridRowTs(m.scheduled_time) >= draggedSlotTs;
      });
      const nextById = new Map(
        shifted.map((m) => [
          m.id,
          new Date(new Date(m.scheduled_time as string).getTime() + deltaMs).toISOString(),
        ]),
      );
      const previousById = new Map(shifted.map((m) => [m.id, m.scheduled_time as string]));

      pendingDropRef.current = true;
      setLocalMatches((prev) => prev.map((m) => {
        const nextTime = nextById.get(m.id);
        return nextTime ? { ...m, scheduled_time: nextTime } : m;
      }));

      try {
        for (const match of shifted) {
          const nextTime = nextById.get(match.id);
          if (!nextTime) continue;
          const { error } = await supabase.from('matches').update({
            scheduled_time: nextTime,
          }).eq('id', match.id);
          if (error) throw error;
        }
        onScheduleUpdate?.();
      } catch (err) {
        console.error('Drag-drop shift failed:', err);
        pendingDropRef.current = false;
        setLocalMatches((prev) => prev.map((m) => {
          const prevTimeForMatch = previousById.get(m.id);
          return prevTimeForMatch ? { ...m, scheduled_time: prevTimeForMatch } : m;
        }));
        alert('Erro ao mover o jogo. Tente novamente.');
      }
      return;
    }

    // Parceiro de swap: mesmo minuto da grelha + mesmo campo
    const existingMatch = localMatches.find(m => {
      if (m.id === matchId || !m.scheduled_time) return false;
      if ((m.court || '').trim() !== targetCourtTrim) return false;
      const start = gridRowTs(m.scheduled_time);
      const end = start + durationOfMatch(m) * 60000;
      return targetSlotTs >= start && targetSlotTs < end;
    });

    const prevTime = draggedMatch.scheduled_time;
    // No mesmo horário, só troca o campo (mantém scheduled_time original).
    // Noutro horário, troca tempo+campo (usa o timestamp do slot da grelha).
    const draggedNewTime = sameSlot ? prevTime : (existingMatch?.scheduled_time || targetTime);
    const existingNewTime = sameSlot
      ? existingMatch?.scheduled_time || prevTime
      : prevTime;
    const existingNewCourt = prevCourt;

    pendingDropRef.current = true;
    setLocalMatches(prev => prev.map(m => {
      if (m.id === matchId) {
        return { ...m, scheduled_time: draggedNewTime, court: targetCourtTrim };
      }
      if (existingMatch && m.id === existingMatch.id) {
        return { ...m, scheduled_time: existingNewTime!, court: existingNewCourt };
      }
      return m;
    }));

    try {
      if (existingMatch) {
        const { error: e1 } = await supabase.from('matches').update({
          scheduled_time: existingNewTime,
          court: existingNewCourt,
        }).eq('id', existingMatch.id);
        if (e1) throw e1;
      }

      const { error: e2 } = await supabase.from('matches').update({
        scheduled_time: draggedNewTime,
        court: targetCourtTrim,
      }).eq('id', matchId);
      if (e2) throw e2;

      onScheduleUpdate?.();
    } catch (err) {
      console.error('Drag-drop update failed:', err);
      pendingDropRef.current = false;
      setLocalMatches(prev => prev.map(m => {
        if (m.id === matchId) return { ...m, scheduled_time: prevTime, court: prevCourt };
        if (existingMatch && m.id === existingMatch.id) {
          return {
            ...m,
            scheduled_time: existingMatch.scheduled_time,
            court: existingMatch.court,
          };
        }
        return m;
      }));
      alert('Erro ao mover o jogo. Tente novamente.');
    }
  }, [localMatches, onScheduleUpdate, gridRowTs, durationOfMatch]);

  const handleDrop = useCallback(async (e: React.DragEvent, targetTime: string, targetCourt: string) => {
    e.preventDefault();
    e.stopPropagation();
    const matchId = e.dataTransfer.getData('text/plain') || dragMatchIdRef.current;
    if (!matchId) return;
    await moveMatchTo(matchId, targetTime, targetCourt);
  }, [moveMatchTo]);

  const pointerDragRef = useRef<{
    matchId: string;
    pointerId: number;
    startX: number;
    startY: number;
    active: boolean;
    holdTimer: number | null;
  } | null>(null);

  const dropFromPoint = (clientX: number, clientY: number): { time: string; court: string } | null => {
    const stack = document.elementsFromPoint(clientX, clientY);
    const column = stack
      .map((node) => (node instanceof Element ? node.closest('[data-court-column]') : null))
      .find((node): node is HTMLElement => node instanceof HTMLElement);
    if (!column) return null;
    const court = column.dataset.courtColumn || '';
    const dayStartTs = Number(column.dataset.dayStart);
    const pxPerHour = Number(column.dataset.pxPerHour);
    if (!court || !Number.isFinite(dayStartTs) || !Number.isFinite(pxPerHour)) return null;
    const rect = column.getBoundingClientRect();
    const time = new Date(timelineDropTimestamp(dayStartTs, clientY - rect.top, pxPerHour)).toISOString();
    return { time, court };
  };

  const beginPointerDrag = (matchId: string) => {
    const session = pointerDragRef.current;
    if (!session || session.active) return;
    session.active = true;
    dragMatchIdRef.current = matchId;
    setDragMatchId(matchId);
    setIsDragging(true);
    wasDraggedRef.current = true;
  };

  const endPointerDrag = () => {
    const session = pointerDragRef.current;
    if (session?.holdTimer != null) window.clearTimeout(session.holdTimer);
    pointerDragRef.current = null;
  };

  const getCategoryColor = (categoryId: string): string => {
    const categoryColors: { [key: string]: string } = {};
    const colors = [
      '#3B82F6',
      '#10B981',
      '#F59E0B',
      '#EF4444',
      '#8B5CF6',
      '#EC4899',
      '#14B8A6',
      '#F97316',
      '#6366F1',
      '#84CC16'
    ];

    categories.forEach((cat, idx) => {
      categoryColors[cat.id] = colors[idx % colors.length];
    });

    return categoryColors[categoryId] || '#6B7280';
  };

  const getPlayerName = (playerId: string | null): string => {
    if (!playerId) return 'TBD';
    const player = individualPlayers.find(p => p.id === playerId);
    return player?.name || 'TBD';
  };

  const getMatchScore = (match: MatchWithTeams): string => {
    if (match.status !== 'completed') return '-';
    const team1Total = (match.team1_score_set1 || 0) + (match.team1_score_set2 || 0) + (match.team1_score_set3 || 0);
    const team2Total = (match.team2_score_set1 || 0) + (match.team2_score_set2 || 0) + (match.team2_score_set3 || 0);
    return `${team1Total} - ${team2Total}`;
  };

  const matchHasResult = (match: MatchWithTeams): boolean => {
    if (match.status === 'completed' || match.winner_id) return true;
    const games = [
      match.team1_score_set1, match.team2_score_set1,
      match.team1_score_set2, match.team2_score_set2,
      match.team1_score_set3, match.team2_score_set3,
    ];
    return games.some((value) => Number(value) > 0);
  };

  const gridScoreLabel = (match: MatchWithTeams): string | null => {
    if (!matchHasResult(match)) return null;
    const team1Total = (match.team1_score_set1 || 0) + (match.team1_score_set2 || 0) + (match.team1_score_set3 || 0);
    const team2Total = (match.team2_score_set1 || 0) + (match.team2_score_set2 || 0) + (match.team2_score_set3 || 0);
    return `${team1Total} - ${team2Total}`;
  };

  const teamPlayerLine = (team: TeamWithPlayers | null | undefined): string => {
    const names = [team?.player1?.name, team?.player2?.name].filter(Boolean);
    return names.join(' / ');
  };

  const sortMatches = (matchesToSort: MatchWithTeams[]): MatchWithTeams[] => {
    const sorted = [...matchesToSort];

    switch (sortBy) {
      case 'time':
        return sorted.sort((a, b) =>
          new Date(a.scheduled_time || 0).getTime() - new Date(b.scheduled_time || 0).getTime()
        );
      case 'court':
        return sorted.sort((a, b) => {
          const cA = a.court || '';
          const cB = b.court || '';
          const cmp = cA.localeCompare(cB, undefined, { numeric: true });
          if (cmp !== 0) return cmp;
          return new Date(a.scheduled_time || 0).getTime() - new Date(b.scheduled_time || 0).getTime();
        });
      case 'group':
        return sorted.sort((a, b) => {
          const getGroupName = (match: MatchWithTeams) => {
            if (match.team1?.group_name) return match.team1.group_name;
            if (match.round.startsWith('group_')) return match.round.replace('group_', '');
            return 'No Group';
          };
          const groupA = getGroupName(a);
          const groupB = getGroupName(b);
          if (groupA !== groupB) return groupA.localeCompare(groupB);
          return a.match_number - b.match_number;
        });
      default:
        return sorted;
    }
  };

  const groupMatchesByCourt = (matchesToGroup: MatchWithTeams[]) => {
    const grouped = new Map<string, MatchWithTeams[]>();
    matchesToGroup.forEach(match => {
      const court = match.court || 'No Court';
      if (!grouped.has(court)) {
        grouped.set(court, []);
      }
      grouped.get(court)!.push(match);
    });

    const sortedCourts = Array.from(grouped.keys()).sort((a, b) => {
      if (a === 'No Court') return 1;
      if (b === 'No Court') return -1;
      return parseInt(a) - parseInt(b);
    });

    return sortedCourts.map(court => ({
      court,
      matches: grouped.get(court)!.sort((a, b) =>
        new Date(a.scheduled_time || 0).getTime() - new Date(b.scheduled_time || 0).getTime()
      )
    }));
  };

  const groupMatchesByGroup = (matchesToGroup: MatchWithTeams[]) => {
    const grouped = new Map<string, MatchWithTeams[]>();
    matchesToGroup.forEach(match => {
      let groupName = 'No Group';
      if (match.team1?.group_name) {
        groupName = `Group ${match.team1.group_name}`;
      } else if (match.round.startsWith('group_')) {
        groupName = `Group ${match.round.replace('group_', '')}`;
      }
      if (!grouped.has(groupName)) {
        grouped.set(groupName, []);
      }
      grouped.get(groupName)!.push(match);
    });

    const sortedGroups = Array.from(grouped.keys()).sort((a, b) => {
      const matchesA = grouped.get(a)!;
      const matchesB = grouped.get(b)!;
      const firstTimeA = matchesA.reduce((min, m) => {
        if (!m.scheduled_time) return min;
        return min ? (m.scheduled_time < min ? m.scheduled_time : min) : m.scheduled_time;
      }, null as string | null);
      const firstTimeB = matchesB.reduce((min, m) => {
        if (!m.scheduled_time) return min;
        return min ? (m.scheduled_time < min ? m.scheduled_time : min) : m.scheduled_time;
      }, null as string | null);
      if (!firstTimeA && !firstTimeB) return a.localeCompare(b);
      if (!firstTimeA) return 1;
      if (!firstTimeB) return -1;
      return firstTimeA.localeCompare(firstTimeB);
    });
    return sortedGroups.map(groupName => ({
      group: groupName,
      matches: grouped.get(groupName)!.sort((a, b) => {
        if (a.scheduled_time && b.scheduled_time) {
          return a.scheduled_time.localeCompare(b.scheduled_time);
        }
        return a.match_number - b.match_number;
      })
    }));
  };

  const groupMatchesByDay = (matchesToGroup: MatchWithTeams[]) => {
    const grouped = new Map<string, MatchWithTeams[]>();
    matchesToGroup.forEach(match => {
      if (!match.scheduled_time) {
        const key = 'Not Scheduled';
        if (!grouped.has(key)) {
          grouped.set(key, []);
        }
        grouped.get(key)!.push(match);
        return;
      }

      const date = new Date(match.scheduled_time);
      const day = String(date.getDate()).padStart(2, '0');
      const month = String(date.getMonth() + 1).padStart(2, '0');
      const year = date.getFullYear();
      const dayKey = `${day}-${month}-${year}`;

      if (!grouped.has(dayKey)) {
        grouped.set(dayKey, []);
      }
      grouped.get(dayKey)!.push(match);
    });

    const sortedDays = Array.from(grouped.keys()).sort((a, b) => {
      if (a === 'Not Scheduled') return 1;
      if (b === 'Not Scheduled') return -1;
      const dateA = grouped.get(a)![0].scheduled_time;
      const dateB = grouped.get(b)![0].scheduled_time;
      return new Date(dateA || 0).getTime() - new Date(dateB || 0).getTime();
    });

    return sortedDays.map(day => ({
      day,
      matches: grouped.get(day)!.sort((a, b) =>
        new Date(a.scheduled_time || 0).getTime() - new Date(b.scheduled_time || 0).getTime()
      )
    }));
  };

  const groupMatchesByPhase = (matchesToGroup: MatchWithTeams[]) => {
    const groupStage: MatchWithTeams[] = [];
    const knockoutStage: MatchWithTeams[] = [];

    matchesToGroup.forEach(match => {
      // Check if this is a group stage match
      const isGroupStage = match.round.startsWith('group_') || match.team1?.group_name;

      if (isGroupStage) {
        groupStage.push(match);
      } else {
        knockoutStage.push(match);
      }
    });

    return { groupStage, knockoutStage };
  };

  const getKnockoutRoundLabel = (round: string): string => {
    if (round?.startsWith('swiss_r')) {
      const n = parseInt(round.replace('swiss_r', ''), 10);
      return (t.tournament.swissRoundLabel || 'Suíço R{n}').replace('{n}', String(n));
    }
    const roundLabels: { [key: string]: string } = {
      'final': t.bracket?.final || 'Final',
      'semi_final': t.bracket?.semiFinal || 'Semi-Final',
      'semifinal': t.bracket?.semiFinal || 'Semi-Final',
      'quarterfinal': t.bracket?.quarterFinal || 'Quarter-Final',
      'quarter_final': t.bracket?.quarterFinal || 'Quarter-Final',
      'consolation': 'Consolation',
      'round_of_16': t.bracket?.round16 || 'Round of 16',
      'round_16': t.bracket?.round16 || 'Round of 16',
      'cuadro_b_round_of_16': 'Cuadro B · Oitavos',
      'cuadro_b_quarter_final': 'Cuadro B · Quartos',
      'cuadro_b_semi_final': 'Cuadro B · Meias',
      'cuadro_b_final': 'Cuadro B · Final',
      'round_32': t.bracket?.round32 || 'Round of 32',
      '1st_semifinal': 'Semi-Final (1-4)',
      '3rd_place': '3rd/4th Place',
      '5th_semifinal': 'Semi-Final (5-8)',
      '5th_place': '5th/6th Place',
      '7th_place': '7th/8th Place',
      '9th_semifinal': 'Semi-Final (9-12)',
      '9th_place': '9th/10th Place',
      '11th_place': '11th/12th Place',
      '13th_semifinal': 'Semi-Final (13-16)',
      '13th_place': '13th/14th Place',
      '15th_place': '15th/16th Place',
      '17th_semifinal': 'Semi-Final (17-20)',
      '17th_place': '17th/18th Place',
      '19th_place': '19th/20th Place',
      '21st_semifinal': 'Semi-Final (21-24)',
      '21st_place': '21st/22nd Place',
      '23rd_place': '23rd/24th Place',
      // Playoffs Cruzados
      'crossed_r1_j1': isDirectCrossedSemifinals ? 'Meia-Final 1' : 'Quarto-Final 1',
      'crossed_r1_j2': isDirectCrossedSemifinals ? 'Meia-Final 2' : 'Quarto-Final 2',
      'crossed_r1_j3': 'Quarto-Final 3',
      'crossed_r2_j4': 'Meia-Final 1',
      'crossed_r2_j5': 'Meia-Final 2',
      'crossed_r2_j6': '5°/6° Lugar',
      'crossed_r3_j7': 'FINAL',
      'crossed_r3_j8': '3°/4° Lugar',
      // Playoffs Cruzados (equipas) - novos nomes
      'crossed_r1_j4': 'Quarto-Final 4',
      'crossed_r2_j1': 'Meia-Final 1',
      'crossed_r2_j2': 'Meia-Final 2',
      'crossed_r3_final': 'FINAL',
      'crossed_r3_3rd_place': '3°/4° Lugar',
      'crossed_r4_5th': 'Classificação A',
      'crossed_r5_7th': 'Classificação B',
      'crossed_r6_5th_final': '5°/6° Lugar',
      'crossed_r6_7th_final': '7°/8° Lugar',
    };
    return roundLabels[round] || round;
  };

  const handlePrint = () => {
    const printContent = printAreaRef.current;
    if (!printContent) {
      alert('Print content not found');
      return;
    }
    const title = printTitle || t.match.schedule;

    // Remove any existing print iframe
    const existingIframe = document.getElementById('print-iframe');
    if (existingIframe) {
      existingIframe.remove();
    }

    // Create iframe for printing
    const iframe = document.createElement('iframe');
    iframe.id = 'print-iframe';
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = 'none';
    document.body.appendChild(iframe);

    const iframeDoc = iframe.contentWindow?.document;
    if (!iframeDoc) {
      alert('Failed to create print preview');
      return;
    }

    iframeDoc.open();
    iframeDoc.write(`
      <!DOCTYPE html>
      <html>
        <head>
          <title>${title}</title>
          <style>
            * {
              margin: 0;
              padding: 0;
              box-sizing: border-box;
            }
            body {
              font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
              padding: 25px;
              font-size: 11px;
              line-height: 1.5;
              color: #1f2937;
              background: white;
            }
            h1 {
              font-size: 28px;
              font-weight: 700;
              margin-bottom: 8px;
              color: #111827;
              letter-spacing: -0.5px;
            }
            .subtitle {
              font-size: 13px;
              color: #6b7280;
              margin-bottom: 25px;
              padding-bottom: 15px;
              border-bottom: 2px solid #e5e7eb;
            }
            .space-y-6 {
              display: flex;
              flex-direction: column;
              gap: 20px;
            }
            .bg-white {
              background: white;
              border: 1.5px solid #d1d5db;
              border-radius: 8px;
              padding: 15px;
              page-break-inside: avoid;
            }
            h4 {
              font-size: 18px;
              font-weight: 700;
              margin-bottom: 12px;
              padding-bottom: 8px;
              border-bottom: 2px solid #9ca3af;
              color: #111827;
              display: flex;
              align-items: center;
              gap: 8px;
            }
            .space-y-2 {
              display: flex;
              flex-direction: column;
              gap: 10px;
            }
            .bg-gray-50 {
              background: #f9fafb;
              border: 1px solid #e5e7eb;
              border-radius: 6px;
              padding: 12px;
            }
            button {
              border-left-width: 4px !important;
              -webkit-print-color-adjust: exact !important;
              print-color-adjust: exact !important;
            }
            .flex {
              display: flex;
            }
            .justify-between {
              justify-content: space-between;
            }
            .items-center {
              align-items: center;
            }
            .items-start {
              align-items: flex-start;
            }
            .gap-3 {
              gap: 12px;
            }
            .gap-2 {
              gap: 8px;
            }
            .text-sm {
              font-size: 11px;
            }
            .font-semibold {
              font-weight: 600;
            }
            .font-medium {
              font-weight: 500;
            }
            .text-gray-900 {
              color: #111827;
            }
            .text-gray-700 {
              color: #374151;
            }
            .text-gray-600 {
              color: #4b5563;
            }
            .text-gray-500 {
              color: #6b7280;
            }
            .bg-blue-50 {
              background: #eff6ff;
              padding: 6px 10px;
              border-radius: 4px;
              border: 1px solid #dbeafe;
            }
            .text-blue-700 {
              color: #1d4ed8;
              font-weight: 600;
            }
            .bg-purple-50 {
              background: #faf5ff;
              padding: 6px 10px;
              border-radius: 4px;
              border: 1px solid #e9d5ff;
            }
            .text-purple-700 {
              color: #7e22ce;
              font-weight: 600;
            }
            .bg-green-100 {
              background: #d1fae5;
              padding: 3px 8px;
              border-radius: 3px;
              font-size: 10px;
              font-weight: 600;
            }
            .text-green-800 {
              color: #065f46;
            }
            .bg-blue-100 {
              background: #dbeafe;
              padding: 3px 8px;
              border-radius: 3px;
              font-size: 10px;
              font-weight: 600;
            }
            .text-blue-800 {
              color: #1e40af;
            }
            .mt-2 {
              margin-top: 8px;
            }
            .text-xs {
              font-size: 10px;
            }
            .hidden {
              display: none;
            }
            .print\\:block {
              display: block !important;
            }
            .print-only {
              display: block !important;
            }
            .mb-6 {
              margin-bottom: 24px;
            }
            .mb-2 {
              margin-bottom: 8px;
            }
            .mb-4 {
              margin-bottom: 16px;
            }
            .mb-1 {
              margin-bottom: 4px;
            }
            .mb-8 {
              margin-bottom: 32px;
            }
            h3 {
              font-size: 20px;
              font-weight: 700;
              color: #111827;
              margin-bottom: 16px;
              display: block !important;
            }
            .text-xl {
              font-size: 18px;
            }
            .print\\:hidden {
              display: none !important;
            }
            button {
              all: unset;
              display: block;
              width: 100%;
              cursor: default;
            }
            .w-full {
              width: 100%;
            }
            .border {
              border-width: 1px;
            }
            .border-gray-200 {
              border-color: #e5e7eb;
            }
            .border-gray-300 {
              border-color: #d1d5db;
            }
            .rounded-lg, .rounded {
              border-radius: 6px;
            }
            .rounded-xl {
              border-radius: 12px;
            }
            .p-3 {
              padding: 12px;
            }
            .p-4 {
              padding: 16px;
            }
            .p-2 {
              padding: 8px;
            }
            .text-left {
              text-align: left;
            }
            .text-center {
              text-align: center;
            }
            .text-right {
              text-align: right;
            }
            .print\\:break-inside-avoid {
              break-inside: avoid;
              page-break-inside: avoid;
            }
            .grid {
              display: grid;
            }
            .grid-cols-3 {
              grid-template-columns: repeat(3, minmax(0, 1fr));
            }
            .my-2 {
              margin-top: 8px;
              margin-bottom: 8px;
            }
            .my-1 {
              margin-top: 4px;
              margin-bottom: 4px;
            }
            .space-y-1 > * + * {
              margin-top: 4px;
            }
            .ml-2 {
              margin-left: 8px;
            }
            .ml-1 {
              margin-left: 4px;
            }
            .px-2 {
              padding-left: 8px;
              padding-right: 8px;
            }
            .px-1\\.5 {
              padding-left: 6px;
              padding-right: 6px;
            }
            .py-0\\.5 {
              padding-top: 2px;
              padding-bottom: 2px;
            }
            .text-base {
              font-size: 14px;
            }
            .font-bold {
              font-weight: 700;
            }
            .text-gray-400 {
              color: #9ca3af;
            }
            .bg-gray-100 {
              background: #f3f4f6;
            }
            .text-gray-800 {
              color: #1f2937;
            }
            .w-3 {
              width: 12px;
            }
            .h-3 {
              height: 12px;
            }
            .print\\:w-3 {
              width: 12px;
            }
            .print\\:h-3 {
              height: 12px;
            }
            .print\\:text-xl {
              font-size: 20px !important;
            }
            .print\\:border-b {
              border-bottom-width: 1px !important;
            }
            .print\\:border-gray-400 {
              border-bottom-color: #9ca3af !important;
            }
            .print\\:pb-2 {
              padding-bottom: 8px !important;
            }
            .print\\:mb-6 {
              margin-bottom: 24px !important;
            }
            .print\\:mb-2 {
              margin-bottom: 8px !important;
            }
            .print\\:mb-1 {
              margin-bottom: 4px !important;
            }
            .print\\:mt-1 {
              margin-top: 4px !important;
            }
            .print\\:pt-1 {
              padding-top: 4px !important;
            }
            .print\\:border-t {
              border-top-width: 1px !important;
            }
            .print\\:font-semibold {
              font-weight: 600 !important;
            }
            .print\\:font-bold {
              font-weight: 700 !important;
            }
            svg {
              display: none !important;
            }
            @page {
              size: A4;
              margin: 15mm;
            }
            @media print {
              body {
                padding: 0;
              }
            }
          </style>
        </head>
        <body>
          ${printContent.innerHTML}
        </body>
      </html>
    `);
    iframeDoc.close();

    // Wait for content to load then print
    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();

      // Remove iframe after printing
      setTimeout(() => {
        iframe.remove();
      }, 100);
    }, 250);
  };

  const sortedMatches = sortMatches(localMatches);
  const hasR2Semifinals = localMatches.some(m => m.round === 'crossed_r2_j1' || m.round === 'crossed_r2_j2');
  const isDirectCrossedSemifinals = !hasR2Semifinals;

  // Live conflict set: after drop uses localMatches; while dragging, project target slot.
  const matchesForConflictCheck = (() => {
    if (!dragMatchId || !dropTarget) return localMatches;
    const draggedMatch = localMatches.find((m) => m.id === dragMatchId);
    if (!draggedMatch?.scheduled_time) return localMatches;

    const targetCourtTrim = dropTarget.court.trim();
    const targetSlotTs = matchGridRowTimestamp(dropTarget.time);
    const draggedSlotTs = gridRowTs(draggedMatch.scheduled_time);
    const prevCourt = (draggedMatch.court || '').trim();
    const sameSlot = draggedSlotTs === targetSlotTs;
    const samePosition = sameSlot && prevCourt === targetCourtTrim;
    if (samePosition) return localMatches;

    const existingMatch = localMatches.find((m) => {
      if (m.id === dragMatchId || !m.scheduled_time) return false;
      if ((m.court || '').trim() !== targetCourtTrim) return false;
      const start = gridRowTs(m.scheduled_time);
      const end = start + durationOfMatch(m) * 60000;
      return targetSlotTs >= start && targetSlotTs < end;
    });

    const prevTime = draggedMatch.scheduled_time;
    const draggedNewTime = sameSlot ? prevTime : dropTarget.time;
    const existingNewTime = sameSlot
      ? existingMatch?.scheduled_time || prevTime
      : prevTime;

    return localMatches.map((m) => {
      if (m.id === dragMatchId) {
        return { ...m, scheduled_time: draggedNewTime, court: targetCourtTrim };
      }
      if (existingMatch && m.id === existingMatch.id) {
        return { ...m, scheduled_time: existingNewTime!, court: prevCourt };
      }
      return m;
    });
  })();

  const conflictingMatchIds = computePlayerConflictMatchIds(
    matchesForConflictCheck,
    durationOfMatch,
    isIndividualRoundRobin
  );

  const renderMatchCell = (match: MatchWithTeams, _compact = false) => {
    const categoryColor = match.category_id ? getCategoryColor(match.category_id) : '#6B7280';
    const finishedWithResult = match.status === 'completed' && matchHasResult(match);
    const bgColor = finishedWithResult ? '#e5e7eb' : (match.category_id ? `${categoryColor}18` : '#f3f4f6');
    const roundLabel = getRoundLabel(match);
    const groupLabel = getGroupLabel(match);
    const categoryLabel = getCategoryLabel(match);
    const scoreLabel = gridScoreLabel(match);
    const beingDragged = dragMatchId === match.id;
    const hasPlayerConflict = conflictingMatchIds.has(match.id);

    const side1 = isIndividualRoundRobin
      ? `${getPlayerName((match as any).player1_individual_id)} / ${getPlayerName((match as any).player2_individual_id)}`
      : (match.team1?.name ?? 'TBD');
    const side2 = isIndividualRoundRobin
      ? `${getPlayerName((match as any).player3_individual_id)} / ${getPlayerName((match as any).player4_individual_id)}`
      : (match.team2?.name ?? 'TBD');
    const players1 = isIndividualRoundRobin ? '' : teamPlayerLine(match.team1);
    const players2 = isIndividualRoundRobin ? '' : teamPlayerLine(match.team2);
    const nameClass = finishedWithResult ? 'text-gray-700' : 'text-gray-900';
    const playerClass = finishedWithResult ? 'text-gray-600' : 'text-gray-700';

    return (
      <div
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const el = e.currentTarget;
          const touch = e.pointerType !== 'mouse';
          const holdTimer = touch
            ? window.setTimeout(() => {
                beginPointerDrag(match.id);
                try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
              }, 180)
            : null;
          pointerDragRef.current = {
            matchId: match.id,
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            active: false,
            holdTimer,
          };
          if (!touch) {
            try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          }
        }}
        onPointerMove={(e) => {
          const session = pointerDragRef.current;
          if (!session || session.pointerId !== e.pointerId) return;
          const dist = Math.hypot(e.clientX - session.startX, e.clientY - session.startY);
          if (!session.active) {
            if (session.holdTimer != null) {
              if (dist > 8) {
                window.clearTimeout(session.holdTimer);
                session.holdTimer = null;
                pointerDragRef.current = null;
              }
              return;
            }
            if (dist < 6) return;
            beginPointerDrag(session.matchId);
          }
          e.preventDefault();
          const target = dropFromPoint(e.clientX, e.clientY);
          if (!target) return;
          setDropTarget((prev) => (prev?.time === target.time && prev?.court === target.court ? prev : target));
        }}
        onPointerUp={(e) => {
          const session = pointerDragRef.current;
          if (!session || session.pointerId !== e.pointerId) return;
          const wasActive = session.active;
          const matchId = session.matchId;
          endPointerDrag();
          if (!wasActive) return;
          e.preventDefault();
          const target = dropFromPoint(e.clientX, e.clientY);
          if (target) void moveMatchTo(matchId, target.time, target.court);
          else {
            setDropTarget(null);
            setIsDragging(false);
            setDragMatchId(null);
            dragMatchIdRef.current = null;
          }
        }}
        onPointerCancel={() => {
          endPointerDrag();
          setDropTarget(null);
          setIsDragging(false);
          setDragMatchId(null);
          dragMatchIdRef.current = null;
        }}
        onClick={() => {
          if (wasDraggedRef.current) { wasDraggedRef.current = false; return; }
          onMatchClick(match.id);
        }}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onMatchClick(match.id); }}
        title={hasPlayerConflict ? 'Conflito: o mesmo jogador está em campos diferentes ao mesmo tempo' : undefined}
        className={`h-full w-full p-2 rounded-md border-l-4 cursor-grab active:cursor-grabbing transition text-xs sm:text-sm leading-snug overflow-hidden select-none ${beingDragged ? 'opacity-40 ring-2 ring-blue-500' : ''} ${hasPlayerConflict ? 'ring-2 ring-red-600 border border-red-600 shadow-[0_0_0_1px_rgba(220,38,38,0.35)]' : 'hover:ring-2 hover:ring-blue-400'}`}
        style={{
          borderLeftColor: hasPlayerConflict ? '#dc2626' : (finishedWithResult ? '#6b7280' : categoryColor),
          backgroundColor: bgColor,
          touchAction: 'manipulation',
        }}
      >
        <div className="flex items-start justify-between gap-1 mb-1">
          <span className={`font-bold ${finishedWithResult ? 'text-gray-600' : 'text-gray-700'}`}>
            {match.scheduled_time ? formatGridTimeLabel(new Date(match.scheduled_time).getTime()) : ''} #{match.match_number}
            <span className="font-semibold text-gray-500"> · {durationOfMatch(match)} min</span>
          </span>
          <div className="flex items-center gap-1 shrink-0">
            {scoreLabel && (
              <span className="px-1.5 py-0.5 rounded bg-gray-800 text-white text-sm sm:text-base font-black leading-none tracking-tight tabular-nums whitespace-nowrap">
                {scoreLabel}
              </span>
            )}
            {roundLabel && (
              <span className="px-1 py-0.5 rounded bg-orange-100 text-orange-800 font-semibold text-[10px]">{roundLabel}</span>
            )}
            {categoryLabel && !finishedWithResult && (
              <span className="px-1 py-0.5 rounded font-semibold text-[10px]" style={{ backgroundColor: `${categoryColor}30`, color: categoryColor }}>{categoryLabel}</span>
            )}
          </div>
        </div>
        <p className={`font-semibold ${nameClass}`} title={side1}>
          {side1}
          {!isIndividualRoundRobin && <OutdoorBadge id={match.team1_id} />}
        </p>
        {players1 && (
          <p className={`text-[12px] sm:text-[13px] ${playerClass} break-words`} title={players1}>{players1}</p>
        )}
        <p className="text-center text-gray-400 text-[10px] my-0.5">vs</p>
        <p className={`font-semibold ${nameClass}`} title={side2}>
          {side2}
          {!isIndividualRoundRobin && <OutdoorBadge id={match.team2_id} />}
        </p>
        {players2 && (
          <p className={`text-[12px] sm:text-[13px] ${playerClass} break-words`} title={players2}>{players2}</p>
        )}
        {groupLabel && (
          <span className="inline-block mt-1 px-1 py-0.5 rounded bg-blue-100 text-blue-800 font-semibold text-[10px]">{groupLabel}</span>
        )}
      </div>
    );
  };

  const renderCourtsGrid = (list: MatchWithTeams[]) => {
    const model = buildCourtsTimelineModel(list, {
      dayStartTime,
      dayEndTime,
      dailySchedules,
      durationOf: durationOfMatch,
    });
    if (model.length === 0) {
      return (
        <div className="text-center py-12 text-gray-500">
          <LayoutGrid className="w-12 h-12 mx-auto mb-4 opacity-50" />
          <p>Nenhum jogo agendado para mostrar na grelha.</p>
        </div>
      );
    }

    const dropTimeFromEvent = (e: React.DragEvent, dayStartTs: number, pxPerHour: number) => {
      const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const offsetY = e.clientY - rect.top;
      return new Date(timelineDropTimestamp(dayStartTs, offsetY, pxPerHour)).toISOString();
    };

    return (
      <div className="space-y-8">
        {model.map(({ dayKey, dayLabel, courts, startTs, heightPx, pxPerHour, hours, blocksByCourt }) => {
          const gridTemplate = `minmax(64px, 84px) repeat(${courts.length}, minmax(208px, 1fr))`;
          const spanHours = Math.round(heightPx / pxPerHour);
          return (
            <div key={dayKey} className="bg-white rounded-xl border border-gray-200 shadow-sm">
              <div className="px-3 sm:px-4 py-3 border-b border-gray-200 bg-gray-50 rounded-t-xl flex flex-wrap items-center gap-2">
                <Calendar className="w-5 h-5 text-blue-600" />
                <h4 className="text-base font-semibold text-gray-900 capitalize">{dayLabel}</h4>
                <span className="text-sm text-gray-500">({courts.length} campos · {spanHours} h · escala fixa)</span>
              </div>

              <div className="overflow-x-auto">
                <div style={{ minWidth: `calc(84px + ${courts.length} * 208px)` }}>
                  <div
                    className="grid bg-gray-100 sticky top-0 z-10 border-b border-gray-200 text-xs font-semibold text-gray-700"
                    style={{ gridTemplateColumns: gridTemplate }}
                  >
                    <div className="px-2 py-2 flex items-center justify-center sticky left-0 z-20 bg-gray-100">
                      <Clock className="w-4 h-4 mr-1 text-gray-500" />
                      Hora
                    </div>
                    {courts.map(c => (
                      <div key={c} className="px-2 py-2 text-center border-l border-gray-200 truncate" title={`Campo ${c}`}>
                        Campo {c}
                      </div>
                    ))}
                  </div>

                  <div className="grid" style={{ gridTemplateColumns: gridTemplate }}>
                    <div className="relative bg-white sticky left-0 z-[2]" style={{ height: heightPx }}>
                      {hours.map((hour) => (
                        <div
                          key={hour.ts}
                          className="absolute left-0 right-0 px-1 text-[11px] sm:text-sm font-bold text-gray-800"
                          style={{ top: hour.topPx }}
                        >
                          {hour.label}
                        </div>
                      ))}
                    </div>
                    {courts.map((c) => {
                      const isOver = dropTarget?.court === c;
                      return (
                        <div
                          key={c}
                          data-court-column={c}
                          data-day-start={startTs}
                          data-px-per-hour={pxPerHour}
                          className={`relative border-l border-gray-100 ${isOver ? 'bg-blue-50' : 'bg-white'}`}
                          style={{ height: heightPx }}
                          onDragOver={(e) => handleDragOver(e, dropTimeFromEvent(e, startTs, pxPerHour), c)}
                          onDragLeave={handleDragLeave}
                          onDrop={(e) => handleDrop(e, dropTimeFromEvent(e, startTs, pxPerHour), c)}
                        >
                          {hours.map((hour) => (
                            <div
                              key={hour.ts}
                              className="absolute left-0 right-0 border-t border-gray-200 pointer-events-none"
                              style={{ top: hour.topPx }}
                            />
                          ))}
                          {isOver && dropTarget?.time && (
                            <div
                              className="absolute left-0 right-0 z-[3] pointer-events-none border-t-2 border-blue-600"
                              style={{ top: ((matchGridRowTimestamp(dropTarget.time) - startTs) / 3_600_000) * pxPerHour }}
                            >
                              <span className="absolute left-1 -top-3 px-1 rounded bg-blue-600 text-white text-[10px] font-bold">
                                {formatGridTimeLabel(matchGridRowTimestamp(dropTarget.time))}
                              </span>
                            </div>
                          )}
                          {blocksByCourt[c].map((block) => (
                            <div
                              key={block.match.id}
                              className="absolute left-1 right-1 z-[1]"
                              style={{ top: block.topPx, height: Math.max(36, block.heightPx - 2) }}
                            >
                              {renderMatchCell(block.match, false)}
                            </div>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  const isGridView = sortBy === 'courts_grid';

  const getGroupLabel = (match: MatchWithTeams): string => {
    if (match.team1?.group_name) return `Group ${match.team1.group_name}`;
    if (match.round.startsWith('group_') && match.round !== 'group_stage') {
      return `Group ${match.round.replace('group_', '')}`;
    }
    return '';
  };

  const getCategoryLabel = (match: MatchWithTeams): string => {
    if (!showCategoryLabels || categories.length === 0) return '';
    const category = categories.find(c => c.id === match.category_id);
    return category?.name || '';
  };

  const getRoundLabel = (match: MatchWithTeams): string | null => {
    const round = match.round;
    // Check if it's a knockout round
    if (!round || round.startsWith('group_') || round === 'round_robin') return null;
    if (round.startsWith('swiss_r')) {
      const n = parseInt(round.replace('swiss_r', ''), 10);
      return (t.tournament.swissRoundLabel || 'Suíço R{n}').replace('{n}', String(n));
    }
    
    const roundLabels: { [key: string]: string } = {
      'final': 'Final',
      'semi_final': 'Meia-Final',
      'semifinal': 'Meia-Final',
      'quarterfinal': 'Quartos',
      'quarter_final': 'Quartos',
      'consolation': 'Consolação',
      'cuadro_b_round_of_16': 'Cuadro B · Oitavos',
      'cuadro_b_quarter_final': 'Cuadro B · Quartos',
      'cuadro_b_semi_final': 'Cuadro B · Meias',
      'cuadro_b_final': 'Cuadro B · Final',
      'round_16': 'Oitavos',
      'round_32': '1/16 Final',
      '1st_semifinal': 'Meia-Final (1-4)',
      '3rd_place': '3°/4° Lugar',
      '5th_semifinal': 'Meia-Final (5-8)',
      '5th_place': '5°/6° Lugar',
      '7th_place': '7°/8° Lugar',
      '9th_semifinal': 'Meia-Final (9-12)',
      '9th_place': '9°/10° Lugar',
      '11th_place': '11°/12° Lugar',
      // Playoffs Cruzados - Ronda 1
      'crossed_r1_j1': isDirectCrossedSemifinals ? 'Meia-Final 1' : 'Quarto-Final 1',
      'crossed_r1_j2': isDirectCrossedSemifinals ? 'Meia-Final 2' : 'Quarto-Final 2',
      'crossed_r1_j3': 'Quarto-Final 3',
      // Playoffs Cruzados - Ronda 1 (equipas - quartos)
      'crossed_r1_j4': 'Quarto-Final 4',
      // Playoffs Cruzados - Ronda 2 (Meias-finais)
      'crossed_r2_j1': 'Meia-Final 1',
      'crossed_r2_j2': 'Meia-Final 2',
      'crossed_r2_j4': 'Meia-Final 1',
      'crossed_r2_j5': 'Meia-Final 2',
      'crossed_r2_j6': '5°/6° Lugar',
      // Playoffs Cruzados - Ronda 3 (Finais)
      'crossed_r3_j7': 'FINAL',
      'crossed_r3_j8': '3°/4° Lugar',
      // Playoffs Cruzados - Classificação
      'crossed_r4_5th': 'Classificação A',
      'crossed_r5_7th': 'Classificação B',
      'crossed_r6_5th_final': '5°/6° Lugar',
      'crossed_r6_7th_final': '7°/8° Lugar',
      // Nomes compatibilidade
      'crossed_r2_semifinal1': 'Meia-Final 1',
      'crossed_r2_semifinal2': 'Meia-Final 2',
      'crossed_r2_5th_place': '5°/6° Lugar',
      'crossed_r3_final': 'FINAL',
      'crossed_r3_3rd_place': '3°/4° Lugar',
    };
    return roundLabels[round] || null;
  };

  const renderMatch = (match: MatchWithTeams, showCourt: boolean = true, showGroup: boolean = true) => {
    const groupLabel = getGroupLabel(match);
    const categoryLabel = getCategoryLabel(match);
    const categoryColor = match.category_id ? getCategoryColor(match.category_id) : '#6B7280';
    const roundLabel = getRoundLabel(match);
    
    // Create lighter background color from category color
    const bgColor = match.category_id ? `${categoryColor}15` : '#f9fafb';

    return (
      <div key={match.id} id={`match-${match.id}`} className="relative">
        <div
          onClick={() => onMatchClick(match.id)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onMatchClick(match.id); }}
          className="w-full border-2 rounded-lg p-3 hover:shadow-lg transition-shadow text-left print:break-inside-avoid print:border print:border-gray-300 print:rounded print:p-2 print:mb-2 relative cursor-pointer"
          style={{ 
            borderColor: categoryColor,
            backgroundColor: bgColor
          }}
        >
          {/* Header: Match number + Status + Edit button */}
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs font-bold text-gray-700">
              Jogo #{match.match_number}
              {roundLabel && (
                <span className="ml-2 px-2 py-0.5 bg-orange-100 text-orange-800 rounded font-semibold">
                  {roundLabel}
                </span>
              )}
            </span>
            <div className="flex items-center gap-2">
              <span
                className={`px-2 py-0.5 rounded text-xs font-medium ${
                  match.status === 'completed'
                    ? 'bg-green-100 text-green-800'
                    : match.status === 'in_progress'
                    ? 'bg-blue-100 text-blue-800'
                    : 'bg-white/80 text-gray-700'
                }`}
              >
                {match.status === 'completed' ? 'Terminado' : match.status === 'in_progress' ? 'A decorrer' : 'Agendado'}
              </span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingMatch({
                    id: match.id,
                    scheduledTime: match.scheduled_time || '',
                    court: match.court || '1'
                  });
                }}
                className="print:hidden p-1.5 hover:bg-blue-100 rounded-lg transition-colors text-blue-600"
                title="Editar horário"
              >
                <Edit2 className="w-4 h-4" />
              </button>
            </div>
          </div>

        {/* Teams and Score */}
        <div className="grid grid-cols-3 gap-2 items-center my-3">
          <div className="text-right">
            {isIndividualRoundRobin ? (
              <div className="space-y-0.5">
                <p className="font-semibold text-sm text-gray-900">
                  {getPlayerName((match as any).player1_individual_id)}
                  <OutdoorBadge id={(match as any).player1_individual_id} />
                </p>
                <p className="font-semibold text-sm text-gray-900">
                  {getPlayerName((match as any).player2_individual_id)}
                  <OutdoorBadge id={(match as any).player2_individual_id} />
                </p>
              </div>
            ) : match.team1 ? (
              <div>
                <p className="font-bold text-gray-900">
                  {match.team1.name}
                  <OutdoorBadge id={match.team1_id} />
                </p>
                {match.team1.player1 && match.team1.player2 && (
                  <p className="text-xs text-gray-600">
                    {match.team1.player1.name} / {match.team1.player2.name}
                  </p>
                )}
              </div>
            ) : (
              <p className="font-semibold text-gray-500">TBD</p>
            )}
          </div>
          
          {/* Score - bigger and centered */}
          <div className="text-center">
            {match.status === 'completed' ? (
              <span className="text-2xl font-black text-gray-900">
                {getMatchScore(match)}
              </span>
            ) : (
              <span className="text-xl font-bold text-gray-400">VS</span>
            )}
          </div>
          
          <div className="text-left">
            {isIndividualRoundRobin ? (
              <div className="space-y-0.5">
                <p className="font-semibold text-sm text-gray-900">
                  {getPlayerName((match as any).player3_individual_id)}
                  <OutdoorBadge id={(match as any).player3_individual_id} />
                </p>
                <p className="font-semibold text-sm text-gray-900">
                  {getPlayerName((match as any).player4_individual_id)}
                  <OutdoorBadge id={(match as any).player4_individual_id} />
                </p>
              </div>
            ) : match.team2 ? (
              <div>
                <p className="font-bold text-gray-900">
                  {match.team2.name}
                  <OutdoorBadge id={match.team2_id} />
                </p>
                {match.team2.player1 && match.team2.player2 && (
                  <p className="text-xs text-gray-600">
                    {match.team2.player1.name} / {match.team2.player2.name}
                  </p>
                )}
              </div>
            ) : (
              <p className="font-semibold text-gray-500">TBD</p>
            )}
          </div>
        </div>

        {/* Footer: Date, Time, Court, Category, Group - all on same line */}
        <div className="flex flex-wrap items-center gap-2 text-xs text-gray-600 pt-2 border-t border-gray-200/50">
          <span className="flex items-center gap-1">
            <Clock className="w-3 h-3" />
            {match.scheduled_time ? new Date(match.scheduled_time).toLocaleString('pt-PT', {
              day: '2-digit',
              month: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
              hour12: false
            }) : 'Não agendado'}
          </span>
          {showCourt && match.court && (
            <span className="font-semibold bg-white/60 px-2 py-0.5 rounded">Campo {match.court}</span>
          )}
          {showGroup && groupLabel && (
            <span className="font-semibold bg-blue-100 text-blue-800 px-2 py-0.5 rounded">{groupLabel}</span>
          )}
          {categoryLabel && (
            <span className="font-semibold px-2 py-0.5 rounded" style={{ backgroundColor: `${categoryColor}30`, color: categoryColor }}>{categoryLabel}</span>
          )}
        </div>
      </div>
      </div>
    );
  };

  const sortToolbar = (
    <div className="flex items-center justify-between gap-4 print:hidden">
      <div className="flex items-center gap-2 flex-wrap">
        <ArrowUpDown className="w-5 h-5 text-gray-500" />
        <span className="text-sm font-medium text-gray-700">{t.match.sortBy}:</span>
        <div className="flex gap-2 flex-wrap">
          {(['time', 'court', 'group', 'courts_grid'] as const).map(opt => {
            const labels: Record<SortOption, { icon: typeof Calendar; label: string }> = {
              time:        { icon: Calendar,   label: t.match.sortByTime },
              court:       { icon: Users,      label: t.match.court },
              group:       { icon: Calendar,   label: t.match.sortByGroup },
              courts_grid: { icon: LayoutGrid, label: 'Grelha de campos' },
            };
            const { icon: Icon, label } = labels[opt];
            return (
              <button
                key={opt}
                onClick={() => setSortBy(opt)}
                className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  sortBy === opt
                    ? 'bg-blue-600 text-white'
                    : 'bg-gray-100 text-gray-700 hover:bg-gray-200'
                }`}
              >
                <Icon className="w-4 h-4 inline mr-1" />
                {label}
              </button>
            );
          })}
        </div>
      </div>

      <button
        onClick={handlePrint}
        className="flex items-center gap-2 px-4 py-2 bg-gray-900 text-white rounded-lg hover:bg-gray-800 transition-colors font-medium"
      >
        <Printer className="w-4 h-4" />
        {t.match.printSchedule}
      </button>
    </div>
  );

  if (isGridView) {
    return (
      <>
        {sortToolbar}
        <div
          className="fixed inset-0 z-40 bg-[#f7f7f7] overflow-y-auto"
          style={{ paddingTop: '0.5rem' }}
        >
          <div className="sticky top-0 z-50 bg-white/95 backdrop-blur border-b border-gray-200 px-4 py-2 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <LayoutGrid className="w-5 h-5 text-blue-600" />
              <h2 className="text-lg font-bold text-gray-900">{printTitle || 'Grelha de Campos'}</h2>
              <span className="text-sm text-gray-500">{localMatches.length} jogos</span>
              {conflictingMatchIds.size > 0 && (
                <span
                  className="text-xs font-semibold text-red-700 bg-red-50 border border-red-300 rounded px-2 py-0.5"
                  title="Jogos com o mesmo jogador em campos diferentes no mesmo horário"
                >
                  {conflictingMatchIds.size} conflito{conflictingMatchIds.size === 1 ? '' : 's'} de jogador
                </span>
              )}
            </div>
            <button
              onClick={() => setSortBy('time')}
              className="flex items-center gap-2 px-4 py-2 bg-gray-800 text-white rounded-lg hover:bg-gray-700 transition text-sm font-medium"
            >
              ✕ Fechar grelha
            </button>
          </div>
          <div className="px-4 py-4" ref={printAreaRef}>
            {renderCourtsGrid(sortedMatches)}
          </div>
        </div>

        {editingMatch && (
          <EditMatchScheduleModal
            matchId={editingMatch.id}
            currentScheduledTime={editingMatch.scheduledTime}
            currentCourt={editingMatch.court}
            onClose={() => setEditingMatch(null)}
            onSuccess={() => {
              if (onScheduleUpdate) {
                onScheduleUpdate();
              }
            }}
          />
        )}
      </>
    );
  }

  return (
    <div className="space-y-4">
      {sortToolbar}

      <div ref={printAreaRef}>
        <div className="hidden print:block print-only mb-6">
          <h1 className="text-2xl font-bold text-gray-900 mb-2">{printTitle || t.match.schedule}</h1>
          <p className="text-sm text-gray-600">
            {localMatches.length} {t.match.matchesCount}
          </p>
        </div>

        {(() => {
          const { groupStage, knockoutStage } = groupMatchesByPhase(sortedMatches);
          const hasGroupStage = groupStage.length > 0;
          const hasKnockoutStage = knockoutStage.length > 0;
          const showPhaseTitles = hasGroupStage && hasKnockoutStage;

          return (
            <>
              {hasGroupStage && (
                <div className="mb-8">
                  {showPhaseTitles && (
                    <h3 className="text-xl font-bold text-gray-900 mb-4">Group Stage</h3>
                  )}
                  {sortBy === 'court' ? (
                    <div className="space-y-6">
                      {groupMatchesByCourt(groupStage).map(({ court, matches: courtMatches }) => (
                        <div key={court} className="bg-white rounded-xl border border-gray-200 p-4 print:break-inside-avoid print:border-2 print:border-gray-800 print:mb-6">
                          <h4 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2 print:text-xl print:border-b print:border-gray-400 print:pb-2">
                            <Users className="w-5 h-5 text-blue-600 print:hidden" />
                            Court {court}
                            <span className="text-sm font-normal text-gray-500">({courtMatches.length} {t.match.matchesCount})</span>
                          </h4>
                          <div className="space-y-2">
                            {courtMatches.map(match => renderMatch(match, true, true))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : sortBy === 'group' ? (
                    <div className="space-y-6">
                      {groupMatchesByGroup(groupStage).map(({ group, matches: groupMatches }) => (
                        <div key={group} className="bg-white rounded-xl border border-gray-200 p-4 print:break-inside-avoid print:border-2 print:border-gray-800 print:mb-6">
                          <h4 className="text-lg font-semibold text-gray-900 mb-4 print:text-xl print:border-b print:border-gray-400 print:pb-2">
                            {group}
                            <span className="text-sm font-normal text-gray-500 ml-2">({groupMatches.length} {t.match.matchesCount})</span>
                          </h4>
                          <div className="space-y-2">
                            {groupMatches.map(match => renderMatch(match, true, false))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="space-y-6">
                      {groupMatchesByDay(groupStage).map(({ day, matches: dayMatches }) => (
                        <div key={day} className="bg-white rounded-xl border border-gray-200 p-4 print:break-inside-avoid print:border-2 print:border-gray-800 print:mb-6">
                          <h4 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2 print:text-xl print:border-b print:border-gray-400 print:pb-2">
                            <Calendar className="w-5 h-5 text-blue-600 print:hidden" />
                            {day}
                            <span className="text-sm font-normal text-gray-500">({dayMatches.length} {t.match.matchesCount})</span>
                          </h4>
                          <div className="space-y-2">
                            {dayMatches.map(match => renderMatch(match, true, true))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {hasKnockoutStage && (
                <div className="mb-8">
                  {showPhaseTitles && (
                    <h3 className="text-xl font-bold text-gray-900 mb-4">Knockout Stage</h3>
                  )}
                  {sortBy === 'court' ? (
                    <div className="space-y-6">
                      {groupMatchesByCourt(knockoutStage).map(({ court, matches: courtMatches }) => (
                        <div key={court} className="bg-white rounded-xl border border-gray-200 p-4 print:break-inside-avoid print:border-2 print:border-gray-800 print:mb-6">
                          <h4 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2 print:text-xl print:border-b print:border-gray-400 print:pb-2">
                            <Users className="w-5 h-5 text-blue-600 print:hidden" />
                            Court {court}
                            <span className="text-sm font-normal text-gray-500">({courtMatches.length} {t.match.matchesCount})</span>
                          </h4>
                          <div className="space-y-2">
                            {courtMatches.map(match => renderMatch(match, true, true))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : sortBy === 'time' ? (
                    <div className="space-y-6">
                      {groupMatchesByDay(knockoutStage).map(({ day, matches: dayMatches }) => (
                        <div key={day} className="bg-white rounded-xl border border-gray-200 p-4 print:break-inside-avoid print:border-2 print:border-gray-800 print:mb-6">
                          <h4 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2 print:text-xl print:border-b print:border-gray-400 print:pb-2">
                            <Calendar className="w-5 h-5 text-blue-600 print:hidden" />
                            {day}
                            <span className="text-sm font-normal text-gray-500">({dayMatches.length} {t.match.matchesCount})</span>
                          </h4>
                          <div className="space-y-2">
                            {dayMatches.map(match => renderMatch(match, true, true))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="space-y-6">
                      {[
                        '1st_semifinal', 'semifinal', 'final', '3rd_place',
                        'consolation',
                        '13th_semifinal', '13th_place', '15th_place',
                        '17th_semifinal', '17th_place', '19th_place',
                        '21st_semifinal', '21st_place', '23rd_place',
                        'semi_final', 'quarter_final', 'round_16', 'round_32'
                      ].map(round => {
                        const roundMatches = knockoutStage.filter(m => m.round === round);
                        if (roundMatches.length === 0) return null;
                        return (
                          <div key={round} className="bg-white rounded-xl border border-gray-200 p-4 print:break-inside-avoid print:border-2 print:border-gray-800 print:mb-6">
                            <h4 className="text-lg font-semibold text-gray-900 mb-4 print:text-xl print:border-b print:border-gray-400 print:pb-2">
                              {getKnockoutRoundLabel(round)}
                              <span className="text-sm font-normal text-gray-500 ml-2">({roundMatches.length} {t.match.matchesCount})</span>
                            </h4>
                            <div className="space-y-2">
                              {roundMatches.map(match => renderMatch(match, true, false))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {!hasGroupStage && !hasKnockoutStage && (
                <>
                  {sortBy === 'court' ? (
                    <div className="space-y-6">
                      {groupMatchesByCourt(sortedMatches).map(({ court, matches: courtMatches }) => (
                        <div key={court} className="bg-white rounded-xl border border-gray-200 p-4 print:break-inside-avoid print:border-2 print:border-gray-800 print:mb-6">
                          <h4 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2 print:text-xl print:border-b print:border-gray-400 print:pb-2">
                            <Users className="w-5 h-5 text-blue-600 print:hidden" />
                            Court {court}
                            <span className="text-sm font-normal text-gray-500">({courtMatches.length} {t.match.matchesCount})</span>
                          </h4>
                          <div className="space-y-2">
                            {courtMatches.map(match => renderMatch(match, true, true))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : sortBy === 'time' ? (
                    <div className="space-y-6">
                      {groupMatchesByDay(sortedMatches).map(({ day, matches: dayMatches }) => (
                        <div key={day} className="bg-white rounded-xl border border-gray-200 p-4 print:break-inside-avoid print:border-2 print:border-gray-800 print:mb-6">
                          <h4 className="text-lg font-semibold text-gray-900 mb-4 flex items-center gap-2 print:text-xl print:border-b print:border-gray-400 print:pb-2">
                            <Calendar className="w-5 h-5 text-blue-600 print:hidden" />
                            {day}
                            <span className="text-sm font-normal text-gray-500">({dayMatches.length} {t.match.matchesCount})</span>
                          </h4>
                          <div className="space-y-2">
                            {dayMatches.map(match => renderMatch(match, true, true))}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="space-y-2">
                      {sortedMatches.map(match => renderMatch(match, true, true))}
                    </div>
                  )}
                </>
              )}
            </>
          );
        })()}
      </div>

      {/* Edit Match Schedule Modal */}
      {editingMatch && (
        <EditMatchScheduleModal
          matchId={editingMatch.id}
          currentScheduledTime={editingMatch.scheduledTime}
          currentCourt={editingMatch.court}
          onClose={() => setEditingMatch(null)}
          onSuccess={() => {
            if (onScheduleUpdate) {
              onScheduleUpdate();
            }
          }}
        />
      )}
    </div>
  );
}
