import { Building2, X } from 'lucide-react';
import { SelectV2 } from '../../components/v2';

type Department = { id: string; name: string };

export function RequisitionDepartments({
  options, primary, primaryName, shared, savedShared, primaryError, sharedError, readOnly,
  onPrimaryChange, onSharedChange,
}: {
  options?: Department[];
  primary: string;
  primaryName?: string | null;
  shared: string[];
  savedShared?: Department[];
  primaryError?: string;
  sharedError?: string;
  readOnly?: boolean;
  onPrimaryChange: (id: string) => void;
  onSharedChange: (ids: string[]) => void;
}) {
  const available = options ?? [];
  const selected = shared.map((id) => ({
    id,
    name: available.find((option) => option.id === id)?.name
      ?? savedShared?.find((option) => option.id === id)?.name
      ?? 'Unavailable department',
  }));
  const remaining = available.filter(({ id }) => id !== primary && !shared.includes(id));
  const primaryUnavailable = primary && !available.some(({ id }) => id === primary);

  return (
    <fieldset className="rf2-req__extract-skills-block">
      <legend className="rf2-req__extract-skills-label"><span><Building2 size={15} aria-hidden="true" />Departments</span></legend>
      <SelectV2 label="Department" hint="Primary department for this requisition." value={primary}
        disabled={readOnly || (!available.length && !primary)} error={primaryError}
        onChange={(event) => onPrimaryChange(event.target.value)}>
        <option value="">No primary department</option>
        {primaryUnavailable ? <option value={primary} disabled>{primaryName ?? 'Unavailable department'}</option> : null}
        {available.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </SelectV2>
      {selected.length ? (
        <ul className="rf2-req__extract-skills-list" aria-label="Shared departments">
          {selected.map(({ id, name }) => (
            <li className="rf2-req__extract-chip" key={id}>
              {name}
              {!readOnly ? <button type="button" className="rf2-req__extract-chip-del" aria-label={`Remove shared department ${name}`}
                onClick={() => onSharedChange(shared.filter((item) => item !== id))}><X size={14} aria-hidden="true" /></button> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {!readOnly ? (
        <SelectV2 label="Add shared department" value="" disabled={!remaining.length || shared.length >= 100} error={sharedError}
          hint={available.length ? 'Add other departments that share this opening.' : 'Add active departments in Master data to select them here.'}
          onChange={(event) => { if (event.target.value) onSharedChange([...shared, event.target.value]); }}>
          <option value="">{remaining.length ? 'Choose a department' : 'No departments to add'}</option>
          {remaining.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </SelectV2>
      ) : null}
    </fieldset>
  );
}
