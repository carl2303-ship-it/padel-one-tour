/**
 * Ranking 12m placement points (tournament_*) by tier.
 * Social removido (2026-12): todos os curtos usam Regular.
 *   master   1000 / 600 / 360 / 180
 *   regular   500 / 300 / 180 /  90
 * One reason per player = furthest round (not stacked).
 *
 * Inferência (sem ranking_tier explícito):
 *   - MASTER / OFICIAL / APC (sem SOCIAL|AMERICANO) → master
 *   - duração > 2h ou multi-dia → master
 *   - resto (tipicamente semana ≤2h) → regular
 */

import { getTeamMatchWinnerLoser, type KnockoutMatchLike } from './knockoutPodium'

export type RankingTier = 'master' | 'regular'

export type PlacementReason =
  | 'tournament_winner'
  | 'tournament_finalist'
  | 'tournament_semifinal'
  | 'tournament_quarters'

export const TIER_PLACEMENT_POINTS: Record<
  RankingTier,
  { first: number; second: number; semi: number; quarters: number }
> = {
  master: { first: 1000, second: 600, semi: 360, quarters: 180 },
  regular: { first: 500, second: 300, semi: 180, quarters: 90 },
}

const FINAL_ROUNDS = new Set(['final', 'mixed_final', 'crossed_r3_final'])
const SEMI_ROUNDS = new Set(['semi_final', 'semifinal', 'mixed_semi', 'crossed_r2_semi'])
const QUARTER_ROUNDS = new Set([
  'quarter_final',
  'quarterfinal',
  'mixed_quarter',
  'crossed_r1',
  'round_of_16',
])

/** Parse "HH:MM" / "HH:MM:SS" → minutes from midnight. */
function timeToMinutes(raw: string | null | undefined): number | null {
  if (!raw) return null
  const m = String(raw).trim().match(/^(\d{1,2}):(\d{2})(?::\d{2})?/)
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

/**
 * Duração do torneio em horas (janela start_time→end_time).
 * Multi-dia (start_date ≠ end_date) devolve um valor >2 para forçar Master.
 */
export function tournamentDurationHours(tournament: {
  start_time?: string | null
  end_time?: string | null
  start_date?: string | null
  end_date?: string | null
}): number | null {
  const startDate = tournament.start_date ? String(tournament.start_date).slice(0, 10) : null
  const endDate = tournament.end_date ? String(tournament.end_date).slice(0, 10) : null
  if (startDate && endDate && startDate !== endDate) return 24

  const startMin = timeToMinutes(tournament.start_time)
  const endMin = timeToMinutes(tournament.end_time)
  if (startMin == null || endMin == null) return null
  let span = endMin - startMin
  if (span < 0) span += 24 * 60
  return span / 60
}

export function resolveTournamentTierForRanking(tournament: {
  name?: string | null
  format?: string | null
  round_robin_type?: string | null
  ranking_tier?: string | null
  start_time?: string | null
  end_time?: string | null
  start_date?: string | null
  end_date?: string | null
}): RankingTier {
  const explicit = String(tournament.ranking_tier || '').toLowerCase().trim()
  // social / americano / american → ignorar (viram Regular via duração)
  if (explicit === 'master' || explicit === 'oficial' || explicit === 'oficial_apc') return 'master'
  if (explicit === 'regular' || explicit === 'open') return 'regular'

  const name = String(tournament.name || '').toUpperCase()
  if (/\bMASTER\b/.test(name) || /\bOFICIAL\b/.test(name)) return 'master'
  // Regra Master existente: APC sem SOCIAL/AMERICANO
  if (/\bAPC\b/.test(name) && !/SOCIAL|AMERICANO/.test(name)) return 'master'

  const hours = tournamentDurationHours(tournament)
  // Master = torneios maiores: >2h (fim de semana / longos). ≤2h → Regular.
  if (hours != null && hours > 2) return 'master'

  return 'regular'
}

export function pointsForPlacement(tier: RankingTier, reason: PlacementReason): number {
  const t = TIER_PLACEMENT_POINTS[tier]
  if (reason === 'tournament_winner') return t.first
  if (reason === 'tournament_finalist') return t.second
  if (reason === 'tournament_semifinal') return t.semi
  return t.quarters
}

function isCompletedPair(match: KnockoutMatchLike): boolean {
  return match.status === 'completed' && !!match.team1_id && !!match.team2_id
}

function roundBucket(round: string | null | undefined): 'final' | 'semi' | 'quarter' | null {
  if (!round) return null
  if (FINAL_ROUNDS.has(round)) return 'final'
  if (SEMI_ROUNDS.has(round) || round.startsWith('semi')) return 'semi'
  if (QUARTER_ROUNDS.has(round) || round.includes('quarter') || round.startsWith('crossed_r1')) {
    return 'quarter'
  }
  return null
}

export type TeamPlacementBuckets = {
  winnerTeamIds: string[]
  finalistTeamIds: string[]
  semiTeamIds: string[]
  quarterTeamIds: string[]
}

/**
 * Derive KO placement from completed team matches.
 * Furthest round wins; losers of SF → semi; losers of QF (not advancing) → quarters.
 */
export function resolveKnockoutTeamPlacements(matches: KnockoutMatchLike[]): TeamPlacementBuckets {
  const completed = matches.filter(isCompletedPair)
  const winnerTeamIds: string[] = []
  const finalistTeamIds: string[] = []
  const semiTeamIds: string[] = []
  const quarterTeamIds: string[] = []
  const placed = new Set<string>()

  const take = (ids: Array<string | null | undefined>, bucket: string[]) => {
    for (const id of ids) {
      if (!id || placed.has(id)) continue
      placed.add(id)
      bucket.push(id)
    }
  }

  for (const m of completed) {
    if (roundBucket(m.round) !== 'final') continue
    const { winnerId, loserId } = getTeamMatchWinnerLoser(m)
    take([winnerId], winnerTeamIds)
    take([loserId], finalistTeamIds)
  }

  for (const m of completed) {
    if (roundBucket(m.round) !== 'semi') continue
    const { winnerId, loserId } = getTeamMatchWinnerLoser(m)
    // Winner may already be finalist/champion; only SF losers get semi points
    take([loserId], semiTeamIds)
    void winnerId
  }

  for (const m of completed) {
    if (roundBucket(m.round) !== 'quarter') continue
    const { winnerId, loserId } = getTeamMatchWinnerLoser(m)
    take([loserId], quarterTeamIds)
    void winnerId
  }

  return { winnerTeamIds, finalistTeamIds, semiTeamIds, quarterTeamIds }
}

/**
 * Round-robin / position table: 1→winner, 2→finalist, 3–4→semi, 5–8→quarters.
 */
export function reasonFromFinalPosition(position: number | null | undefined): PlacementReason | null {
  if (position == null || position < 1) return null
  if (position === 1) return 'tournament_winner'
  if (position === 2) return 'tournament_finalist'
  if (position <= 4) return 'tournament_semifinal'
  if (position <= 8) return 'tournament_quarters'
  return null
}
