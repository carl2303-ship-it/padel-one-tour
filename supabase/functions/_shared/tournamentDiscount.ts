/** Códigos de desconto da inscrição de torneio (não é promo da loja). */

export type DiscountCodeRow = {
  id: string;
  organizer_user_id: string;
  tournament_id: string | null;
  code: string;
  discount_percent: number | string;
  max_uses: number | null;
  used_count: number;
  active: boolean;
  expires_at: string | null;
};

export function normalizeDiscountCode(raw: unknown): string {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
}

export function applyPercentDiscount(totalFeeEuros: number, percent: number): number {
  const fee = Number(totalFeeEuros) || 0;
  const pct = Number(percent) || 0;
  if (fee <= 0 || pct <= 0) return Math.max(0, fee);
  const discounted = fee * (1 - Math.min(100, pct) / 100);
  return Math.round(discounted * 100) / 100;
}

export function discountErrorMessage(kind: "invalid" | "expired" | "exhausted" | "inactive"): string {
  if (kind === "expired") return "Este código de desconto já expirou.";
  if (kind === "exhausted") return "Este código de desconto já atingiu o limite de utilizações.";
  if (kind === "inactive") return "Este código de desconto já não está activo.";
  return "Código de desconto inválido.";
}

export async function lookupTournamentDiscount(
  supabase: { from: (table: string) => any },
  opts: {
    code: string;
    tournamentId: string;
    organizerUserId: string;
  },
): Promise<{ row: DiscountCodeRow } | { error: string }> {
  const code = normalizeDiscountCode(opts.code);
  if (!code) return { error: discountErrorMessage("invalid") };

  const { data, error } = await supabase
    .from("tournament_discount_codes")
    .select(
      "id, organizer_user_id, tournament_id, code, discount_percent, max_uses, used_count, active, expires_at",
    )
    .eq("organizer_user_id", opts.organizerUserId)
    .eq("code", code)
    .maybeSingle();

  if (error || !data) return { error: discountErrorMessage("invalid") };

  const row = data as DiscountCodeRow;
  if (row.tournament_id && row.tournament_id !== opts.tournamentId) {
    return { error: discountErrorMessage("invalid") };
  }
  if (!row.active) return { error: discountErrorMessage("inactive") };
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) {
    return { error: discountErrorMessage("expired") };
  }
  if (row.max_uses != null && Number(row.used_count) >= Number(row.max_uses)) {
    return { error: discountErrorMessage("exhausted") };
  }
  return { row };
}
