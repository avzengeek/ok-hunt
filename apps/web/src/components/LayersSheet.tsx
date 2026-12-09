// Pick the base map and switch overlays (property lines, section lines) on/off.
import { OVERLAY_SOURCES, TILE_SOURCES } from '@ok-hunt/shared';
import { Sheet } from './Sheet';

interface Props {
  baseLayerId: string;
  overlayIds: string[];
  onBaseLayer: (id: string) => void;
  onToggleOverlay: (id: string) => void;
  onClose: () => void;
}

export function LayersSheet({ baseLayerId, overlayIds, onBaseLayer, onToggleOverlay, onClose }: Props) {
  return (
    <Sheet title="Map layers" onClose={onClose}>
      <label className="field-label">Base map</label>
      <div className="segmented" role="radiogroup" aria-label="Base map">
        {TILE_SOURCES.map((s) => (
          <button
            key={s.id}
            type="button"
            role="radio"
            aria-checked={s.id === baseLayerId}
            className={s.id === baseLayerId ? 'on' : ''}
            onClick={() => onBaseLayer(s.id)}
          >
            {s.label.replace(' (online only)', '')}
          </button>
        ))}
      </div>

      <label className="field-label">Overlays</label>
      {OVERLAY_SOURCES.map((o) => {
        const on = overlayIds.includes(o.id);
        return (
          <button
            key={o.id}
            type="button"
            role="switch"
            aria-checked={on}
            className={'toggle-row' + (on ? ' on' : '')}
            onClick={() => onToggleOverlay(o.id)}
          >
            <span className="toggle-text">
              <span className="toggle-label">{o.label}</span>
              <span className="toggle-desc">{o.description}</span>
            </span>
            <span className="switch" aria-hidden />
          </button>
        );
      })}
    </Sheet>
  );
}
