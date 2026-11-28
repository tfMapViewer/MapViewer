import { ui } from './site-language.ts';
// Community cards preserve the aspect ratio of the selected map or photo.
export const COVER_EDGE = 1024;
const MAX_BYTES = 600 * 1024; // publish envelope's thumbnail limit

export async function encodeCover(canvas: HTMLCanvasElement): Promise<Blob> {
  try {
    for (const quality of [.82, .68, .5]) {
      const encode = (type: string) => new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, quality));
      let blob = await encode('image/webp');
      if (blob?.type !== 'image/webp') blob = await encode('image/jpeg');
      if (blob && blob.size <= MAX_BYTES) return blob;
    }
    throw new Error(ui('封面图片过大，请换一张图片或调整视角。', 'Cover image too large. Choose another image or adjust the view.'));
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export async function photoCover(file: File): Promise<Blob> {
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    throw new Error(ui('请选择 PNG、JPEG 或 WebP 图片。', 'Choose a PNG, JPEG, or WebP image.'));
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode().catch(() => { throw new Error(ui('图片无法读取，请重新选择。', 'Could not read the image. Choose another one.')); });
    const scale = Math.min(1, COVER_EDGE / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await encodeCover(canvas);
  } finally {
    URL.revokeObjectURL(url);
  }
}
