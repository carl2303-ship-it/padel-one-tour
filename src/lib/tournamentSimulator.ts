/** Jogos de um grupo todos contra todos: n duplas → n·(n−1)/2. Grupo de 3 = 3, grupo de 4 = 6. */
export function roundRobinMatchCount(participants: number): number {
  if (participants < 2) return 0;
  return (participants * (participants - 1)) / 2;
}

/** Reparte o total pelos grupos: tamanhos diferem no máximo de 1, como no sorteio. */
export function splitAcrossGroups(total: number, numberOfGroups: number): number[] {
  if (numberOfGroups < 1 || total < 0) return [];
  const base = Math.floor(total / numberOfGroups);
  const extra = total % numberOfGroups;
  return Array.from({ length: numberOfGroups }, (_, index) => base + (index < extra ? 1 : 0));
}

export function groupStageMatchCount(sizes: number[]): number {
  return sizes.reduce((sum, size) => sum + roundRobinMatchCount(size), 0);
}

export function formatGroupSizes(sizes: number[]): string {
  if (sizes.length === 0) return '';
  const counts = new Map<number, number>();
  for (const size of sizes) counts.set(size, (counts.get(size) || 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([size, count]) => `${count}×${size}`)
    .join(' + ');
}

/** Eliminatória simples: cada qualificado menos o campeão joga até sair. */
export function teamKnockoutMatchCount(qualified: number): number {
  return qualified >= 2 ? qualified - 1 : 0;
}

export function qualifiedFromGroups(sizes: number[], qualifiedPerGroup: number): number {
  return sizes.reduce((sum, size) => sum + Math.min(size, qualifiedPerGroup), 0);
}

/**
 * Jogos do grupo individual (parcerias únicas), a mesma contagem do gerador.
 * 4 jogadores = 3 jogos; não é o todos-contra-todos de duplas.
 */
const individualGroupMatchCache = new Map<number, number>();

export function individualGroupMatchCount(players: number): number {
  if (players < 4) return 0;
  const cached = individualGroupMatchCache.get(players);
  if (cached != null) return cached;
  const counted = countIndividualGroupMatches(players);
  individualGroupMatchCache.set(players, counted);
  return counted;
}

function countIndividualGroupMatches(players: number): number {

  const allPairs: Array<[number, number]> = [];
  for (let i = 0; i < players; i++) {
    for (let j = i + 1; j < players; j++) allPairs.push([i, j]);
  }

  const validMatchPairs: Array<[number, number]> = [];
  for (let i = 0; i < allPairs.length; i++) {
    for (let j = i + 1; j < allPairs.length; j++) {
      const p1 = allPairs[i];
      const p2 = allPairs[j];
      if (p1[0] !== p2[0] && p1[0] !== p2[1] && p1[1] !== p2[0] && p1[1] !== p2[1]) {
        validMatchPairs.push([i, j]);
      }
    }
  }

  let best = 0;
  function backtrack(index: number, used: Set<number>, length: number): void {
    if (length > best) best = length;
    const remainingPairs = allPairs.length - used.size;
    if (length + Math.floor(remainingPairs / 2) <= best) return;

    for (let i = index; i < validMatchPairs.length; i++) {
      const [pairIdx1, pairIdx2] = validMatchPairs[i];
      if (used.has(pairIdx1) || used.has(pairIdx2)) continue;
      used.add(pairIdx1);
      used.add(pairIdx2);
      backtrack(i + 1, used, length + 1);
      used.delete(pairIdx1);
      used.delete(pairIdx2);
    }
  }

  backtrack(0, new Set(), 0);
  return best;
}

/** Fases finais do formato individual, como o gerador de jogos. */
export function individualKnockoutMatchCount(totalPlayers: number): number {
  const numQFMatches = Math.floor(totalPlayers / 4);
  if (numQFMatches >= 3) return numQFMatches + 3;
  if (numQFMatches >= 2) return 3;
  if (totalPlayers >= 4) return 1;
  return 0;
}

export type GroupPlan = {
  numberOfGroups: number;
  participants: number;
  sizes: number[];
  groupMatches: number;
  knockoutMatches: number;
  totalMatches: number;
  derived: boolean;
};

const TEAM_MIN_PER_GROUP = 2;
const TEAM_MIN_PER_GROUP_WHEN_DERIVING = 3;
const INDIVIDUAL_MIN_PER_GROUP = 4;
const QUALIFIED_PER_GROUP = 2;
const MAX_PARTICIPANTS_PER_GROUP = 16;

function teamPlanFor(totalTeams: number, numberOfGroups: number, derived: boolean): GroupPlan | null {
  const sizes = splitAcrossGroups(totalTeams, numberOfGroups);
  if (sizes.length === 0 || sizes.some((size) => size < TEAM_MIN_PER_GROUP)) return null;
  const groupMatches = groupStageMatchCount(sizes);
  const knockoutMatches = teamKnockoutMatchCount(qualifiedFromGroups(sizes, QUALIFIED_PER_GROUP));
  return {
    numberOfGroups,
    participants: totalTeams,
    sizes,
    groupMatches,
    knockoutMatches,
    totalMatches: groupMatches + knockoutMatches,
    derived,
  };
}

function individualPlanFor(totalPlayers: number, numberOfGroups: number, derived: boolean): GroupPlan | null {
  const sizes = splitAcrossGroups(totalPlayers, numberOfGroups);
  if (sizes.length === 0 || sizes.some((size) => size < INDIVIDUAL_MIN_PER_GROUP)) return null;
  const groupMatches = sizes.reduce((sum, size) => sum + individualGroupMatchCount(size), 0);
  const knockoutMatches = individualKnockoutMatchCount(totalPlayers);
  return {
    numberOfGroups,
    participants: totalPlayers,
    sizes,
    groupMatches,
    knockoutMatches,
    totalMatches: groupMatches + knockoutMatches,
    derived,
  };
}

function bestPlanForGroups(
  numberOfGroups: number,
  matchBudget: number,
  derived: boolean,
  planFor: (total: number, groups: number, derived: boolean) => GroupPlan | null,
  minPerGroup: number
): GroupPlan | null {
  let best: GroupPlan | null = null;
  const maxTotal = numberOfGroups * MAX_PARTICIPANTS_PER_GROUP;
  for (let total = numberOfGroups * minPerGroup; total <= maxTotal; total++) {
    const plan = planFor(total, numberOfGroups, derived);
    if (!plan) continue;
    if (plan.totalMatches <= matchBudget) best = plan;
    else break;
  }
  return best;
}

function derivePlan(
  matchBudget: number,
  planFor: (total: number, groups: number, derived: boolean) => GroupPlan | null,
  minPerGroup: number
): GroupPlan | null {
  let best: GroupPlan | null = null;
  const maxGroups = Math.max(1, Math.floor(matchBudget / Math.max(1, minPerGroup - 1)));
  for (let groups = 1; groups <= maxGroups; groups++) {
    const plan = bestPlanForGroups(groups, matchBudget, true, planFor, minPerGroup);
    if (!plan) continue;
    if (!best || plan.participants > best.participants) best = plan;
    else if (plan.participants === best.participants && plan.totalMatches < best.totalMatches) best = plan;
  }
  return best;
}

export function planTeamGroups(
  matchBudget: number,
  numberOfGroups: number | null
): GroupPlan | null {
  if (matchBudget <= 0) return null;
  if (numberOfGroups == null) return derivePlan(matchBudget, teamPlanFor, TEAM_MIN_PER_GROUP_WHEN_DERIVING);
  if (numberOfGroups < 1) return null;
  return bestPlanForGroups(numberOfGroups, matchBudget, false, teamPlanFor, TEAM_MIN_PER_GROUP);
}

export function planIndividualGroups(
  matchBudget: number,
  numberOfGroups: number | null
): GroupPlan | null {
  if (matchBudget <= 0) return null;
  if (numberOfGroups == null) return derivePlan(matchBudget, individualPlanFor, INDIVIDUAL_MIN_PER_GROUP);
  if (numberOfGroups < 1) return null;
  return bestPlanForGroups(numberOfGroups, matchBudget, false, individualPlanFor, INDIVIDUAL_MIN_PER_GROUP);
}
