// Pick the base map and switch overlays (property lines, section lines) on/off.
import { OVERLAY_SOURCES, TILE_SOURCES } from '@ok-hunt/shared';
import { useState } from 'react';
import { Sheet } from './Sheet';
import { getTheme, setTheme, type ThemeChoice } from '../theme';

interface Props {
  baseLayerId: string;
  overlayIds: string[];
  onBaseLayer: (id: string) => void;
  onToggleOverlay: (id: string) => void;
  windOn: boolean;
  onToggleWind: () => void;
  onClose: () => void;
}

const THEMES: { id: ThemeChoice; label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
];

export function LayersSheet({ baseLayerId, overlayIds, onBaseLayer, onToggleOverlay, windOn, onToggleWind, onClose }: Props) {
  const [theme, setThemeState] = useState(getTheme);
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

      <label className="field-label">Weather</label>
      <button type="button" role="switch" aria-checked={windOn} className={'toggle-row' + (windOn ? ' on' : '')} onClick={onToggleWind}>
        <span className="toggle-text">
          <span className="toggle-label">Wind and scent</span>
          <span className="toggle-desc">Moving wind streaks hour by hour for the next 2 days, and where scent drifts from each stand and blind. Works offline.</span>
        </span>
        <span className="switch" aria-hidden />
      </button>

      <label className="field-label">Appearance</label>
      <div className="segmented" role="radiogroup" aria-label="Appearance">
        {THEMES.map((t) => (
          <button
            key={t.id}
            type="button"
            role="radio"
            aria-checked={theme === t.id}
            className={theme === t.id ? 'on' : ''}
            onClick={() => {
              setTheme(t.id);
              setThemeState(t.id);
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <p className="hint">Auto follows your phone's light or dark setting.</p>
    </Sheet>
  );
}
