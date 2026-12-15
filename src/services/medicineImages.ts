import medicineImageManifest from '../data/medicineImageMap.json';

interface ManifestShape {
  slugById: Record<string, string>;
  slugByName: Record<string, string>;
}

const manifest = medicineImageManifest as ManifestShape;

// Verified Wikimedia Commons medicine product/packaging photos downloaded into public/medicine-images/real/
const VERIFIED_REAL_MEDICINE_PHOTOS: Array<{ match: (name: string, generic: string) => boolean; url: string }> = [
  {
    // Pure Paracetamol (keep Dolo 650 on its dedicated Dolo-650 packaging graphic)
    match: (n, g) => (n.includes('paracetamol') || g.includes('paracetamol')) && !n.includes('dolo') && !n.includes('+'),
    url: '/medicine-images/real/paracetamol.jpg',
  },
  {
    match: (n, g) => n.includes('cetirizine') || g.includes('cetirizine'),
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
];

function escapeSvgText(s: string): string {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Clean, deterministic per-medicine placeholder data URI for newly added runtime medicines
 * when no custom uploaded photo or pre-generated asset is present yet.
 */
export function buildMedicinePlaceholderDataUri(params: {
  medicineName?: string | null;
  genericName?: string | null;
  strengthForm?: string | null;
  category?: string | null;
}): string {
  const title = (params.medicineName || params.genericName || 'Medicine').trim();
  const isDolo = title.toLowerCase().includes('dolo');
  const displayTitle = isDolo ? 'Dolo 650' : title;
  const generic = isDolo ? 'Paracetamol IP 650 mg' : (params.genericName || title).trim();
  const strength = (params.strengthForm || 'Standard').trim();
  const category = (params.category || 'Medicine').trim();

  const shortTitle = displayTitle.length > 22 ? displayTitle.slice(0, 20) + '...' : displayTitle;
  const shortGeneric = generic.length > 26 ? generic.slice(0, 24) + '...' : generic;
  const shortStrength = strength.length > 26 ? strength.slice(0, 24) + '...' : strength;
  const shortCat = category.length > 24 ? category.slice(0, 22) + '...' : category;
  const accent = isDolo ? '#1d4ed8' : '#047857';
  const bg = isDolo ? '#eff6ff' : '#ecfdf5';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 180" width="360" height="360">
    <rect width="180" height="180" rx="16" fill="${bg}"/>
    <rect x="1" y="1" width="178" height="178" rx="15" fill="none" stroke="${accent}" stroke-opacity="0.25" stroke-width="2"/>
    <rect x="12" y="10" width="156" height="18" rx="6" fill="${accent}" fill-opacity="0.14"/>
    <text x="90" y="22" text-anchor="middle" font-family="system-ui,sans-serif" font-size="8.5" font-weight="800" fill="${accent}">${escapeSvgText(shortCat.toUpperCase())}</text>
    <rect x="34" y="38" width="112" height="68" rx="10" fill="#ffffff" stroke="${accent}" stroke-opacity="0.4" stroke-width="2"/>
    <circle cx="64" cy="62" r="9" fill="${bg}" stroke="${accent}" stroke-width="1.5"/>
    <circle cx="90" cy="62" r="9" fill="${bg}" stroke="${accent}" stroke-width="1.5"/>
    <circle cx="116" cy="62" r="9" fill="${bg}" stroke="${accent}" stroke-width="1.5"/>
    <circle cx="64" cy="86" r="9" fill="${bg}" stroke="${accent}" stroke-width="1.5"/>
    <circle cx="90" cy="86" r="9" fill="${bg}" stroke="${accent}" stroke-width="1.5"/>
    <circle cx="116" cy="86" r="9" fill="${bg}" stroke="${accent}" stroke-width="1.5"/>
    <text x="90" y="130" text-anchor="middle" font-family="system-ui,sans-serif" font-size="13" font-weight="900" fill="#0f172a">${escapeSvgText(shortTitle)}</text>
    <text x="90" y="146" text-anchor="middle" font-family="system-ui,sans-serif" font-size="9" font-weight="700" fill="${accent}">${escapeSvgText(shortGeneric)}</text>
    <rect x="20" y="154" width="140" height="17" rx="8" fill="#ffffff" stroke="${accent}" stroke-opacity="0.25"/>
    <text x="90" y="165.5" text-anchor="middle" font-family="system-ui,sans-serif" font-size="8.5" font-weight="700" fill="#334155">${escapeSvgText(shortStrength)}</text>
  </svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Resolves the best verified medicine image URL with strict priority:
 * 1. Pharmacy-uploaded stock photo (camera or gallery)
 * 2. Database medicine record image_url (if explicitly non-placeholder URL)
 * 3. Verified Wikimedia Commons packaging photo for exact matching medicines
 * 4. Medicine-specific generated SVG packaging asset from /medicine-images/catalog/
 * 5. Clean per-medicine placeholder data URI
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
  if (customInvImg && !customInvImg.startsWith('blob:')) {
    return customInvImg;
  }

  const recordMedImg = params.medicineImageUrl?.trim();
  if (recordMedImg && !recordMedImg.startsWith('blob:') && !recordMedImg.startsWith('data:image/svg+xml')) {
    return recordMedImg;
  }

  const normDisp = (params.medicineName || '').toLowerCase().trim();
  const normGen = (params.genericName || '').toLowerCase().trim();
  const normStrength = (params.strengthForm || '').toLowerCase().trim();

  // Exact Dolo / Dolo 650 packaging graphic
  if (normDisp === 'dolo' || normDisp.includes('dolo')) {
    return manifest.slugById['9e0f17ee-4fa0-425b-bbe8-42ec2c804a09'] || '/medicine-images/catalog/dolo-650-tablet.svg';
  }

  for (const photo of VERIFIED_REAL_MEDICINE_PHOTOS) {
    if (photo.match(normDisp, normGen)) {
      return photo.url;
    }
  }

  if (params.id && manifest.slugById[params.id]) {
    return manifest.slugById[params.id];
  }

  const fullKey = `${normDisp}::${normStrength}`;
  if (manifest.slugByName[fullKey]) {
    return `/medicine-images/catalog/${manifest.slugByName[fullKey]}.svg`;
  }
  if (normDisp && manifest.slugByName[normDisp]) {
    return `/medicine-images/catalog/${manifest.slugByName[normDisp]}.svg`;
  }
  if (normGen && manifest.slugByName[normGen]) {
    return `/medicine-images/catalog/${manifest.slugByName[normGen]}.svg`;
  }

  if (recordMedImg && !recordMedImg.startsWith('blob:')) {
    return recordMedImg;
  }

  return buildMedicinePlaceholderDataUri({
    medicineName: params.medicineName,
    genericName: params.genericName,
    strengthForm: params.strengthForm,
    category: params.category,
  });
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
