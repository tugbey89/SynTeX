/** A pasted picture in a format LaTeX takes: PNG and JPEG as they are, anything else as PNG. */
export async function latexImage(picture: Blob): Promise<{ blob: Blob; ext: 'png' | 'jpg' }> {
  if (picture.type === 'image/png') return { blob: picture, ext: 'png' };
  if (picture.type === 'image/jpeg') return { blob: picture, ext: 'jpg' };
  const bitmap = await createImageBitmap(picture).catch(() => null);
  if (!bitmap) throw new Error('This picture format can\'t be used. Save it as PNG or PDF and upload it.');
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('The picture couldn\'t be converted to PNG.');
    ctx.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
    if (!blob) throw new Error('The picture couldn\'t be converted to PNG.');
    return { blob, ext: 'png' };
  } finally {
    bitmap.close();
  }
}
