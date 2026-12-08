/** Standard Padel1 Player password: `Player` + last 4 phone digits + `!` (e.g. Player3213!). */
export function defaultPlayerPassword(phone: string): string {
  return `Player${String(phone).replace(/\D/g, '').slice(-4)}!`;
}
