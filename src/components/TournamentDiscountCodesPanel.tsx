import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';

type DiscountCode = {
  id: string;
  code: string;
  discount_percent: number;
  max_uses: number | null;
  used_count: number;
  active: boolean;
  expires_at: string | null;
  tournament_id: string | null;
};

type Props = {
  tournamentId: string;
  organizerUserId: string;
};

function normalizeCode(value: string) {
  return value.trim().toUpperCase().replace(/\s+/g, '');
}

export default function TournamentDiscountCodesPanel({ tournamentId, organizerUserId }: Props) {
  const [codes, setCodes] = useState<DiscountCode[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [code, setCode] = useState('');
  const [percent, setPercent] = useState('20');
  const [maxUses, setMaxUses] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [allTournaments, setAllTournaments] = useState(false);

  const loadCodes = async () => {
    setLoading(true);
    const { data, error: loadError } = await supabase
      .from('tournament_discount_codes')
      .select('id, code, discount_percent, max_uses, used_count, active, expires_at, tournament_id')
      .eq('organizer_user_id', organizerUserId)
      .or(`tournament_id.eq.${tournamentId},tournament_id.is.null`)
      .order('created_at', { ascending: false });
    if (loadError) {
      setError(loadError.message);
      setCodes([]);
    } else {
      setError('');
      setCodes((data || []) as DiscountCode[]);
    }
    setLoading(false);
  };

  useEffect(() => {
    if (tournamentId && organizerUserId) loadCodes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tournamentId, organizerUserId]);

  const handleCreate = async () => {
    const normalized = normalizeCode(code);
    const discount = Number(percent);
    if (!/^[A-Z0-9_-]{3,32}$/.test(normalized)) {
      setError('O código deve ter 3 a 32 caracteres: letras, números, _ ou -.');
      return;
    }
    if (!discount || discount <= 0 || discount > 100) {
      setError('A percentagem tem de estar entre 1 e 100.');
      return;
    }
    setSaving(true);
    setError('');
    const { error: insertError } = await supabase.from('tournament_discount_codes').insert({
      organizer_user_id: organizerUserId,
      tournament_id: allTournaments ? null : tournamentId,
      code: normalized,
      discount_percent: discount,
      max_uses: maxUses ? Number(maxUses) : null,
      expires_at: expiresAt ? new Date(`${expiresAt}T23:59:59`).toISOString() : null,
      active: true,
    });
    setSaving(false);
    if (insertError) {
      setError(insertError.message.includes('duplicate') || insertError.code === '23505'
        ? 'Já existe este código para este organizador.'
        : insertError.message);
      return;
    }
    setCode('');
    setMaxUses('');
    setExpiresAt('');
    setAllTournaments(false);
    await loadCodes();
  };

  const toggleActive = async (row: DiscountCode) => {
    const { error: updateError } = await supabase
      .from('tournament_discount_codes')
      .update({ active: !row.active, updated_at: new Date().toISOString() })
      .eq('id', row.id);
    if (updateError) {
      setError(updateError.message);
      return;
    }
    await loadCodes();
  };

  return (
    <div className="bg-white border border-gray-200 rounded-lg p-4 mt-4">
      <h3 className="text-base font-semibold text-gray-900 mb-1">Códigos de desconto</h3>
      <p className="text-xs text-gray-500 mb-4">
        O jogador introduz o código no pagamento da inscrição. Não uses os códigos da loja (TORNEIO20).
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Código</label>
          <input
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="AMIGOS20"
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
            autoCapitalize="characters"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Desconto (%)</label>
          <input
            type="number"
            min="1"
            max="100"
            value={percent}
            onChange={(e) => setPercent(e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Máx. utilizações</label>
          <input
            type="number"
            min="1"
            value={maxUses}
            onChange={(e) => setMaxUses(e.target.value)}
            placeholder="Ilimitado"
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Válido até</label>
          <input
            type="date"
            value={expiresAt}
            onChange={(e) => setExpiresAt(e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-lg text-base"
          />
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm text-gray-700 mb-3">
        <input
          type="checkbox"
          checked={allTournaments}
          onChange={(e) => setAllTournaments(e.target.checked)}
          className="w-4 h-4"
        />
        Válido em todos os meus torneios
      </label>

      {error && <p className="text-sm text-red-600 mb-3">{error}</p>}

      <button
        type="button"
        onClick={handleCreate}
        disabled={saving}
        className="w-full sm:w-auto px-4 py-2 bg-blue-600 text-white rounded-lg text-sm font-medium disabled:opacity-50"
      >
        {saving ? 'A guardar…' : 'Criar código'}
      </button>

      <div className="mt-4 space-y-2">
        {loading ? (
          <p className="text-sm text-gray-500">A carregar códigos…</p>
        ) : codes.length === 0 ? (
          <p className="text-sm text-gray-500">Ainda não há códigos neste torneio.</p>
        ) : (
          codes.map((row) => (
            <div
              key={row.id}
              className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border border-gray-200 rounded-lg px-3 py-2"
            >
              <div>
                <p className="text-sm font-semibold text-gray-900">
                  {row.code} · {Number(row.discount_percent)}%
                </p>
                <p className="text-xs text-gray-500">
                  {row.tournament_id ? 'Só neste torneio' : 'Todos os torneios'}
                  {' · '}
                  {row.used_count}{row.max_uses != null ? `/${row.max_uses}` : ''} usos
                  {row.expires_at ? ` · até ${new Date(row.expires_at).toLocaleDateString('pt-PT')}` : ''}
                  {row.active ? '' : ' · inactivo'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => toggleActive(row)}
                className="px-3 py-2 text-sm border border-gray-300 rounded-lg"
              >
                {row.active ? 'Desactivar' : 'Activar'}
              </button>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
