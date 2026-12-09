// Create / edit a property (hunting area) and start drawing its boundary.
import { useState } from 'react';
import type { Property } from '@ok-hunt/shared';
import { Sheet } from './Sheet';

interface Props {
  property: Property | null; // null = creating a new one
  saving: boolean;
  onSave: (fields: { name: string; notes: string }) => void;
  onDrawBoundary: () => void;
  onDelete: () => void;
  onClose: () => void;
}

export function PropertySheet({ property, saving, onSave, onDrawBoundary, onDelete, onClose }: Props) {
  const [name, setName] = useState(property?.name ?? '');
  const [notes, setNotes] = useState(property?.notes ?? '');

  return (
    <Sheet title={property ? 'Property' : 'New property'} onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) onSave({ name: name.trim(), notes });
        }}
      >
        <label className="field-label" htmlFor="prop-name">Name</label>
        <input id="prop-name" value={name} maxLength={120} placeholder="e.g. The Ranch" onChange={(e) => setName(e.target.value)} />

        <label className="field-label" htmlFor="prop-notes">Notes</label>
        <textarea id="prop-notes" rows={3} value={notes} maxLength={5000} placeholder="Gate codes, landowner contact, rules…" onChange={(e) => setNotes(e.target.value)} />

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
    </Sheet>
  );
}
