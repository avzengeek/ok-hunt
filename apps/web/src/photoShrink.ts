// Shrinking a phone photo before it's stored and uploaded.
//
// Phone cameras make 3-12 MB photos. Over a weak rural connection that's
// slow, and the server's disk fills fast. So the phone shrinks each photo
// first: longest side 2000 px, JPEG quality 0.82, which is about 0.3-0.8 MB
// and still sharp enough to count tines on a trail-cam buck.

const MAX_SIDE = 2000;

export async function shrink(file: File): Promise<{ blob: Blob; width: number; height: number }> {
  // imageOrientation: rotate according to the camera's EXIF tag, so portrait
  // photos don't come out sideways.
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.round(bitmap.width * scale);
  const height = Math.round(bitmap.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not read that image.'))), 'image/jpeg', 0.82),
  );
  return { blob, width, height };
}

