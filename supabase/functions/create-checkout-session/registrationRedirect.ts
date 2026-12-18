/** Success/cancel redirects after tournament Stripe checkout — never Boost/store. */

const FALLBACK = "https://padel1.app";

/**
 * Resolve post-payment redirect for tournament registration.
 * Blocks discontinued boostpadel.store and remaps legacy/store hosts to padel1.app
 * (player app — never the Pro Store after a tournament fee payment).
 */
export function resolveRegistrationRedirectUrl(raw: string | null | undefined): string {
  if (!raw || !String(raw).trim()) return FALLBACK;
  let parsed: URL;
  try {
    parsed = new URL(String(raw).trim());
  } catch {
    return FALLBACK;
  }

  const host = parsed.hostname.replace(/^www\./i, "").toLowerCase();
  const path = parsed.pathname.replace(/\/+$/, "") || "/";

  if (host.includes("boostpadel") || host.includes("boospadel")) {
    return FALLBACK;
  }
  // Loja (canónica ou legacy) não é destino pós-inscrição de torneio
  if (
    host === "store.padel1.app" ||
    host === "store.padel.app" ||
    (host === "sportsevents.app" && (path === "/store" || path.startsWith("/store/")))
  ) {
    return FALLBACK;
  }

  return parsed.toString().replace(/\/$/, "") === raw.trim().replace(/\/$/, "")
    ? raw.trim()
    : parsed.origin + parsed.pathname.replace(/\/$/, "");
}

/** Only hosted Stripe Checkout URLs are safe to open as payment pages. */
export function isStripeCheckoutUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
    if (host.includes("boostpadel") || host.includes("boospadel")) return false;
    return host === "checkout.stripe.com" || host.endsWith(".stripe.com");
  } catch {
    return false;
  }
}
