import { MATCH_DURATION_OPTIONS, type KnockoutPhaseKey, type KnockoutRoundDurations } from '../lib/matchDuration';

const PHASES: Array<{ key: KnockoutPhaseKey; label: string }> = [
  { key: 'round_of_32', label: '1/16' },
  { key: 'round_of_16', label: 'Oitavos' },
  { key: 'quarterfinal', label: 'Quartos' },
  { key: 'semifinal', label: 'Meias' },
  { key: 'final', label: 'Final' },
];

type Props = {
  value: KnockoutRoundDurations | null | undefined;
  onChange: (next: KnockoutRoundDurations | null) => void;
  emptyLabel: string;
  hint: string;
  phases?: KnockoutPhaseKey[];
};

export default function KnockoutPhaseDurationFields({
  value,
  onChange,
  emptyLabel,
  hint,
  phases,
}: Props) {
  const shown = PHASES.filter((phase) => !phases || phases.includes(phase.key));
  return (
    <div className="flex flex-col gap-1 min-w-0">
      <div className="flex flex-wrap gap-2">
        {shown.map((phase) => (
          <label key={phase.key} className="flex items-center gap-1 text-xs text-gray-600">
            <span>{phase.label}</span>
            <select
              value={value?.[phase.key] || ''}
              onChange={(e) => {
                const raw = e.target.value;
                const next: KnockoutRoundDurations = { ...(value || {}) };
                if (!raw) delete next[phase.key];
                else next[phase.key] = parseInt(raw, 10);
                const empty = Object.values(next).every((item) => item == null);
                onChange(empty ? null : next);
              }}
              className="text-sm border border-gray-300 rounded px-1.5 py-1"
              aria-label={phase.label}
            >
              <option value="">{emptyLabel}</option>
              {MATCH_DURATION_OPTIONS.map((min) => (
                <option key={min} value={min}>{min} min</option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <p className="text-[11px] sm:text-xs text-gray-500 leading-snug max-w-md">{hint}</p>
    </div>
  );
}
