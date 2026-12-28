import type { ClubLeaguePlayer } from './supabase';
import { normalizePhoneKey } from './phoneUtils';

export type ClubTournamentRosterLock = 'results' | 'doubles' | null;

export function parseRosterLock(value: unknown): ClubTournamentRosterLock {
  return value === 'results' || value === 'doubles' ? value : null;
}

export function rosterLockMessage(lock: ClubTournamentRosterLock): string {
  const reason =
    lock === 'results'
      ? 'Já há resultados lançados neste torneio.'
      : 'Já há duplas submetidas numa jornada deste torneio.';
  return `${reason} Para não estragar esses jogos, os plantéis estão bloqueados. Se precisares mesmo de mudar um plantel, usa «Redefinir jornadas» e grava o calendário de novo: isso apaga as duplas e os resultados já lançados e volta a libertar os plantéis.`;
}

function phoneKey(phone: string | null | undefined): string {
  const digits = normalizePhoneKey(phone);
  if (!digits) return '';
  return digits.length >= 9 ? digits.slice(-9) : digits;
}

/** Mesma identidade usada na BD: conta Padel1 ou telemóvel. */
export function isSameRosterPlayer(
  candidate: { player_account_id?: string | null; phone_number?: string | null },
  player: Pick<ClubLeaguePlayer, 'player_account_id' | 'phone_number'>,
): boolean {
  if (candidate.player_account_id && candidate.player_account_id === player.player_account_id) return true;
  const a = phoneKey(candidate.phone_number);
  const b = phoneKey(player.phone_number);
  return !!a && a === b;
}

export function rosterErrorMessage(
  error: { message?: string; details?: string | null },
  playerName: string,
): string {
  const msg = error.message || '';
  if (msg.includes('roster_locked')) return rosterLockMessage(parseRosterLock(error.details));
  if (msg.includes('already_registered')) {
    return error.details
      ? `${playerName} já está na equipa ${error.details}. Retira-o primeiro dessa equipa se o quiseres mudar.`
      : `${playerName} já está numa equipa deste torneio.`;
  }
  if (msg.includes('team_full')) {
    return `Esta equipa já tem o máximo de ${error.details || ''} jogadores. Retira um jogador ou aumenta o máximo nas definições do torneio.`.replace('  ', ' ');
  }
  if (msg.includes('need_account')) {
    return `${playerName} não tem conta Padel1. O jogador precisa de conta para entrar numa equipa.`;
  }
  if (msg.includes('not_authorized') || msg.includes('not_authenticated')) {
    return 'Só o organizador deste torneio pode alterar os plantéis.';
  }
  if (msg.includes('player_not_found') || msg.includes('team_not_found')) {
    return 'Este plantel mudou entretanto. Fecha e volta a tentar.';
  }
  return msg || 'Não foi possível alterar o plantel.';
}
