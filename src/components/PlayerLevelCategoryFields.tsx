import { PLAYER_CATEGORY_OPTIONS } from '../lib/organizerPlayerAccount';
import { levelFromCategory } from '../lib/playerLevelCategory';

type Props = {
  level: string;
  category: string;
  onChange: (next: { level: string; category: string }) => void;
};

const inputClass =
  'w-full px-4 py-2 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-transparent';

export default function PlayerLevelCategoryFields({ level, category, onChange }: Props) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">Categoria *</label>
        <select
          required
          value={category}
          onChange={(e) => {
            const nextCategory = e.target.value;
            const suggested = levelFromCategory(nextCategory);
            onChange({
              category: nextCategory,
              level: level.trim() || suggested == null ? level : suggested.toFixed(1),
            });
          }}
          className={inputClass}
        >
          <option value="">—</option>
          {PLAYER_CATEGORY_OPTIONS.map((cat) => (
            <option key={cat} value={cat}>{cat}</option>
          ))}
        </select>
      </div>
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-2">Nível *</label>
        <input
          type="number"
          required
          min="0.5"
          max="7"
          step="0.01"
          value={level}
          onChange={(e) => onChange({ category, level: e.target.value })}
          className={inputClass}
          placeholder="0.5 – 7.0"
        />
      </div>
    </div>
  );
}
