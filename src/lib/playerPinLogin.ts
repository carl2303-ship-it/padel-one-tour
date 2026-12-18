import { supabase } from './supabase';

export type PlayerPinLoginError =
  | 'missing_pin'
  | 'invalid_credentials'
  | 'password_required'
  | 'rate_limited'
  | 'not_found'
  | 'invalid_phone'
  | 'network';

export function isAccessPin(value: string): boolean {
  return /^\d{4}$/.test(value.trim());
}

export function playerLoginNeedsPin(hasCustomPassword: boolean | null | undefined): boolean {
  return hasCustomPassword !== false;
}

export async function signInPlayerWithPhonePin(
  phoneNumber: string,
  pinOrPassword: string,
): Promise<{ error: PlayerPinLoginError | null }> {
  const pin = pinOrPassword.trim();
  const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !anonKey) {
    return { error: 'network' };
  }

  try {
    const response = await fetch(`${supabaseUrl}/functions/v1/phone-direct-login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${anonKey}`,
        Apikey: anonKey,
      },
      body: JSON.stringify({
        phone_number: phoneNumber,
        ...(pin ? { pin } : {}),
      }),
    });

    const data = await response.json().catch(() => ({} as Record<string, unknown>));

    if (data?.success && typeof data.access_token === 'string' && typeof data.refresh_token === 'string') {
      const { error } = await supabase.auth.setSession({
        access_token: data.access_token,
        refresh_token: data.refresh_token,
      });
      return { error: error ? 'network' : null };
    }

    const code = typeof data?.error === 'string' ? data.error : '';
    if (code === 'invalid_credentials') return { error: 'invalid_credentials' };
    if (code === 'password_required') return { error: 'password_required' };
    if (code === 'rate_limited' || response.status === 429) return { error: 'rate_limited' };
    if (code === 'not_found' || response.status === 404) return { error: 'not_found' };
    if (code === 'invalid_phone') return { error: 'invalid_phone' };
    return { error: 'network' };
  } catch {
    return { error: 'network' };
  }
}
