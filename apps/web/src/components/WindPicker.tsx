// 8 big buttons laid out like a compass rose. A selected direction means
// "this spot hunts well when the wind blows FROM here".
import { COMPASS_POINTS, type CompassPoint } from '@ok-hunt/shared';

// Where each direction sits in a 3x3 grid (row, column); the middle is a label.
const GRID: Record<CompassPoint, [number, number]> = {
  NW: [1, 1], N: [1, 2], NE: [1, 3],
  W: [2, 1], E: [2, 3],
  SW: [3, 1], S: [3, 2], SE: [3, 3],
};

interface Props {
  value: CompassPoint[];
  onChange: (value: CompassPoint[]) => void;
}

export function WindPicker({ value, onChange }: Props) {
  const toggle = (p: CompassPoint) =>
    // Keep them in compass order so "N, NW" always reads the same way.
    onChange(COMPASS_POINTS.filter((c) => (c === p ? !value.includes(c) : value.includes(c))));

  return (
    <div className="wind-picker" role="group" aria-label="Good wind directions">
      {COMPASS_POINTS.map((p) => (
        <button
          key={p}
          type="button"
          className={value.includes(p) ? 'on' : ''}
          aria-pressed={value.includes(p)}
          style={{ gridRow: GRID[p][0], gridColumn: GRID[p][1] }}
          onClick={() => toggle(p)}
        >
          {p}
        </button>
      ))}
      <div className="wind-center" style={{ gridRow: 2, gridColumn: 2 }}>
        wind<br />from
      </div>
    </div>
  );
}
