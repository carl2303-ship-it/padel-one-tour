import { useState, useEffect, useContext } from 'react';
import { supabase } from './supabase';
import { AuthContext } from './authContext';
import { getBrandLogoUrl, getActiveOrganizationLogo } from './organizationTheme';

const LAST_LOGO_KEY = 'tour-last-organizer-logo';

function userLogoKey(userId: string) {
  return `tour-organizer-logo:${userId}`;
}

function readCachedLogo(userId?: string): string | null {
  try {
    if (userId) return localStorage.getItem(userLogoKey(userId));
    return localStorage.getItem(LAST_LOGO_KEY);
  } catch {
    return null;
  }
}

function writeCachedLogo(userId: string, url: string | null, isOwnSession: boolean) {
  try {
    if (url) {
      localStorage.setItem(userLogoKey(userId), url);
      if (isOwnSession) localStorage.setItem(LAST_LOGO_KEY, url);
    } else {
      localStorage.removeItem(userLogoKey(userId));
      if (isOwnSession) localStorage.removeItem(LAST_LOGO_KEY);
    }
  } catch {
    // storage unavailable
  }
}

export function useCustomLogo(userId?: string) {
  const authContext = useContext(AuthContext);
  const user = authContext?.user;
  const targetUserId = userId || user?.id;

  const [logoUrl, setLogoUrl] = useState<string | null>(() => readCachedLogo(targetUserId));
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    if (!targetUserId) {
      setLogoUrl(readCachedLogo());
      setLoading(false);
      return;
    }

    setLogoUrl(readCachedLogo(targetUserId));

    (async () => {
      try {
        const { data } = await supabase
          .from('user_logo_settings')
          .select('logo_url')
          .eq('user_id', targetUserId)
          .maybeSingle();

        if (cancelled) return;
        const url = data?.logo_url?.trim() || null;
        setLogoUrl(url);
        writeCachedLogo(targetUserId, url, !userId || userId === user?.id);
      } catch (error) {
        console.error('Error loading custom logo:', error);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [targetUserId]);

  const fallbackLogoUrl = getActiveOrganizationLogo() || getBrandLogoUrl();

  return {
    logoUrl: logoUrl || fallbackLogoUrl,
    hasCustomLogo: !!logoUrl,
    loading,
  };
}
