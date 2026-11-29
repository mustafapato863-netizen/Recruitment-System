import { useEffect, useId, useMemo, useState } from 'react';
import { Check, Globe2 } from 'lucide-react';
import { findWorldNationality, nationalityIdentity, nationalityTextKey, WORLD_NATIONALITIES } from '@recruitflow/validation';
import { InputV2 } from './Field';
import './nationality-select.css';

interface NationalitySelectProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
  configured?: readonly string[];
  emptyLabel?: string;
}

export function NationalitySelect({ label, value, onChange, configured = [], emptyLabel = 'Not specified' }: NationalitySelectProps) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const choices = useMemo(() => {
    const existing = new Map<string, string>();
    for (const name of configured) {
      const clean = name.trim();
      if (clean && !existing.has(nationalityIdentity(clean))) existing.set(nationalityIdentity(clean), clean);
    }
    if (value) existing.set(nationalityIdentity(value), value);
    const standard = WORLD_NATIONALITIES.map((option) => {
      const selectedValue = existing.get(option.code) ?? option.value;
      const display = nationalityTextKey(selectedValue) === nationalityTextKey(option.country)
        ? option.country : option.country + ' (' + selectedValue + ')';
      return { value: selectedValue, label: display, terms: [display, ...option.aliases] };
    });
    const custom = [...existing.values()].filter((name) => !findWorldNationality(name))
      .map((name) => ({ value: name, label: name, terms: [name] }));
    return [...standard, ...custom].sort((a, b) => a.label.localeCompare(b.label, 'en'));
  }, [configured, value]);
  const search = nationalityTextKey(query ?? '');
  const options = search
    ? choices.filter((option) => option.terms.some((term) => nationalityTextKey(term).includes(search)))
    : [{ value: '', label: emptyLabel }, ...choices];
  const selectedLabel = choices.find((option) => option.value === value)?.label ?? value;

  useEffect(() => {
    if (open && active >= 0) document.getElementById(listId + '-' + active)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, active, listId]);

  const close = () => { setOpen(false); setQuery(null); setActive(-1); };
  const commit = (next: string) => { onChange(next); close(); };

  return (
    <div className="rf2-nationality">
      <InputV2
        label={label}
        leadingIcon={<Globe2 />}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && options[active] ? listId + '-' + active : undefined}
        autoComplete="off"
        placeholder="Search by country or nationality"
        value={query ?? selectedLabel}
        onFocus={(event) => { setOpen(true); event.currentTarget.select(); }}
        onClick={() => setOpen(true)}
        onBlur={close}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); setActive(-1); }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && open) {
            event.preventDefault();
            event.stopPropagation();
            close();
          } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setOpen(true);
            const direction = event.key === 'ArrowDown' ? 1 : -1;
            if (options.length) setActive((index) => index < 0
              ? (direction === 1 ? 0 : options.length - 1)
              : (index + direction + options.length) % options.length);
          } else if (event.key === 'Enter' && open) {
            event.preventDefault();
            const option = options[active] ?? (search && options.length === 1 ? options[0] : undefined);
            if (option) commit(option.value);
          }
        }}
      />
      {open ? (
        <div className="rf2-nationality__popup">
          <ul id={listId} role="listbox" aria-label={label} className="rf2-nationality__list">
            {options.map((option, index) => (
              <li
                key={option.value}
                id={listId + '-' + index}
                role="option"
                aria-selected={value === option.value}
                data-active={active === index || undefined}
                className="rf2-select__option"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => commit(option.value)}
              >
                <span>{option.label}</span>{value === option.value ? <Check aria-hidden="true" /> : null}
              </li>
            ))}
          </ul>
          {options.length === 0 ? <p role="status" className="rf2-select__empty">No nationalities match that search.</p> : null}
        </div>
      ) : null}
    </div>
  );
}
