import React, { useState, useEffect } from 'react';
import { getMedicineImageUrl, buildMedicinePlaceholderDataUri } from '../services/medicineImages';

interface MedicineImageProps {
  medicineId?: string | null;
  inventoryImageUrl?: string | null;
  medicineImageUrl?: string | null;
  medicineName?: string | null;
  genericName?: string | null;
  strengthForm?: string | null;
  category?: string | null;
  className?: string;
  alt?: string;
}

export const MedicineImage: React.FC<MedicineImageProps> = ({
  medicineId,
  inventoryImageUrl,
  medicineImageUrl,
  medicineName,
  genericName,
  strengthForm,
  category,
  className = 'w-14 h-14 rounded-xl object-cover border border-slate-200 bg-slate-50 shrink-0',
  alt,
}) => {
  const resolvedUrl = getMedicineImageUrl({
    id: medicineId,
    inventoryImageUrl,
    medicineImageUrl,
    medicineName,
    genericName,
    strengthForm,
    category,
  });

  const [src, setSrc] = useState<string>(resolvedUrl);

  useEffect(() => {
    setSrc(resolvedUrl);
  }, [resolvedUrl]);

  const handleError = () => {
    const fallback = buildMedicinePlaceholderDataUri({
      medicineName,
      genericName,
      strengthForm,
      category,
    });
    if (src !== fallback) {
      setSrc(fallback);
    } else if (src !== '/medicine-images/real/tablet-strip-10.jpg') {
      setSrc('/medicine-images/real/tablet-strip-10.jpg');
    }
  };

  return (
    <img
      src={src}
      alt={alt || medicineName || genericName || 'Medicine packaging'}
      className={className}
      loading="lazy"
      onError={handleError}
    />
  );
};
