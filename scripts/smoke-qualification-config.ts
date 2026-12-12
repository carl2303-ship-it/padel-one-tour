/**
 * Smoke: calculateTeamQualificationConfig fills bracket (Natal M6 regression).
 * Mirrors src/lib/groups.ts — keep in sync when changing that function.
 * Run: npx tsx scripts/smoke-qualification-config.ts
 */

function calculateTeamQualificationConfig(
  numberOfGroups: number,
  knockoutStage: string,
  qualifiedPerGroupOverride?: number | null
) {
  const teamKnockoutSizes: Record<string, number> = {
    none: 0,
    final: 2,
    semifinals: 4,
    quarterfinals: 8,
    round_of_16: 16,
  };

  const safeGroups = Math.max(1, numberOfGroups);
  const stageQualified = teamKnockoutSizes[knockoutStage] ?? 4;

  if (stageQualified <= 0) {
    return {
      qualifiedPerGroup: 0,
      extraBestNeeded: 0,
      totalQualified: 0,
      entryRoundMatchCount: 0,
    };
  }

  const hasOverride = qualifiedPerGroupOverride != null && qualifiedPerGroupOverride > 0;
  const maxDirectPerGroup = Math.max(1, Math.floor(stageQualified / safeGroups));
  const qualifiedPerGroup = hasOverride
    ? Math.min(qualifiedPerGroupOverride!, maxDirectPerGroup)
    : maxDirectPerGroup;
  const totalQualified = stageQualified;
  const extraBestNeeded = Math.max(0, totalQualified - qualifiedPerGroup * safeGroups);

  return {
    qualifiedPerGroup,
    extraBestNeeded,
    totalQualified,
    entryRoundMatchCount: Math.max(1, Math.floor(totalQualified / 2)),
  };
}

function assert(cond: boolean, msg: string) {
  if (!cond) {
    console.error('FAIL:', msg);
    process.exit(1);
  }
}

// Natal M6: 3 groups, quarterfinals, override 2 → must fill 8 with 2 best 3rds
{
  const c = calculateTeamQualificationConfig(3, 'quarterfinals', 2);
  assert(c.totalQualified === 8, `M6 totalQualified want 8 got ${c.totalQualified}`);
  assert(c.qualifiedPerGroup === 2, `M6 qpg want 2 got ${c.qualifiedPerGroup}`);
  assert(c.extraBestNeeded === 2, `M6 extras want 2 got ${c.extraBestNeeded}`);
  assert(c.entryRoundMatchCount === 4, `M6 entry want 4 got ${c.entryRoundMatchCount}`);
}

// Prior bug: 3×2 into semifinals must cap to 4 (1/group + best 2nd)
{
  const c = calculateTeamQualificationConfig(3, 'semifinals', 2);
  assert(c.totalQualified === 4, `SF total want 4 got ${c.totalQualified}`);
  assert(c.qualifiedPerGroup === 1, `SF qpg want 1 got ${c.qualifiedPerGroup}`);
  assert(c.extraBestNeeded === 1, `SF extras want 1 got ${c.extraBestNeeded}`);
  assert(c.entryRoundMatchCount === 2, `SF entry want 2 got ${c.entryRoundMatchCount}`);
}

// Clean 4×2 quarterfinals
{
  const c = calculateTeamQualificationConfig(4, 'quarterfinals', 2);
  assert(c.totalQualified === 8 && c.extraBestNeeded === 0 && c.entryRoundMatchCount === 4, '4x2 QF');
}

// none
{
  const c = calculateTeamQualificationConfig(1, 'none', 2);
  assert(c.totalQualified === 0 && c.entryRoundMatchCount === 0, 'none stage');
}

console.log('PASS: calculateTeamQualificationConfig bracket fill');
