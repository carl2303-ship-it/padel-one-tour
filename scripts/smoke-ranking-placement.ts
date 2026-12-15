import assert from 'node:assert/strict'
import {
  TIER_PLACEMENT_POINTS,
  pointsForPlacement,
  reasonFromFinalPosition,
  resolveKnockoutTeamPlacements,
  resolveTournamentTierForRanking,
} from '../src/lib/rankingPlacement'

assert.equal(TIER_PLACEMENT_POINTS.master.quarters, 180)
assert.equal(TIER_PLACEMENT_POINTS.social.semi, 90)
assert.equal(pointsForPlacement('master', 'tournament_quarters'), 180)
assert.equal(pointsForPlacement('regular', 'tournament_semifinal'), 180)

assert.equal(resolveTournamentTierForRanking({ name: 'Torneio de Natal APC' }), 'master')
assert.equal(resolveTournamentTierForRanking({ name: 'Torneio Social - M3-M4' }), 'social')
assert.equal(resolveTournamentTierForRanking({ name: 'Albufeira Padel Clube - M3-M4' }), 'regular')

assert.equal(reasonFromFinalPosition(1), 'tournament_winner')
assert.equal(reasonFromFinalPosition(3), 'tournament_semifinal')
assert.equal(reasonFromFinalPosition(6), 'tournament_quarters')
assert.equal(reasonFromFinalPosition(9), null)

const ko = resolveKnockoutTeamPlacements([
  {
    round: 'quarter_final',
    status: 'completed',
    team1_id: 'qf1',
    team2_id: 'oscar',
    team1_score_set1: 6,
    team2_score_set1: 2,
  },
  {
    round: 'quarter_final',
    status: 'completed',
    team1_id: 'qf3',
    team2_id: 'qf4',
    team1_score_set1: 6,
    team2_score_set1: 4,
  },
  {
    round: 'semi_final',
    status: 'completed',
    team1_id: 'qf1',
    team2_id: 'sf_loser',
    team1_score_set1: 7,
    team2_score_set1: 6,
  },
  {
    round: 'semi_final',
    status: 'completed',
    team1_id: 'qf3',
    team2_id: 'sf_loser2',
    team1_score_set1: 6,
    team2_score_set1: 4,
  },
  {
    round: 'final',
    status: 'completed',
    team1_id: 'qf1',
    team2_id: 'qf3',
    team1_score_set1: 6,
    team2_score_set1: 0,
  },
])

assert.deepEqual(ko.winnerTeamIds, ['qf1'])
assert.deepEqual(ko.finalistTeamIds, ['qf3'])
assert.ok(ko.semiTeamIds.includes('sf_loser') && ko.semiTeamIds.includes('sf_loser2'))
assert.ok(ko.quarterTeamIds.includes('oscar'))
assert.ok(!ko.quarterTeamIds.includes('qf1'))
assert.ok(!ko.semiTeamIds.includes('qf1'))

console.log('smoke-ranking-placement: OK')
