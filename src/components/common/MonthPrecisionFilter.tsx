import React, { useMemo } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Filter } from 'lucide-react';

export interface MonthOption {
  key: string; // 'YYYY-MM' or 'all'
  label: string; // 'October 2026', 'September 2026', etc.
  shortLabel: string; // 'Oct 26'
  year: number;
  month: number; // 1-12
}

interface MonthPrecisionFilterProps {
  selectedMonth: string; // 'YYYY-MM' or 'all'
  onSelectMonth: (monthKey: string) => void;
  availableMonths?: string[]; // optional specific list of 'YYYY-MM'
  labelPrefix?: string;
  className?: string;
}

export function formatMonthKeyToLabel(monthKey: string): string {
  if (monthKey === 'all' || !monthKey) return 'All Months (All-Time)';
  const [yearStr, monthStr] = monthKey.split('-');
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10);
  if (isNaN(year) || isNaN(month)) return monthKey;
  const date = new Date(year, month - 1, 1);
  return date.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

export function formatMonthKeyToShort(monthKey: string): string {
  if (monthKey === 'all' || !monthKey) return 'All Time';
  const [yearStr, monthStr] = monthKey.split('-');
  const year = parseInt(yearStr, 10);
  const month = parseInt(monthStr, 10);
  if (isNaN(year) || isNaN(month)) return monthKey;
  const date = new Date(year, month - 1, 1);
  return date.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
}

function isMonthKey(value: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export const MonthPrecisionFilter: React.FC<MonthPrecisionFilterProps> = ({
  selectedMonth,
  onSelectMonth,
  availableMonths,
  labelPrefix = 'Period',
  className = '',
}) => {
  // Include empty months between recorded activity so reports can be checked for any period.
  const monthOptions = useMemo<MonthOption[]>(() => {
    const list: MonthOption[] = [
      { key: 'all', label: 'All Months (All-Time Record)', shortLabel: 'All Time', year: 0, month: 0 },
    ];

    const now = new Date();
    const currentMonthKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const availableMonthKeys = new Set(
      (availableMonths ?? []).filter((monthKey) => isMonthKey(monthKey)),
    );
    const hasKnownMonths = availableMonthKeys.size > 0;
    if (isMonthKey(selectedMonth)) availableMonthKeys.add(selectedMonth);
    availableMonthKeys.add(currentMonthKey);

    let earliestMonthIndex: number;
    let latestMonthIndex: number;
    if (hasKnownMonths || isMonthKey(selectedMonth)) {
      const monthIndexes = Array.from(availableMonthKeys, (monthKey) => {
        const [year, month] = monthKey.split('-').map(Number);
        return year * 12 + month - 1;
      });
      earliestMonthIndex = Math.min(...monthIndexes);
      latestMonthIndex = Math.max(...monthIndexes);
    } else {
      const currentMonthIndex = now.getFullYear() * 12 + now.getMonth();
      earliestMonthIndex = currentMonthIndex - 35;
      latestMonthIndex = currentMonthIndex;
    }

    for (let monthIndex = latestMonthIndex; monthIndex >= earliestMonthIndex; monthIndex--) {
      const year = Math.floor(monthIndex / 12);
      const month = (monthIndex % 12) + 1;
      const monthKey = `${year}-${String(month).padStart(2, '0')}`;
      list.push({
        key: monthKey,
        label: formatMonthKeyToLabel(monthKey),
        shortLabel: formatMonthKeyToShort(monthKey),
        year,
        month,
      });
    }

    return list;
  }, [availableMonths, selectedMonth]);

  // Current index for previous/next navigation
  const currentIndex = monthOptions.findIndex((opt) => opt.key === selectedMonth);

  const handlePrev = () => {
    // Going backwards in time (towards older months, which is next in descending list)
    if (currentIndex < monthOptions.length - 1) {
      onSelectMonth(monthOptions[currentIndex + 1].key);
    }
  };

  const handleNext = () => {
    // Going forwards in time (towards newer months, which is previous in descending list)
    if (currentIndex > 1) {
      onSelectMonth(monthOptions[currentIndex - 1].key);
    }
  };

  const handleCurrentMonth = () => {
    const now = new Date();
    const key = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    onSelectMonth(key);
  };

  return (
    <div className={`flex items-center gap-2 flex-wrap ${className}`}>
      {/* Month Stepper & Dropdown */}
      <div className="flex items-center bg-[#131b2e] border border-[#222a3d] hover:border-[#4edea3]/40 rounded-lg p-1 shadow-sm transition-colors">
        <button
          type="button"
          onClick={handlePrev}
          disabled={currentIndex >= monthOptions.length - 1 || selectedMonth === 'all'}
          title="Previous Month"
          className="p-1.5 rounded text-[#bbcabf] hover:text-[#4edea3] hover:bg-[#171f33] disabled:opacity-30 disabled:pointer-events-none transition-colors"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>

        <div className="flex items-center gap-2 px-2">
          <Calendar className="w-3.5 h-3.5 text-[#4edea3]" />
          <span className="text-[11px] font-mono uppercase text-[#86948a] hidden sm:inline">
            {labelPrefix}:
          </span>
          <select
            value={selectedMonth}
            onChange={(e) => onSelectMonth(e.target.value)}
            className="bg-transparent text-xs font-mono font-bold text-white focus:outline-none cursor-pointer pr-1"
          >
            {monthOptions.map((opt) => (
              <option key={opt.key} value={opt.key} className="bg-[#0b1326] text-white">
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <button
          type="button"
          onClick={handleNext}
          disabled={currentIndex <= 1 || selectedMonth === 'all'}
          title="Next Month"
          className="p-1.5 rounded text-[#bbcabf] hover:text-[#4edea3] hover:bg-[#171f33] disabled:opacity-30 disabled:pointer-events-none transition-colors"
        >
          <ChevronRight className="w-4 h-4" />
        </button>
      </div>

      {/* Quick Presets */}
      <div className="flex items-center gap-1">
        <button
          type="button"
          onClick={() => onSelectMonth('all')}
          className={`px-2.5 py-1 rounded text-xs font-mono transition-all ${
            selectedMonth === 'all'
              ? 'bg-[#4edea3] text-[#003824] font-bold shadow-sm'
              : 'bg-[#131b2e] text-[#bbcabf] hover:text-white border border-[#222a3d]'
          }`}
        >
          All Time
        </button>

        <button
          type="button"
          onClick={handleCurrentMonth}
          className={`px-2.5 py-1 rounded text-xs font-mono transition-all ${
            selectedMonth !== 'all' && selectedMonth === `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`
              ? 'bg-[#10b981] text-[#002113] font-bold shadow-sm'
              : 'bg-[#131b2e] text-[#bbcabf] hover:text-white border border-[#222a3d]'
          }`}
        >
          This Month
        </button>
      </div>
    </div>
  );
};
