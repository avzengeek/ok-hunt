// Boundary pieces (packages/shared/src/geo.ts): a property can be several
// separate fields.
import { describe, expect, it } from 'vitest';

describe('boundary pieces', () => {
  it('adds, removes and names pieces by where they are', async () => {
    const { addBoundaryPiece, removeBoundaryPiece, boundaryPieces, pieceNames } = await import('@ok-hunt/shared');
    const box = (x: number, size: number) => [[x, 36], [x + size, 36], [x + size, 36 + size], [x, 36 + size], [x, 36]] as [number, number][];
    let b = addBoundaryPiece(null, box(-97, 0.01));
    expect(b.type).toBe('Polygon');
    b = addBoundaryPiece(b, box(-96.98, 0.004)); // smaller, ~1 mi east
    expect(boundaryPieces(b)).toHaveLength(2);
    const names = pieceNames(b);
    expect(names[0]).toBe('Main piece');
    expect(names[1]).toMatch(/^Piece 1\.\d mi east$/);
    expect(removeBoundaryPiece(b, 0)).toEqual({ type: 'Polygon', coordinates: [box(-96.98, 0.004)] });
    expect(removeBoundaryPiece(removeBoundaryPiece(b, 0), 0)).toBeNull();
  });
});
