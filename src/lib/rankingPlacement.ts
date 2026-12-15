/**
 * Ranking 12m placement points (tournament_*) by tier.
 * Historical ledger in ranking_point_transactions:
 *   master  1000 / 600 / 360 / 180
 *   regular  500 / 300 / 180 /  90
 *   social   250 / 150 /  90 /  45
 * One reason per player = furthest round (not stacked).
 */

import { getTeamMatchWinnerLoser, type KnockoutMatchLike } from './knockoutPodium'

export type RankingTier = 'master' | 'regular' | 'social'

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
  social: { first: 250, second: 150, semi: 90, quarters: 45 },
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

export function resolveTournamentTierForRanking(tournament: {
  name?: string | null
  format?: string | null
  round_robin_type?: string | null
  ranking_tier?: string | null
}): RankingTier {
  const explicit = String(tournament.ranking_tier || '').toLowerCase().trim()
  if (explicit === 'master' || explicit === 'oficial' || explicit === 'oficial_apc') return 'master'
  if (explicit === 'regular' || explicit === 'open') return 'regular'
  if (explicit === 'social' || explicit === 'americano' || explicit === 'american') return 'social'
  const name = String(tournament.name || '').toUpperCase()
  const format = String(tournament.format || '').toLowerCase()
  const rr = String(tournament.round_robin_type || '').toLowerCase()
  if (/\bMASTER\b/.test(name) || /\bOFICIAL\b/.test(name)) return 'master'
  if (/\bAPC\b/.test(name) && !/SOCIAL|AMERICANO/.test(name)) return 'master'
  if (format === 'mixed_american' || rr === 'individual' || /SOCIAL|AMERICANO|AMERICAN/.test(name)) {
    return 'social'
  }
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
