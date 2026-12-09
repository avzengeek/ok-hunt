// Create / edit a property (hunting area) and start drawing its boundary.
import { useState } from 'react';
import { DEFAULT_NORTH_LOCATIONS, type Property, type PropertyInput } from '@ok-hunt/shared';
import { Sheet } from './Sheet';
import { OfflineMap } from './OfflineMap';

interface Props {
  property: Property | null; // null = creating a new one
  saving: boolean;
  onSave: (fields: { name: string; notes: string; north_locations: PropertyInput['north_locations'] }) => void;
  onDrawBoundary: () => void;
  onDelete: () => void;
  onToast: (msg: string) => void;
  onClose: () => void;
}

export function PropertySheet({ property, saving, onSave, onDrawBoundary, onDelete, onToast, onClose }: Props) {
  const [name, setName] = useState(property?.name ?? '');
  const [notes, setNotes] = useState(property?.notes ?? '');
  const [north, setNorth] = useState(property?.north_locations ?? DEFAULT_NORTH_LOCATIONS);
  // The defaults plus any custom spots this property already has.
  const spots = [...DEFAULT_NORTH_LOCATIONS, ...(property?.north_locations ?? []).filter(
    (l) => !DEFAULT_NORTH_LOCATIONS.some((d) => d.name === l.name),
  )];

  return (
    <Sheet title={property ? 'Property' : 'New property'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) onSave({ name: name.trim(), notes, north_locations: north });
        }}
      >
        <label className="field-label" htmlFor="prop-name">Name</label>
        <input id="prop-name" value={name} maxLength={120} placeholder="e.g. The Ranch" onChange={(e) => setName(e.target.value)} />

        <label className="field-label" htmlFor="prop-notes">Notes</label>
        <textarea id="prop-notes" rows={3} value={notes} maxLength={5000} placeholder="Gate codes, landowner contact, rules…" onChange={(e) => setNotes(e.target.value)} />

        {property && (
          <>
            <label className="field-label">Freeze check-ins up north</label>
            <p className="hint">
              The duck forecast adds points when these places have a hard freeze, because it pushes birds south.
            </p>
            {spots.map((spot) => {
              const on = north.some((l) => l.name === spot.name);
              return (
                <button key={spot.name} type="button" role="switch" aria-checked={on}
                  className={'toggle-row' + (on ? ' on' : '')}
                  onClick={() => setNorth(on ? north.filter((l) => l.name !== spot.name) : [...north, spot])}>
                  <span className="toggle-text"><span className="toggle-label">{spot.name}</span></span>
                  <span className="switch" aria-hidden />
                </button>
              );
            })}
          </>
        )}

        {property && (
          <p className="hint">
            {property.boundary ? `Boundary: ${property.acres?.toLocaleString()} acres.` : 'No boundary drawn yet.'}
          </p>
        )}

        <div className="actions">
          <button type="submit" className="btn primary" disabled={saving || !name.trim()}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          {property && (
            <>
              <button type="button" className="btn" onClick={onDrawBoundary}>
                {property.boundary ? 'Redraw boundary' : 'Draw boundary'}
              </button>
              <button
                type="button"
                className="btn danger"
                onClick={() => {
                  if (confirm(`Delete "${property.name}" and all its pins?`)) onDelete();
                }}
              >
                Delete
              </button>
            </>
          )}
        </div>
      </form>
      {property && <OfflineMap property={property} onToast={onToast} />}
    </Sheet>
  );
}
