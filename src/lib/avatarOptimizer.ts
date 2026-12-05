export interface OptimizedAvatarResult {
  file: File;
  previewUrl: string;
  originalBytes: number;
  optimizedBytes: number;
  originalWidth: number;
  originalHeight: number;
  outputWidth: number;
  outputHeight: number;
  mimeType: 'image/webp' | 'image/jpeg';
  savingsPercent: number;
}

const MAX_AVATAR_DIMENSION = 512;
const TARGET_MIN_BYTES = 50 * 1024;
const TARGET_MAX_BYTES = 100 * 1024;
const HARD_MAX_BYTES = 180 * 1024;

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

async function decodeImageWithExif(file: File): Promise<{
  source: ImageBitmap | HTMLImageElement;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        cleanup: () => bitmap.close(),
      };
    } catch {
      // Fall through to Image element decoding
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Unable to decode image file.'));
      el.src = objectUrl;
    });
    return {
      source: img,
      width: img.naturalWidth,
      height: img.naturalHeight,
      cleanup: () => URL.revokeObjectURL(objectUrl),
    };
  } catch (err) {
    URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

export async function optimizeAvatarFile(inputFile: File): Promise<OptimizedAvatarResult> {
  if (!inputFile || inputFile.size <= 0) {
    throw new Error('Selected image file is empty.');
  }
  const lowerName = (inputFile.name || '').toLowerCase();
  const isImageMime = inputFile.type.startsWith('image/');
  const isImageExt = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i.test(lowerName);
  if (!isImageMime && !isImageExt) {
    throw new Error('Please choose a valid JPG, PNG, or WebP image.');
  }

  const decoded = await decodeImageWithExif(inputFile);
  try {
    const origW = decoded.width;
    const origH = decoded.height;
    if (origW <= 0 || origH <= 0) {
      throw new Error('Selected image appears corrupted.');
    }

    // Preserve aspect ratio capped at 512x512
    const scale = Math.min(1, MAX_AVATAR_DIMENSION / Math.max(origW, origH));
    let targetW = Math.max(1, Math.round(origW * scale));
    let targetH = Math.max(1, Math.round(origH * scale));

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas image processing is unavailable in this browser.');
    }

    const renderAtSize = (w: number, h: number) => {
      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(decoded.source, 0, 0, w, h);
    };

    renderAtSize(targetW, targetH);

    // Re-encoding via canvas strips all EXIF/GPS/camera metadata automatically.
    const testWebp = await canvasToBlob(canvas, 'image/webp', 0.85);
    const preferredMime: 'image/webp' | 'image/jpeg' =
      testWebp && testWebp.type === 'image/webp' ? 'image/webp' : 'image/jpeg';

    const qualities = [0.86, 0.78, 0.7, 0.62, 0.54, 0.46, 0.38];
    let bestBlob: Blob | null = testWebp && testWebp.type === preferredMime ? testWebp : null;

    for (const q of qualities) {
      const candidate = await canvasToBlob(canvas, preferredMime, q);
      if (!candidate) continue;
      if (!bestBlob || candidate.size < bestBlob.size) {
        bestBlob = candidate;
      }
      if (candidate.size <= TARGET_MAX_BYTES) {
        bestBlob = candidate;
        break;
      }
    }

    // If still above target ceiling (e.g. noisy photographic texture), step down slightly to 384px max
    if (bestBlob && bestBlob.size > HARD_MAX_BYTES && Math.max(targetW, targetH) > 384) {
      const stepScale = 384 / Math.max(origW, origH);
      targetW = Math.max(1, Math.round(origW * stepScale));
      targetH = Math.max(1, Math.round(origH * stepScale));
      renderAtSize(targetW, targetH);
      for (const q of [0.76, 0.64, 0.52, 0.42]) {
        const candidate = await canvasToBlob(canvas, preferredMime, q);
        if (!candidate) continue;
        bestBlob = candidate;
        if (candidate.size <= TARGET_MAX_BYTES) break;
      }
    }

    if (!bestBlob || bestBlob.size <= 0) {
      throw new Error('Failed to optimize avatar image.');
    }

    // If an already tiny image happened to compress smaller than TARGET_MIN_BYTES cleanly, keep crisp quality at 0.88
    if (bestBlob.size < TARGET_MIN_BYTES && preferredMime === 'image/webp') {
      const crispBlob = await canvasToBlob(canvas, preferredMime, 0.88);
      if (crispBlob && crispBlob.size <= TARGET_MAX_BYTES) {
        bestBlob = crispBlob;
      }
    }

    const ext = preferredMime === 'image/webp' ? 'webp' : 'jpg';
    const baseName = (inputFile.name || 'avatar').replace(/\.[^.]+$/, '') || 'avatar';
    const optimizedFile = new File([bestBlob], `${baseName}.${ext}`, {
      type: preferredMime,
      lastModified: Date.now(),
    });
    const previewUrl = URL.createObjectURL(optimizedFile);
    const savingsPercent =
      inputFile.size > 0
        ? Math.max(0, Math.round(((inputFile.size - optimizedFile.size) / inputFile.size) * 100))
        : 0;

    return {
      file: optimizedFile,
      previewUrl,
      originalBytes: inputFile.size,
      optimizedBytes: optimizedFile.size,
      originalWidth: origW,
      originalHeight: origH,
      outputWidth: targetW,
      outputHeight: targetH,
      mimeType: preferredMime,
      savingsPercent,
    };
  } finally {
    decoded.cleanup();
  }
}
