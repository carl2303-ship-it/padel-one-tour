import { supabase } from './supabase';

export type ClubCourtRow = {
  id: string;
  name: string;
  type: string;
  is_active: boolean;
};

/** Campos activos do clube, como o admin os grava: ligados por club_id. */
export async function fetchActiveClubCourts(clubId: string): Promise<ClubCourtRow[]> {
  const { data, error } = await supabase
    .from('club_courts')
    .select('id, name, type, is_active')
    .eq('club_id', clubId)
    .eq('is_active', true)
    .order('sort_order');

  if (error) {
    console.error('Error fetching club courts:', error);
    return [];
  }

  return (data || []).map((court) => ({
    id: court.id,
    name: court.name,
    type: court.type || 'indoor',
    is_active: court.is_active,
  }));
}

export async function fetchActiveClubCourtsByClubIds(
  clubIds: string[],
): Promise<Array<{ club_id: string; name: string; is_active: boolean }>> {
  if (clubIds.length === 0) return [];

  const { data, error } = await supabase
    .from('club_courts')
    .select('club_id, name, is_active, sort_order')
    .in('club_id', clubIds)
    .eq('is_active', true)
    .order('sort_order');

  if (error) {
    console.error('Error fetching club courts:', error);
    return [];
  }

  return (data || []).map((court) => ({
    club_id: court.club_id,
    name: court.name,
    is_active: court.is_active,
  }));
}
