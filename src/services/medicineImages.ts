// Real pharmaceutical product photography & image validation helpers

// Verified real medicine packaging & strip photographs in public/medicine-images/real/
const VERIFIED_REAL_MEDICINE_PHOTOS: Array<{ match: (name: string, generic: string) => boolean; url: string }> = [
  {
    match: (n, g) => n.includes('dolo') || g.includes('dolo'),
    url: '/medicine-images/real/dolo-650.jpg',
  },
  {
    match: (n, g) => n.includes('aceclofenac') || g.includes('aceclofenac') || n.includes('thiocolchicoside'),
    url: '/medicine-images/real/paracetamol-strip.jpg',
  },
  {
    match: (n, g) => (n.includes('paracetamol') || g.includes('paracetamol') || n.includes('acetaminophen')) && !n.includes('dolo') && !n.includes('+'),
    url: '/medicine-images/real/paracetamol.jpg',
  },
  {
    match: (n, g) => n.includes('cetirizine') || g.includes('cetirizine') || n.includes('levocetirizine'),
    url: '/medicine-images/real/cetirizine.jpg',
  },
  {
    match: (n, g) => n.includes('metformin') || g.includes('metformin'),
    url: '/medicine-images/real/metformin.jpg',
  },
  {
    match: (n, g) => (n.includes('ibuprofen') || g.includes('ibuprofen')) && !n.includes('+'),
    url: '/medicine-images/real/ibuprofen.jpg',
  },
  {
    match: (n, g) => n.includes('amoxicillin') || g.includes('amoxicillin'),
    url: '/medicine-images/real/amoxicillin.jpg',
  },
  {
    match: (n, g) => n.includes('aspirin') || g.includes('aspirin'),
    url: '/medicine-images/real/aspirin.jpg',
  },
  {
    match: (n, g) => (n.includes('amlodipine') || g.includes('amlodipine')) && !n.includes('+'),
    url: '/medicine-images/real/amlodipine.jpg',
  },
  {
    match: (n, g) => n.includes('ondansetron') || g.includes('ondansetron'),
    url: '/medicine-images/real/ondansetron.jpg',
  },
  {
    match: (n, g) => n.includes('losartan') || g.includes('losartan'),
    url: '/medicine-images/real/losartan.jpg',
  },
  {
    match: (n, g) => n.includes('salbutamol') || g.includes('salbutamol') || n.includes('albuterol'),
    url: '/medicine-images/real/salbutamol.jpg',
  },
  {
    match: (n, g) => n.includes('insulin') || g.includes('insulin'),
    url: '/medicine-images/real/insulin-vial.jpg',
  },
];

function resolveRealFormPhoto(params: {
  medicineName?: string | null;
  genericName?: string | null;
  strengthForm?: string | null;
  category?: string | null;
}): string {
  const combined = `${params.medicineName || ''} ${params.genericName || ''} ${params.strengthForm || ''} ${params.category || ''}`.toLowerCase();
  if (combined.includes('dolo')) {
    return '/medicine-images/real/dolo-650.jpg';
  }
  if (combined.includes('inhaler') || combined.includes('rotacap') || combined.includes('respirator') || combined.includes('mdi')) {
    return '/medicine-images/real/inhaler-device.jpg';
  }
  if (combined.includes('insulin') || combined.includes('vial') || combined.includes('injection') || combined.includes('ampoule')) {
    return '/medicine-images/real/insulin-vial.jpg';
  }
  if (
    combined.includes('syrup') ||
    combined.includes('suspension') ||
    combined.includes('solution') ||
    combined.includes('elixir') ||
    combined.includes('drops') ||
    combined.includes('liquid') ||
    combined.includes('ml')
  ) {
    return '/medicine-images/real/syrup-bottle.jpg';
  }
  if (combined.includes('capsule') || combined.includes('softgel')) {
    return '/medicine-images/real/capsule-strip-10.jpg';
  }
  return '/medicine-images/real/tablet-strip-10.jpg';
}

