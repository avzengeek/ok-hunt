// Hunt logs as a list: the whole property (menu > Hunt logs), or one pin.
import { HUNT_SPECIES, type HuntLog } from '@ok-hunt/shared';
import { ChevronRight } from 'lucide-react';

const speciesLabel = (key: string) => HUNT_SPECIES.find((s) => s.key === key)?.label ?? key;

export function logSummary(l: HuntLog) {
  const taken = l.harvests.reduce((n, h) => n + h.count, 0);
  const parts = [l.species.map(speciesLabel).join(', ') || 'Hunt'];
  if (l.waterfowl?.ducks_seen != null) parts.push(`${l.waterfowl.ducks_seen} seen`);
  parts.push(taken ? `${taken} taken` : 'none taken');
  return parts.join(', ');
}

export function HuntLogList({ logs, showPin, onOpen }: { logs: HuntLog[]; showPin: boolean; onOpen: (l: HuntLog) => void }) {
  return (
    <ul className="list">
      {logs.map((l) => (
        <li key={l.id}>
          <button type="button" className="list-row" onClick={() => onOpen(l)}>
            <span className="list-main">
              {new Date(`${l.hunt_date}T12:00`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}
              {showPin && l.pin_name ? `, ${l.pin_name}` : ''}
              <span className="list-sub">{logSummary(l)}</span>
            </span>
            <ChevronRight size={20} aria-hidden className="chevron" />
          </button>
        </li>
      ))}
    </ul>
  );
}
