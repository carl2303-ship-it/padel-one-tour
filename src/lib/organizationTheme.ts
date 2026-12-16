import { boostpadelSupabase, Organization } from './boostpadelSupabase';
import { supabase } from './supabase';

export type ThemeBrand = 'boost' | 'padel1';

const RESERVED_PATHS = new Set([
  'tournament',
  'register',
  'login',
  'assets',
  'api',
  'service-worker.js',
  'manifest.json',
]);

export const BRAND_LOGOS: Record<ThemeBrand, string> = {
  boost:
    'https://rqiwnxcexsccguruiteq.supabase.co/storage/v1/object/sign/Logos/Boostpadel-logo.png?token=eyJraWQiOiJzdG9yYWdlLXVybC1zaWduaW5nLWtleV81OWQyMTAwNy1kOWY2LTQwZjktYWY4NC02MDBlZDJkZGQ0MTkiLCJhbGciOiJIUzI1NiJ9.eyJ1cmwiOiJMb2dvcy9Cb29zdHBhZGVsLWxvZ28ucG5nIiwiaWF0IjoxNzY5NjAzMDg5LCJleHAiOjIwODQ5NjMwODl9.NZ_fLlxEIFXTHM3PyKW-UJa-YF32fdVTqkLJrbGXhg0',
  padel1: '/icon-512.png',
};

let cachedOrganization: Organization | null = null;
let cachedBrand: ThemeBrand | null = null;
let cachedOrganizationLogo: string | null = null;

export function extractTenantSlug(): string | null {
  const segment = window.location.pathname.split('/').filter(Boolean)[0];
  if (!segment || RESERVED_PATHS.has(segment)) return null;
  return segment.toLowerCase();
}

export function getDefaultBrandFromHost(): ThemeBrand {
  const host = window.location.hostname.toLowerCase();
  if (host.includes('boostpadel')) return 'boost';
  return 'padel1';
}

function parseHex(hex: string): [number, number, number] | null {
  const normalized = hex.replace('#', '');
  if (normalized.length !== 6) return null;
  return [
    parseInt(normalized.slice(0, 2), 16),
    parseInt(normalized.slice(2, 4), 16),
    parseInt(normalized.slice(4, 6), 16),
  ];
}

function toHex(r: number, g: number, b: number): string {
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function darkenHex(hex: string, amount = 0.12): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const [r, g, b] = rgb;
  return toHex(
    Math.max(0, Math.round(r * (1 - amount))),
    Math.max(0, Math.round(g * (1 - amount))),
    Math.max(0, Math.round(b * (1 - amount))),
  );
}

function mixWithWhite(hex: string, whiteRatio: number): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const mix = 1 - whiteRatio;
  return toHex(
    Math.round(rgb[0] * mix + 255 * whiteRatio),
    Math.round(rgb[1] * mix + 255 * whiteRatio),
    Math.round(rgb[2] * mix + 255 * whiteRatio),
  );
}

const BRAND_TINT_VARS = [
  ['--brand-tint-50', 0.92],
  ['--brand-tint-100', 0.85],
  ['--brand-tint-200', 0.75],
  ['--brand-tint-300', 0.55],
  ['--brand-tint-400', 0.35],
  ['--brand-tint-800', null],
  ['--brand-tint-900', null],
] as const;

function applyPrimaryTintVars(root: HTMLElement, primary: string) {
  for (const [name, whiteRatio] of BRAND_TINT_VARS) {
    if (whiteRatio === null) continue;
    root.style.setProperty(name, mixWithWhite(primary, whiteRatio));
  }
  root.style.setProperty('--brand-tint-800', darkenHex(primary, 0.25));
  root.style.setProperty('--brand-tint-900', darkenHex(primary, 0.4));
}

function clearPrimaryTintVars(root: HTMLElement) {
  for (const [name] of BRAND_TINT_VARS) {
    root.style.removeProperty(name);
  }
}

export function applyOrganizationColors(org: Organization | null, brand: ThemeBrand) {
  const root = document.documentElement;
  const primary = org?.primary_color?.trim() || null;

  if (primary && /^#[0-9A-Fa-f]{6}$/.test(primary)) {
    root.style.setProperty('--brand-primary', primary);
    root.style.setProperty('--brand-primary-hover', darkenHex(primary));
    applyPrimaryTintVars(root, primary);
    root.dataset.customColors = 'true';
  } else {
    root.style.removeProperty('--brand-primary');
    root.style.removeProperty('--brand-primary-hover');
    clearPrimaryTintVars(root);
    root.dataset.customColors = 'false';
  }

  const accent = org?.accent_color?.trim() || null;
  if (accent && /^#[0-9A-Fa-f]{6}$/.test(accent)) {
    root.style.setProperty('--brand-accent', accent);
  } else {
    root.style.removeProperty('--brand-accent');
  }

  root.dataset.brand = brand;
}

export function applyThemeBrand(brand: ThemeBrand) {
  document.documentElement.classList.remove('theme-boost', 'theme-padel1');
  document.documentElement.classList.add(brand === 'boost' ? 'theme-boost' : 'theme-padel1');
  document.documentElement.dataset.brand = brand;
  cachedBrand = brand;
}

export function getActiveBrand(): ThemeBrand {
  return cachedBrand || getDefaultBrandFromHost();
}

export function getActiveOrganization(): Organization | null {
  return cachedOrganization;
}

export function getActiveOrganizationLogo(): string | null {
  return cachedOrganizationLogo;
}

export function getBrandLogoUrl(brand?: ThemeBrand): string {
  return BRAND_LOGOS[brand || getActiveBrand()];
}

export async function initializeOrganizationTheme(): Promise<{
  org: Organization | null;
  brand: ThemeBrand;
}> {
  const slug = extractTenantSlug();
  let brand = getDefaultBrandFromHost();
  let org: Organization | null = null;

  if (slug) {
    const { data, error } = await boostpadelSupabase
      .from('organizations')
      .select('*')
      .eq('slug', slug)
      .maybeSingle();

    if (!error && data) {
      org = data as Organization;
      brand = org.source === 'boost' ? 'boost' : 'padel1';

      if (org.language) {
        localStorage.setItem('preferred-language', org.language);
      }

      if (org.tour_user_id) {
        const { data: logoRow } = await supabase
          .from('user_logo_settings')
          .select('logo_url')
          .eq('user_id', org.tour_user_id)
          .maybeSingle();
        cachedOrganizationLogo = logoRow?.logo_url?.trim() || null;
      }
    }
  }

  cachedOrganization = org;
  applyThemeBrand(brand);
  applyOrganizationColors(org, brand);
  return { org, brand };
}
