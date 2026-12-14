import assert from 'node:assert/strict'
import { getTeamMatchWinnerLoser } from '../src/lib/knockoutPodium'

/**
 * Smoke: multi-category podium must resolve 1/2 per category,
 * not a single global pair of final_position values.
 */

type Team = {
  id: string
  category_id: string
  player1_id: string
  player2_id: string
  final_position: number | null
}

function resolveFromTeamsAndFinals(
  teams: Team[],
  finals: Array<{
    category_id: string
    team1_id: string
    team2_id: string
    team1_score_set1: number
    team2_score_set1: number
    status: string
    round: string
  }>,
): Map<string, { champions: string[]; finalists: string[] }> {
  const byCat = new Map<string, Team[]>()
  for (const t of teams) {
    const list = byCat.get(t.category_id) || []
    list.push(t)
    byCat.set(t.category_id, list)
  }

  const out = new Map<string, { champions: string[]; finalists: string[] }>()

  for (const [catId, catTeams] of byCat) {
    let champions: string[] = []
    let finalists: string[] = []

    for (const t of catTeams) {
      const ids = [t.player1_id, t.player2_id]
      if (t.final_position === 1) champions.push(...ids)
      else if (t.final_position === 2) finalists.push(...ids)
    }

    if (champions.length === 0 && finalists.length === 0) {
      const final = finals.find((m) => m.category_id === catId && m.status === 'completed')
      if (final) {
        const { winnerId, loserId } = getTeamMatchWinnerLoser(final)
        const winner = catTeams.find((t) => t.id === winnerId)
        const loser = catTeams.find((t) => t.id === loserId)
        if (winner) champions.push(winner.player1_id, winner.player2_id)
        if (loser) finalists.push(loser.player1_id, loser.player2_id)
      }
    }

    if (champions.length === 0 && finalists.length === 0) {
      const ranked = [...catTeams]
        .filter((t) => t.final_position != null)
        .sort((a, b) => Number(a.final_position) - Number(b.final_position))
      if (ranked[0]) champions.push(ranked[0].player1_id, ranked[0].player2_id)
      if (ranked[1]) finalists.push(ranked[1].player1_id, ranked[1].player2_id)
    }

    out.set(catId, {
      champions: [...new Set(champions)],
      finalists: [...new Set(finalists)].filter((id) => !champions.includes(id)),
    })
  }

  return out
}

// Simulate Natal-like multi-cat: each cat has its own 1/2
const teams: Team[] = [
  { id: 'm3a', category_id: 'M3', player1_id: 'p1', player2_id: 'p2', final_position: 1 },
  { id: 'm3b', category_id: 'M3', player1_id: 'p3', player2_id: 'p4', final_position: 2 },
  { id: 'm4a', category_id: 'M4', player1_id: 'p5', player2_id: 'p6', final_position: 1 },
  { id: 'm4b', category_id: 'M4', player1_id: 'p7', player2_id: 'p8', final_position: 2 },
  { id: 'm6a', category_id: 'M6', player1_id: 'p9', player2_id: 'p10', final_position: 1 },
  { id: 'm6b', category_id: 'M6', player1_id: 'p11', player2_id: 'p12', final_position: 2 },
  // F6 RR-only with non-1/2 positions (pre-fix state)
  { id: 'f6a', category_id: 'F6', player1_id: 'p13', player2_id: 'p14', final_position: 22 },
  { id: 'f6b', category_id: 'F6', player1_id: 'p15', player2_id: 'p16', final_position: 26 },
  { id: 'f6c', category_id: 'F6', player1_id: 'p17', player2_id: 'p18', final_position: 29 },
]

const resolved = resolveFromTeamsAndFinals(teams, [])

assert.deepEqual(resolved.get('M3')?.champions, ['p1', 'p2'])
assert.deepEqual(resolved.get('M3')?.finalists, ['p3', 'p4'])
assert.deepEqual(resolved.get('M4')?.champions, ['p5', 'p6'])
assert.deepEqual(resolved.get('M4')?.finalists, ['p7', 'p8'])
assert.deepEqual(resolved.get('M6')?.champions, ['p9', 'p10'])
assert.deepEqual(resolved.get('M6')?.finalists, ['p11', 'p12'])
assert.deepEqual(resolved.get('F6')?.champions, ['p13', 'p14'])
assert.deepEqual(resolved.get('F6')?.finalists, ['p15', 'p16'])

// Global-only filter (old bug) would keep a single pair — prove multi-cat yields 8 champions
const allChamps = [...resolved.values()].flatMap((r) => r.champions)
assert.equal(allChamps.length, 8)

// Fallback via final match when positions missing
const noPos: Team[] = [
  { id: 'a', category_id: 'X', player1_id: 'c1', player2_id: 'c2', final_position: null },
  { id: 'b', category_id: 'X', player1_id: 'f1', player2_id: 'f2', final_position: null },
]
const viaFinal = resolveFromTeamsAndFinals(noPos, [
  {
    category_id: 'X',
    team1_id: 'a',
    team2_id: 'b',
    team1_score_set1: 6,
    team2_score_set1: 3,
    status: 'completed',
    round: 'final',
  },
])
assert.deepEqual(viaFinal.get('X')?.champions, ['c1', 'c2'])
assert.deepEqual(viaFinal.get('X')?.finalists, ['f1', 'f2'])

console.log('smoke-podium-by-category: OK')
