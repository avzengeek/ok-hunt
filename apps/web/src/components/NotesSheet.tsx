// Menu > Property notes (Milestone 10): gate codes, rules, "don't drive the
// north pasture when it's wet". Kept on every phone with the property, so
// they're there at the gate with no signal. Anyone can edit them.
import { useState } from 'react';
import { Pencil } from 'lucide-react';
import type { Property } from '@ok-hunt/shared';
import { Sheet } from './Sheet';

export function NotesSheet({ property, onSave, onClose }: {
  property: Property;
  onSave: (notes: string) => Promise<void>;
  onClose: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(property.notes);
  const [saving, setSaving] = useState(false);

  return (
    <Sheet title="Property notes" onClose={onClose}>
      <p className="hint">{property.name}. Saved on this phone, so they work with no signal.</p>
      {editing ? (
        <form onSubmit={async (e) => {
          e.preventDefault();
          setSaving(true);
          try {
            await onSave(text);
            setEditing(false);
          } finally {
            setSaving(false);
          }
        }}>
          <textarea aria-label="Notes" rows={12} maxLength={5000} value={text} autoFocus
            placeholder={'Gate code: 1234\nLandowner: name and phone\nRules: no driving the north pasture when wet'}
            onChange={(e) => setText(e.target.value)} />
          <p className="hint">{5000 - text.length} characters left.</p>
          <div className="actions">
            <button type="submit" className="btn primary" disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
            <button type="button" className="btn" onClick={() => { setText(property.notes); setEditing(false); }}>Cancel</button>
          </div>
        </form>
      ) : (
        <>
          {property.notes.trim()
            ? <div className="notes-text">{property.notes}</div>
            : <p className="hint">No notes yet. Add gate codes, the landowner’s number and the rules everyone should know.</p>}
          <div className="actions">
            <button type="button" className="btn" onClick={() => setEditing(true)}>
              <Pencil size={18} aria-hidden /> {property.notes.trim() ? 'Edit notes' : 'Add notes'}
            </button>
          </div>
        </>
      )}
    </Sheet>
  );
}
