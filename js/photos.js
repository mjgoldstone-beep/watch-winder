// Shrinks a photo and re-saves it as a plain JPEG. Redrawing it also removes
// hidden details such as where the photo was taken.
export async function preparePhoto(file, maxEdge = 1600) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    try { await img.decode(); } catch { throw new Error('That photo couldn’t be opened. Try a JPEG or a screenshot of it.'); }
    const k = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k);
    c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.86));
    if (!blob) throw new Error('That photo couldn’t be opened. Try another one.');
    return blob;
  } finally { URL.revokeObjectURL(url); }
}
