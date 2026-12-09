// A bottom sheet: slides up from the bottom of the screen, where thumbs reach
// on a phone held in one hand.
import type { ReactNode } from 'react';
import { X } from 'lucide-react';

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="sheet" role="dialog" aria-label={title}>
      <div className="sheet-header">
        <h2>{title}</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
          <X size={22} aria-hidden />
        </button>
      </div>
      <div className="sheet-body">{children}</div>
    </div>
  );
}
