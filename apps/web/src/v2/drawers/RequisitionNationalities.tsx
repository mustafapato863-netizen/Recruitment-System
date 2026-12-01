import { useId, useMemo, useState } from 'react';
import { ChevronDown, Globe2, Search } from 'lucide-react';
import { findWorldNationality, nationalityIdentity, nationalityTextKey, WORLD_NATIONALITIES } from '@recruitflow/validation';
import { InputV2 } from '../../components/v2';

interface RequisitionNationalitiesProps {
  options: readonly string[] | null | undefined;
  selected: readonly string[];
  onToggle: (name: string) => void;
  readOnly?: boolean;
}

export function RequisitionNationalities({ options, selected, onToggle, readOnly = false }: RequisitionNationalitiesProps) {
  const panelId = useId();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const choices = useMemo(() => {
    const existing = new Map<string, string>();
    for (const name of options ?? []) {
      const clean = name.trim();
      if (clean && !existing.has(nationalityIdentity(clean))) existing.set(nationalityIdentity(clean), clean);
    }
    for (const name of selected) {
      const clean = name.trim();
      if (clean && !existing.has(nationalityIdentity(clean))) existing.set(nationalityIdentity(clean), clean);
    }
    const standard = WORLD_NATIONALITIES.map((option) => {
      const value = existing.get(option.code) ?? option.value;
      return { value, terms: [value, ...option.aliases] };
    });
    const custom = [...existing.values()]
      .filter((name) => !findWorldNationality(name))
      .map((name) => ({ value: name, terms: [name] }));
    return [...standard, ...custom].sort((a, b) => a.value.localeCompare(b.value, 'en'));
  }, [options, selected]);
  const query = nationalityTextKey(search);
  const filtered = query
    ? choices.filter((choice) => choice.terms.some((term) => nationalityTextKey(term).includes(query)))
    : choices;

  return (
    <fieldset className="rf2-req__nationalities">
      <legend className="rf2-field__label">Nationality preference (optional)</legend>
      <p className="rf2-jtable__sub">For recruiter reference only.</p>
      {selected.length > 0 ? (
        <ul className="rf2-req__nationalities-selected" aria-label="Selected nationalities">
          {selected.map((name) => <li key={name}>{name}</li>)}
        </ul>
      ) : null}
      {readOnly ? (selected.length === 0 ? <p className="rf2-jtable__sub">None selected</p> : null) : choices.length > 0 ? (
        <>
          <button type="button" className="rf2-req__nationalities-trigger" aria-expanded={open} aria-controls={open ? panelId : undefined}
            onClick={() => { setOpen(!open); setSearch(''); }}>
            <Globe2 aria-hidden="true" />
            <span>{selected.length ? 'Edit nationalities' : 'Choose nationalities'}</span>
            <ChevronDown className="rf2-req__nationalities-chevron" aria-hidden="true" />
          </button>
          {open ? (
            <div className="rf2-req__nationalities-panel" id={panelId}>
              <InputV2 label="Search nationalities" placeholder="Search by country or nationality" type="search" leadingIcon={<Search />}
                value={search} onChange={(event) => setSearch(event.target.value)} />
              {filtered.length > 0 ? (
                <div className="rf2-req__nationalities-list">
                  {filtered.map((choice) => (
                    <label key={choice.value} className="rf2-req__nationality">
                      <input type="checkbox" checked={selected.includes(choice.value)} onChange={() => onToggle(choice.value)} />
                      <span>{choice.value}</span>
                    </label>
                  ))}
                </div>
              ) : <p className="rf2-jtable__sub" role="status">No nationalities match your search.</p>}
            </div>
          ) : null}
        </>
      ) : <p className="rf2-jtable__sub">Loading nationalities…</p>}
    </fieldset>
  );
}
