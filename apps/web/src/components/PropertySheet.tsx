// Create / edit a property (hunting area) and start drawing its boundary.
import { useState } from 'react';
import { DEFAULT_NORTH_LOCATIONS, boundaryPieces, pieceAcres, pieceNames, type Property, type PropertyInput } from '@ok-hunt/shared';
import { Plus } from 'lucide-react';
import { Sheet } from './Sheet';
import { OfflineMap } from './OfflineMap';

interface Props {
  property: Property | null; // null = creating a new one
  saving: boolean;
  onSave: (fields: { name: string; notes: string; north_locations: PropertyInput['north_locations'] }) => void;
  /** Start drawing: a new piece added to the boundary (add) or a fresh boundary. */
  onDrawBoundary: (add: boolean) => void;
  /** Remove boundary piece number `index` (0-based). */
  onRemovePiece: (index: number) => void;
  /** The other properties, for "Combine with another property". */
  others: Property[];
  /** Move everything from property `fromId` into this one (needs signal). */
  onMerge: (fromId: string) => Promise<void>;
  onDelete: () => void;
  onToast: (msg: string) => void;
  onClose: () => void;
}

export function PropertySheet({ property, saving, onSave, onDrawBoundary, onRemovePiece, others, onMerge, onDelete, onToast, onClose }: Props) {
  const [name, setName] = useState(property?.name ?? '');
  // Notes are edited in Menu > Property notes; kept as they are here.
  const notes = property?.notes ?? '';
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

        <p className="hint" style={{ marginTop: 10 }}>Gate codes, rules and contacts go in Menu &gt; Property notes.</p>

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

        <div className="actions">
          <button type="submit" className="btn primary" disabled={saving || !name.trim()}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          {property && (
            <>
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
      {property && <BoundarySection property={property} onDraw={onDrawBoundary} onRemove={onRemovePiece} />}
      {property && others.length > 0 && <CombineSection property={property} others={others} onMerge={onMerge} />}
      {property && <OfflineMap property={property} onToast={onToast} />}
    </Sheet>
  );
}

/**
 * The boundary, piece by piece. Fields that don't touch each other are
 * separate pieces of one property; pieces that touch are joined into one
 * when saved.
 */
function BoundarySection({ property, onDraw, onRemove }: {
  property: Property;
  onDraw: (add: boolean) => void;
  onRemove: (index: number) => void;
}) {
  const pieces = boundaryPieces(property.boundary);
  const names = pieceNames(property.boundary);
  return (
    <>
      <div className="section-head"><h3>Boundary</h3></div>
      {pieces.length === 0 ? (
        <p className="hint">No boundary drawn yet. The forecast and offline map need one.</p>
      ) : (
        <>
          <p className="hint">
            {property.acres?.toLocaleString()} acres
            {pieces.length > 1 && ` in ${pieces.length} pieces`}. Fields that don’t touch can be separate
            pieces of this property; pieces that touch are joined when saved.
          </p>
          {pieces.length > 1 && (
            <ul className="list pieces">
              {pieces.map((piece, i) => (
                <li key={i} className="list-row">
                  <span className="list-main">
                    <span>{names[i]}</span>
                    <span className="list-sub">{pieceAcres(piece).toLocaleString()} acres</span>
                  </span>
                  <button type="button" className="btn small"
                    onClick={() => { if (confirm(`Remove "${names[i]}" (${pieceAcres(piece)} acres) from the boundary?`)) onRemove(i); }}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="actions">
        {pieces.length > 0 && (
          <button type="button" className="btn" onClick={() => onDraw(true)}>
            <Plus size={18} aria-hidden /> Add a piece
          </button>
        )}
        <button type="button" className="btn"
          onClick={() => { if (!pieces.length || confirm('Replace the whole boundary with a new one?')) onDraw(false); }}>
          {pieces.length ? 'Redraw all' : 'Draw boundary'}
        </button>
      </div>
    </>
  );
}

/**
 * Fold another property into this one: its boundary becomes more pieces of
 * this one, and its pins, hunt logs, tracks, photos and bookings move here.
 * For fields that were first made as their own properties.
 */
function CombineSection({ property, others, onMerge }: {
  property: Property;
  others: Property[];
  onMerge: (fromId: string) => Promise<void>;
}) {
  const [fromId, setFromId] = useState('');
  const [busy, setBusy] = useState(false);
  const from = others.find((p) => p.id === fromId);
  return (
    <>
      <div className="section-head"><h3>Combine with another property</h3></div>
      <p className="hint">
        For fields you made as their own properties. Everything on the one you pick (boundary, pins, hunt
        logs, tracks, photos, stand bookings) moves to {property.name}, then it’s removed. Needs signal.
      </p>
      <label className="field-label" htmlFor="combine-from">Move into {property.name}</label>
      <select id="combine-from" className="field-select" value={fromId} onChange={(e) => setFromId(e.target.value)}>
        <option value="">Pick a property…</option>
        {others.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <div className="actions">
        <button type="button" className="btn primary" disabled={!from || busy}
          onClick={async () => {
            if (!from || !confirm(`Move everything from "${from.name}" into "${property.name}" and remove "${from.name}"? This can’t be undone.`)) return;
            setBusy(true);
            try {
              await onMerge(from.id);
              setFromId('');
            } finally {
              setBusy(false);
            }
          }}>
          {busy ? 'Combining…' : 'Combine'}
        </button>
      </div>
    </>
  );
}
