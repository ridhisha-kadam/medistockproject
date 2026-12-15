import React, { useState, useRef, useEffect } from 'react';
import { Camera, ImagePlus, RefreshCw, Check, X, Trash2, AlertCircle, Loader2 } from 'lucide-react';
import { api } from '../services/api';
import { Modal } from './Modal';
import { validateImageFile, compressImageForUpload, getMedicineImageUrl } from '../services/medicineImages';

interface MedicineImageUploadProps {
  pharmacyId: string;
  medicineId?: string;
  medicineName?: string;
  genericName?: string;
  strengthForm?: string;
  category?: string;
  value: string;
  onChange: (imageUrl: string) => void;
  compact?: boolean;
}

export const MedicineImageUpload: React.FC<MedicineImageUploadProps> = ({
  pharmacyId,
  medicineId,
  medicineName,
  genericName,
  strengthForm,
  category,
  value,
  onChange,
  compact = false,
}) => {
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState<boolean>(false);

  // Camera modal state
  const [isCameraOpen, setIsCameraOpen] = useState<boolean>(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [capturedPreviewUrl, setCapturedPreviewUrl] = useState<string | null>(null);
  const [capturedBlob, setCapturedBlob] = useState<Blob | null>(null);
  const [isStartingCamera, setIsStartingCamera] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const nativeCameraInputRef = useRef<HTMLInputElement | null>(null);

  const stopCameraStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      stopCameraStream();
    };
  }, []);

  const startLiveCamera = async () => {
    setUploadError(null);
    setCameraError(null);
    setCapturedPreviewUrl(null);
    setCapturedBlob(null);
    setIsCameraOpen(true);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Live browser camera stream is unavailable on this device. Use "Native Camera" or "Upload from Gallery" below.');
      return;
    }

    setIsStartingCamera(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
    } catch (err: any) {
      const msg = err?.name === 'NotAllowedError'
        ? 'Camera permission was denied. Please allow camera access or upload an image from your gallery.'
        : err?.name === 'NotFoundError'
        ? 'No camera hardware detected on this device. You can upload an image from your gallery instead.'
        : 'Could not start device camera. Please use gallery upload or native device camera below.';
      setCameraError(msg);
    } finally {
      setIsStartingCamera(false);
    }
  };

  const handleCloseCameraModal = () => {
    stopCameraStream();
    setIsCameraOpen(false);
    setCapturedPreviewUrl(null);
    setCapturedBlob(null);
    setCameraError(null);
  };

  const handleCaptureFrame = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      setCameraError('Camera stream is still initializing. Please wait a moment and try again.');
      return;
    }
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    canvas.toBlob(
      (blob) => {
        if (blob) {
          setCapturedBlob(blob);
          setCapturedPreviewUrl(dataUrl);
          stopCameraStream();
        }
      },
      'image/jpeg',
      0.88
    );
  };

  const handleConfirmCapturedPhoto = async () => {
    if (!capturedBlob) return;
    setIsUploading(true);
    setUploadError(null);
    setUploadStatus(null);
    try {
      const compressed = await compressImageForUpload(capturedBlob, 900, 0.82);
      const uploadedUrl = await api.uploadMedicineStockImage(compressed.blob, pharmacyId, medicineId || 'stock', compressed.dataUrl);
      onChange(uploadedUrl);
      setUploadStatus('Camera photo attached and ready to save.');
      handleCloseCameraModal();
    } catch (err: any) {
      setCameraError(err?.message || 'Failed to upload captured image.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleFileSelected = async (file: File | undefined, sourceLabel: string) => {
    if (!file) return;
    setUploadError(null);
    setUploadStatus(null);

    const validationErr = validateImageFile(file);
    if (validationErr) {
      setUploadError(validationErr);
      return;
    }

    setIsUploading(true);
    try {
      const compressed = await compressImageForUpload(file, 900, 0.82);
      const uploadedUrl = await api.uploadMedicineStockImage(compressed.blob, pharmacyId, medicineId || 'stock', compressed.dataUrl);
      onChange(uploadedUrl);
      setUploadStatus(`${sourceLabel} uploaded and preview updated.`);
      if (isCameraOpen) {
        handleCloseCameraModal();
      }
    } catch (err: any) {
      setUploadError(err?.message || 'Failed to process selected image.');
    } finally {
      setIsUploading(false);
    }
  };

  const previewImageUrl = value
    ? value
    : medicineName || genericName
    ? getMedicineImageUrl({
        id: medicineId,
        medicineName,
        genericName,
        strengthForm,
        category,
      })
    : '';

  return (
    <div className={`bg-slate-50/80 border border-slate-200 rounded-xl ${compact ? 'p-3' : 'p-4'} space-y-2.5`}>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div>
          <label className="block text-xs font-bold text-slate-800">
            Medicine Packaging Image (Optional)
          </label>
          <p className="text-[11px] text-slate-500">
            Take a live photo with your camera or choose JPG, JPEG, PNG, or WebP from gallery (max 5 MB).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isUploading}
            onClick={startLiveCamera}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold shadow-xs transition-colors disabled:opacity-50"
          >
            <Camera className="w-3.5 h-3.5" />
            Take Photo
          </button>

          <button
            type="button"
            disabled={isUploading}
            onClick={() => galleryInputRef.current?.click()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-bold transition-colors disabled:opacity-50"
          >
            <ImagePlus className="w-3.5 h-3.5 text-emerald-600" />
            Upload from Gallery
          </button>

          {value && (
            <button
              type="button"
              disabled={isUploading}
              onClick={() => {
                onChange('');
                setUploadStatus(null);
                setUploadError(null);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-rose-600 hover:bg-rose-50 rounded-lg text-xs font-semibold transition-colors"
              title="Use default catalog image"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Hidden inputs for Gallery & Mobile Native Camera fallback */}
      <input
        ref={galleryInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          handleFileSelected(f, 'Gallery image');
          e.target.value = '';
        }}
      />
      <input
        ref={nativeCameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          handleFileSelected(f, 'Camera photo');
          e.target.value = '';
        }}
      />

      {uploadError && (
        <div className="p-2.5 bg-rose-50 border border-rose-200 rounded-lg text-xs text-rose-700 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{uploadError}</span>
        </div>
      )}

      {uploadStatus && !uploadError && (
        <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-800 font-semibold flex items-center gap-2">
          <Check className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{uploadStatus}</span>
        </div>
      )}

      {(previewImageUrl || isUploading) && (
        <div className="flex items-center gap-3 pt-1">
          {isUploading ? (
            <div className="w-16 h-16 rounded-xl border border-slate-200 bg-white flex items-center justify-center">
              <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
            </div>
          ) : (
            <img
              src={previewImageUrl}
              alt={medicineName || 'Medicine preview'}
              className="w-16 h-16 rounded-xl object-cover border border-slate-300 bg-white shadow-2xs"
            />
          )}
          <div className="text-xs text-slate-600">
            <span className="font-bold text-slate-800 block">
              {isUploading
                ? 'Uploading medicine image...'
                : value
                ? 'Custom Pharmacy Stock Photo Active'
                : 'Default Catalog Packaging Preview'}
            </span>
            <span className="text-[11px] text-slate-500">
              {value
                ? 'Customers searching this medicine at your pharmacy will see this uploaded photo.'
                : 'Capture a real strip photo or choose from gallery to customize this store listing.'}
            </span>
          </div>
        </div>
      )}

      {/* Device Camera Capture Modal */}
      <Modal
        isOpen={isCameraOpen}
        onClose={handleCloseCameraModal}
        title="Capture Medicine Packaging Photo"
        maxWidth="max-w-lg"
      >
        <div className="space-y-4">
          {cameraError ? (
            <div className="p-4 bg-amber-50 border border-amber-200 rounded-xl space-y-3 text-xs text-amber-900">
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <p className="font-medium leading-relaxed">{cameraError}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => nativeCameraInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-xs font-bold"
                >
                  <Camera className="w-3.5 h-3.5" />
                  Open Device Camera Picker
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleCloseCameraModal();
                    galleryInputRef.current?.click();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-lg text-xs font-bold"
                >
                  <ImagePlus className="w-3.5 h-3.5 text-emerald-600" />
                  Choose from Gallery
                </button>
              </div>
            </div>
          ) : capturedPreviewUrl ? (
            <div className="space-y-3">
              <div className="rounded-xl overflow-hidden border border-slate-200 bg-slate-900 flex items-center justify-center max-h-80">
                <img
                  src={capturedPreviewUrl}
                  alt="Captured medicine preview"
                  className="max-h-80 w-auto object-contain"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={startLiveCamera}
                  disabled={isUploading}
                  className="inline-flex items-center gap-1.5 px-4 py-2 border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-xl text-xs font-bold"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retake Photo
                </button>
                <button
                  type="button"
                  onClick={handleConfirmCapturedPhoto}
                  disabled={isUploading}
                  className="inline-flex items-center gap-1.5 px-5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold shadow-sm disabled:opacity-50"
                >
                  {isUploading ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      Uploading...
                    </>
                  ) : (
                    <>
                      <Check className="w-3.5 h-3.5" />
                      Confirm & Use Photo
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="relative rounded-xl overflow-hidden border border-slate-300 bg-slate-950 aspect-video flex items-center justify-center">
                {isStartingCamera && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-white text-xs gap-2 z-10">
                    <Loader2 className="w-6 h-6 animate-spin text-emerald-400" />
                    <span>Starting camera...</span>
                  </div>
                )}
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-cover"
                />
              </div>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleCloseCameraModal}
                  className="inline-flex items-center gap-1.5 px-4 py-2 border border-slate-300 text-slate-700 rounded-xl text-xs font-semibold hover:bg-slate-50"
                >
                  <X className="w-3.5 h-3.5" />
                  Cancel
                </button>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => nativeCameraInputRef.current?.click()}
                    className="px-3 py-2 border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-xl text-xs font-semibold"
                  >
                    Native Camera
                  </button>
                  <button
                    type="button"
                    onClick={handleCaptureFrame}
                    disabled={isStartingCamera}
                    className="inline-flex items-center gap-1.5 px-5 py-2 bg-emerald-700 hover:bg-emerald-800 text-white rounded-xl text-xs font-bold shadow-sm disabled:opacity-50"
                  >
                    <Camera className="w-4 h-4" />
                    Capture Photo
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
};
