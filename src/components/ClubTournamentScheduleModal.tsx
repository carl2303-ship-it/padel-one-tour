import { useMemo, useState } from 'react';
import { Calendar, Loader2, Save, X } from 'lucide-react';
import { supabase } from '../lib/supabase';
import type {
  ClubLeagueConfrontation,
  ClubLeagueMatchday,
  ClubLeagueTeam,
  Tournament,
} from '../lib/supabase';
import { formatEuDate, parseEuDate, parseEuTime } from '../lib/clubLeagueScheduler';
import {
  clampClubTournamentQuantity,
  clubTournamentQuantityDraft,
  type ClubTournamentQuantityDraft,
} from '../lib/clubTournamentRules';
import MiniMonthDatePicker from './MiniMonthDatePicker';

type Row = {
  number: number;
  day: string;
  time: string;
};

type Props = {
  tournament: Tournament;
  teams: ClubLeagueTeam[];
  categoryId: string | null;
  existingMatchdays: ClubLeagueMatchday[];
  existingConfrontations: ClubLeagueConfrontation[];
  onClose: () => void;
  onSuccess: () => void;
};

function timeFromConfrontation(value: string | null | undefined, fallback: string): string {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export default function ClubTournamentScheduleModal({
  tournament,
  teams,
  categoryId,
  existingMatchdays,
  existingConfrontations,
  onClose,
  onSuccess,
}: Props) {
  const fallbackTime = (tournament.start_time || '18:00').slice(0, 5);
  const startDate = tournament.start_date || new Date().toISOString().slice(0, 10);
  const orderedTeams = useMemo(
    () => [...teams].sort((a, b) => (a.registration_order || 0) - (b.registration_order || 0)),
    [teams],
  );

  const [count, setCount] = useState<ClubTournamentQuantityDraft>(() => Math.max(existingMatchdays.length || 2, 1));
  const [rows, setRows] = useState<Row[]>(() => {
    const initialCount = Math.max(existingMatchdays.length || 2, 1);
    return Array.from({ length: initialCount }, (_, index) => {
      const md = existingMatchdays.find((item) => item.matchday_number === index + 1);
      const conf = existingConfrontations.find((item) => item.matchday_id === md?.id);
      return {
        number: index + 1,
        day: formatEuDate(md?.matchday_date || startDate),
        time: timeFromConfrontation(conf?.scheduled_time, fallbackTime),
      };
    });
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const resize = (nextCount: number) => {
    const safe = clampClubTournamentQuantity(nextCount, 1, 12);
    setCount(safe);
    setRows((prev) =>
      Array.from({ length: safe }, (_, index) => prev[index] || {
        number: index + 1,
        day: prev[prev.length - 1]?.day || formatEuDate(startDate),
        time: prev[prev.length - 1]?.time || fallbackTime,
      }),
    );
  };

  const commitCount = () => {
    resize(clampClubTournamentQuantity(count, 1, 12));
  };

  const save = async () => {
    setError('');
    if (orderedTeams.length < 2) {
      setError('Cria as duas equipas antes de marcar as jornadas.');
      return;
    }
    const safeCount = clampClubTournamentQuantity(count, 1, 12);
    resize(safeCount);
    const matchdaysToSave = Array.from({ length: safeCount }, (_, index) => rows[index] || {
      number: index + 1,
      day: rows[rows.length - 1]?.day || formatEuDate(startDate),
      time: rows[rows.length - 1]?.time || fallbackTime,
    }).map((row, index) => ({ ...row, number: index + 1 }));
    const parsed = matchdaysToSave.map((row) => {
      const iso = parseEuDate(row.day);
      const time = parseEuTime(row.time);
      return { ...row, iso, time };
    });
    const bad = parsed.find((row) => !row.iso || !row.time);
    if (bad) {
      setError(`A jornada ${bad.number} precisa de um dia (dd/MM/aaaa) e de uma hora (HH:mm). Corrige essa jornada e grava outra vez.`);
      return;
    }

    if (existingMatchdays.length > 0 || existingConfrontations.length > 0) {
      const ok = confirm('Gravar estas jornadas substitui o calendário actual e apaga as duplas e os resultados já lançados. Continuar?');
      if (!ok) return;
    }

    setBusy(true);
    try {
      let delConf = supabase.from('club_league_confrontations').delete().eq('tournament_id', tournament.id);
      delConf = categoryId ? delConf.eq('category_id', categoryId) : delConf.is('category_id', null);
      const { error: delConfErr } = await delConf;
      if (delConfErr) throw delConfErr;

      let delMd = supabase.from('club_league_matchdays').delete().eq('tournament_id', tournament.id);
      delMd = categoryId ? delMd.eq('category_id', categoryId) : delMd.is('category_id', null);
      const { error: delMdErr } = await delMd;
      if (delMdErr) throw delMdErr;

      const home = orderedTeams[0];
      const away = orderedTeams[1];

      for (const row of parsed) {
        const { data: md, error: mdErr } = await supabase
          .from('club_league_matchdays')
          .insert({
            tournament_id: tournament.id,
            category_id: categoryId,
            matchday_number: row.number,
            matchday_date: row.iso,
            matchday_date_2: null,
            label: `Jornada ${row.number}`,
            leg: 'home',
          })
          .select('id')
          .single();
        if (mdErr) throw mdErr;

        const { error: confErr } = await supabase.from('club_league_confrontations').insert({
          tournament_id: tournament.id,
          category_id: categoryId,
          matchday_id: md.id,
          home_team_id: home.id,
          away_team_id: away.id,
          scheduled_time: `${row.iso}T${row.time}:00`,
          venue: null,
          status: 'scheduled',
        });
        if (confErr) throw confErr;
      }

      const dates = parsed.map((row) => row.iso!).sort();
      await supabase
        .from('tournaments')
        .update({ start_date: dates[0], end_date: dates[dates.length - 1] })
        .eq('id', tournament.id);

      onSuccess();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Não foi possível gravar as jornadas.';
      setError(`${msg} Confirma as datas e tenta outra vez.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col">
        <div className="p-4 border-b flex items-center justify-between">
          <div>
            <h2 className="text-xl font-semibold flex items-center gap-2">
              <Calendar className="w-5 h-5 text-emerald-600" />
              Jornadas do torneio
            </h2>
            <p className="text-base text-gray-700 mt-1 leading-relaxed">
              Escolhe quantas jornadas há e, para cada uma, o dia e a hora. Podem ser no mesmo dia a horas diferentes, ou em dias diferentes.
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 hover:bg-gray-100 rounded">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto flex-1 space-y-4">
          <label className="block text-base font-semibold text-gray-800">
            Número de jornadas
            <input
              type="number"
              min={1}
              max={12}
              value={count}
              onChange={(e) => setCount(clubTournamentQuantityDraft(e.target.value))}
              onBlur={commitCount}
              className="mt-2 w-28 px-3 py-3 text-xl border rounded-lg"
            />
          </label>

          {error && (
            <div className="bg-red-50 text-red-800 text-base px-3 py-3 rounded-lg leading-relaxed">{error}</div>
          )}

          {rows.map((row, index) => (
            <div key={row.number} className="border rounded-lg p-3 space-y-2">
              <p className="text-lg font-semibold">Jornada {row.number}</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <MiniMonthDatePicker
                  label="Dia"
                  value={row.day}
                  onChange={(eu) =>
                    setRows((prev) => prev.map((item, i) => (i === index ? { ...item, day: eu } : item)))
                  }
                />
                <label className="block text-base font-medium text-gray-800">
                  Hora
                  <input
                    type="time"
                    value={row.time}
                    onChange={(e) =>
                      setRows((prev) => prev.map((item, i) => (i === index ? { ...item, time: e.target.value } : item)))
                    }
                    className="mt-1 w-full px-3 py-3 text-xl border rounded-lg"
                  />
                </label>
              </div>
            </div>
          ))}
        </div>

        <div className="p-4 border-t flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-4 py-3 text-base border rounded-lg">
            Cancelar
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={save}
            className="px-4 py-3 text-base bg-emerald-600 text-white rounded-lg disabled:opacity-50 inline-flex items-center gap-2"
          >
            {busy ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
            Gravar jornadas
          </button>
        </div>
      </div>
    </div>
  );
}
