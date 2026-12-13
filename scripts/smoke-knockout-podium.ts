import assert from 'node:assert/strict';
import {
  buildTeamsKnockoutPodium,
  formatUsesFullFinalStandings,
  formatUsesKnockoutPodium,
} from '../src/lib/knockoutPodium';

const matches = [
  {
    round: 'quarter_final',
    status: 'completed',
    team1_id: 'a',
    team2_id: 'b',
    team1_score_set1: 6,
    team2_score_set1: 4,
    team1_score_set2: 6,
    team2_score_set2: 3,
    team1_score_set3: 0,
    team2_score_set3: 0,
  },
  {
    round: 'semi_final',
    status: 'completed',
    team1_id: 'a',
    team2_id: 'c',
    team1_score_set1: 6,
    team2_score_set1: 2,
    team1_score_set2: 6,
    team2_score_set2: 1,
    team1_score_set3: 0,
    team2_score_set3: 0,
  },
  {
    round: 'final',
    status: 'completed',
    team1_id: 'a',
    team2_id: 'd',
    team1_score_set1: 6,
    team2_score_set1: 4,
    team1_score_set2: 6,
    team2_score_set2: 4,
    team1_score_set3: 0,
    team2_score_set3: 0,
  },
  {
    round: '3rd_place',
    status: 'completed',
    team1_id: 'c',
    team2_id: 'e',
    team1_score_set1: 6,
    team2_score_set1: 3,
    team1_score_set2: 6,
    team2_score_set2: 2,
    team1_score_set3: 0,
    team2_score_set3: 0,
  },
  {
    round: '5th_place',
    status: 'completed',
    team1_id: 'f',
    team2_id: 'g',
    team1_score_set1: 6,
    team2_score_set1: 1,
    team1_score_set2: 6,
    team2_score_set2: 1,
    team1_score_set3: 0,
    team2_score_set3: 0,
  },
];

const podium = buildTeamsKnockoutPodium(matches);
assert.equal(podium.length, 4);
assert.deepEqual(
  podium.map((p) => p.position),
  [1, 2, 3, 4]
);
assert.equal(podium[0].teamId, 'a');
assert.equal(podium[1].teamId, 'd');
assert.equal(podium[2].teamId, 'c');
assert.equal(podium[3].teamId, 'e');
assert.ok(!podium.some((p) => p.teamId === 'b' || p.teamId === 'f'));

const onlyFinal = buildTeamsKnockoutPodium([
  {
    round: 'final',
    status: 'completed',
    team1_id: 'x',
    team2_id: 'y',
    team1_score_set1: 6,
    team2_score_set1: 0,
    team1_score_set2: 6,
    team2_score_set2: 1,
    team1_score_set3: 0,
    team2_score_set3: 0,
  },
]);
assert.equal(onlyFinal.length, 2);
assert.ok(onlyFinal[0].label.includes('Campeão'));

assert.equal(formatUsesKnockoutPodium('groups_knockout'), true);
assert.equal(formatUsesKnockoutPodium('round_robin'), false);
assert.equal(formatUsesFullFinalStandings('round_robin'), true);

console.log('smoke-knockout-podium: OK');