/**
 * Returns a realistic photographic medicine fallback (never a cartoon SVG) based on dosage form.
 */
export function buildMedicinePlaceholderDataUri(params: {
  medicineName?: string | null;
  genericName?: string | null;
  strengthForm?: string | null;
  category?: string | null;
}): string {
  return resolveRealFormPhoto(params);
}

function isLegacyCartoonOrBrokenUrl(url: string): boolean {
  const lower = url.toLowerCase();
  return (
    lower.startsWith('blob:') ||
    lower.startsWith('data:image/svg+xml') ||
    lower.includes('/medicine-images/catalog/') ||
    lower.endsWith('.svg')
  );
}

/**
 * Resolves the best real medicine photograph URL with strict priority:
 * 1. Pharmacy-uploaded real stock photo (camera or gallery)
 * 2. Database medicine record image_url (if non-SVG real image URL)
 * 3. Verified Wikimedia Commons / exact brand medicine strip photo (e.g. Dolo 650 strip)
 * 4. Realistic dosage-form photograph (tablet blister strip / capsule strip / syrup bottle / inhaler / vial)
 */
export function getMedicineImageUrl(params: {
  id?: string | null;
  inventoryImageUrl?: string | null;
  medicineImageUrl?: string | null;
  medicineName?: string | null;
  genericName?: string | null;
  strengthForm?: string | null;
  category?: string | null;
}): string {
  const customInvImg = params.inventoryImageUrl?.trim();
  if (customInvImg && !isLegacyCartoonOrBrokenUrl(customInvImg)) {
    return customInvImg;
  }

  const recordMedImg = params.medicineImageUrl?.trim();
  if (recordMedImg && !isLegacyCartoonOrBrokenUrl(recordMedImg)) {
    return recordMedImg;
  }

  const normDisp = (params.medicineName || '').toLowerCase().trim();
  const normGen = (params.genericName || '').toLowerCase().trim();

  if (params.id === '9e0f17ee-4fa0-425b-bbe8-42ec2c804a09' || normDisp === 'dolo' || normDisp.includes('dolo')) {
    return '/medicine-images/real/dolo-650.jpg';
  }

  for (const photo of VERIFIED_REAL_MEDICINE_PHOTOS) {
    if (photo.match(normDisp, normGen)) {
      return photo.url;
    }
  }

  return resolveRealFormPhoto(params);
}

export const ALLOWED_IMAGE_MIME_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
export const MAX_IMAGE_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB

export function validateImageFile(file: File): string | null {
  const mime = (file.type || '').toLowerCase();
  const ext = file.name?.split('.').pop()?.toLowerCase() || '';
  const validExt = ['jpg', 'jpeg', 'png', 'webp'].includes(ext);

  if (!ALLOWED_IMAGE_MIME_TYPES.includes(mime) && !validExt) {
    return 'Unsupported image format. Please choose a JPG, JPEG, PNG, or WebP file.';
  }
  if (file.size > MAX_IMAGE_FILE_SIZE_BYTES) {
    return 'Image file size must be 5 MB or smaller.';
  }
  return null;
}

/**
 * Compresses a File or Blob image into a crisp JPEG Blob + data URL for reliable preview and upload.
 */
export async function compressImageForUpload(
  fileOrBlob: Blob,
  maxDimension: number = 900,
  quality: number = 0.82
): Promise<{ blob: Blob; dataUrl: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Selected file is not a valid readable image.'));
      img.onload = () => {
        const scale = Math.min(1, maxDimension / Math.max(img.width || 1, img.height || 1));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Canvas context unavailable for image processing.'));
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error('Failed to encode compressed JPEG image.'));
              return;
            }
            resolve({ blob, dataUrl });
          },
          'image/jpeg',
          quality
        );
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(fileOrBlob);
  });
}
