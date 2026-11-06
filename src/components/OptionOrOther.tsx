import React, { useState } from 'react';

const field = 'w-full h-9 bg-[#0b1326] border border-[#222a3d] focus:border-[#4edea3] rounded-md px-3 text-xs text-[#dae2fd] outline-none';

interface OptionOrOtherProps {
  value: string;
  onChange: (value: string) => void;
  options: string[];
  noun: string;
}

/** The same dropdown the forms always had, filled with the company's real names. When the name is not in the list (or there is no list yet), a text box takes it. */
export const OptionOrOther: React.FC<OptionOrOtherProps> = ({ value, onChange, options, noun }) => {
  const [other, setOther] = useState(false);
  const typed = other || options.length === 0 || (value !== '' && !options.includes(value));
  return (
    <div className="space-y-1.5">
      {options.length > 0 && (
        <select
          value={typed ? '__other' : value}
          onChange={(e) => {
            if (e.target.value === '__other') { setOther(true); onChange(''); }
            else { setOther(false); onChange(e.target.value); }
          }}
          className={field}
          aria-label={noun}
        >
          <option value="">Select {noun.toLowerCase()}…</option>
          {options.map((o) => <option key={o} value={o}>{o}</option>)}
          <option value="__other">Other…</option>
        </select>
      )}
      {typed && (
        <input type="text" value={value} onChange={(e) => onChange(e.target.value)} placeholder={`${noun} name`} aria-label={`${noun} name`} className={field} />
      )}
    </div>
  );
};
