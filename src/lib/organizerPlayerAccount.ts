import { supabase } from './supabase';

export const PLAYER_CATEGORY_OPTIONS = [
  'M1', 'M2', 'M3', 'M4', 'M5', 'M6',
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6',
] as const;

export type NewPlayerAccountInput = {
  tournamentId: string;
  name: string;
  email: string;
  phone: string;
  level: number;
  playerCategory: string;
};

export type EnsuredPlayerAccount = {
  accountId: string;
  userId: string | null;
  isNew: boolean;
  showCredentials: boolean;
};

/** Creates (or reuses) the Padel1 Player account for a manually registered player. Server-side only. */
export async function ensureOrganizerPlayerAccount(
  input: NewPlayerAccountInput,
): Promise<EnsuredPlayerAccount> {
  const { data, error } = await supabase.functions.invoke('organizer-create-player-account', {
    body: {
      tournament_id: input.tournamentId,
      name: input.name.trim(),
      email: input.email.trim(),
      phone_number: input.phone,
      level: input.level,
      player_category: input.playerCategory,
    },
  });

  if (error) {
    let message = error.message;
    const context = (error as { context?: Response }).context;
    if (context && typeof context.json === 'function') {
      try {
        const payload = await context.json();
        if (payload?.error) message = payload.error;
      } catch {
        // keep generic message
      }
    }
    throw new Error(`Conta Padel1: ${message}`);
  }
  if (!data?.success) throw new Error(`Conta Padel1: ${data?.error || 'erro desconhecido'}`);

  return {
    accountId: data.accountId,
    userId: data.userId ?? null,
    isNew: !!data.isNew,
    showCredentials: data.showCredentials !== false,
  };
}

export function parseLevelInput(value: string): number | null {
  if (!value.trim()) return null;
  const level = Number(value.replace(',', '.'));
  if (!Number.isFinite(level) || level < 0.5 || level > 7) return null;
  return level;
}
