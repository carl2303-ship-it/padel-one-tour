/**
 * Client-side eligibility — keep in sync with
 * supabase/functions/_shared/categoryEligibility.ts
 */

export type TournamentCategoryEligibility = {
  name?: string | null;
  accepted_levels?: string[] | null;
  min_level?: number | null;
  max_level?: number | null;
};

export type PlayerEligibilityFields = {
  name?: string | null;
  player_category?: string | null;
  level?: number | null;
};

export function categoryHasLevelRestrictions(
  cat: TournamentCategoryEligibility | null | undefined,
): boolean {
  if (!cat) return false;
  const hasAccepted = Array.isArray(cat.accepted_levels) && cat.accepted_levels.length > 0;
  const hasRange = cat.min_level != null || cat.max_level != null;
  return hasAccepted || hasRange;
}

/** Human-readable eligibility error, or null when the player may register. */
export function getCategoryEligibilityError(
  cat: TournamentCategoryEligibility | null | undefined,
  player: PlayerEligibilityFields | null | undefined,
  fallbackName = 'Jogador',
): string | null {
  if (!categoryHasLevelRestrictions(cat) || !cat) return null;

  const playerName = (player?.name || fallbackName).trim() || fallbackName;
  const playerCategory = player?.player_category ?? null;
  const playerLevel = player?.level ?? null;
  const errors: string[] = [];

  const hasAccepted = Array.isArray(cat.accepted_levels) && cat.accepted_levels.length > 0;
  if (hasAccepted) {
    const accepted = cat.accepted_levels!.map((a) => String(a).toUpperCase().trim());
    const playerCat = String(playerCategory || '').toUpperCase().trim();
    if (!playerCat || !accepted.includes(playerCat)) {
      errors.push(
        `Categoria ${playerCategory || 'não definida'} — aceites: ${cat.accepted_levels!.join(', ')}`,
      );
    }
  }

  const hasRange = cat.min_level != null || cat.max_level != null;
  if (hasRange) {
    if (playerLevel == null) {
      errors.push('Nível numérico não definido');
    } else {
      if (cat.min_level != null && playerLevel < cat.min_level) {
        errors.push(`Nível ${playerLevel} abaixo do mínimo ${cat.min_level}`);
      }
      if (cat.max_level != null && playerLevel > cat.max_level) {
        errors.push(`Nível ${playerLevel} acima do máximo ${cat.max_level}`);
      }
    }
  }

  if (errors.length === 0) return null;
  return `${playerName}: ${errors.join('; ')}. Contacte o clube organizador para mais informações.`;
}

export function isPlayerEligibleForCategory(
  cat: TournamentCategoryEligibility | null | undefined,
  player: PlayerEligibilityFields | null | undefined,
): boolean {
  return getCategoryEligibilityError(cat, player) == null;
}
