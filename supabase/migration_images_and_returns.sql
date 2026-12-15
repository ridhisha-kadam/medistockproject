-- ==============================================================================
-- MediStock: Medicine Images, Storage Bucket & 8-Hour Return Management Migration
-- ==============================================================================
-- Safe, idempotent migration for the EXISTING MediStock Supabase database.
-- Preserves all existing medicines, pharmacies, customers, inventory & reservations.
-- Run this once in your Supabase SQL Editor.
-- ==============================================================================

BEGIN;

-- 1. ADD IMAGE & PICKUP TIMESTAMP COLUMNS TO EXISTING TABLES
ALTER TABLE public.medicines ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE public.inventory ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE public.reservations ADD COLUMN IF NOT EXISTS collected_at TIMESTAMPTZ;

-- 2. MEDICINE RETURNS TABLE (8-Hour Post-Pickup Sealed Return Policy)
CREATE TABLE IF NOT EXISTS public.medicine_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id UUID NOT NULL UNIQUE REFERENCES public.reservations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  pharmacy_id UUID NOT NULL REFERENCES public.pharmacies(id) ON DELETE CASCADE,
  medicine_id UUID NOT NULL REFERENCES public.medicines(id) ON DELETE CASCADE,
  inventory_id UUID REFERENCES public.inventory(id) ON DELETE SET NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price NUMERIC(10, 2) NOT NULL CHECK (unit_price >= 0),
  total_refund_amount NUMERIC(10, 2) NOT NULL CHECK (total_refund_amount >= 0),
  medicine_name TEXT NOT NULL,
  medicine_image_url TEXT,
  pharmacy_name TEXT,
  customer_name TEXT,
  customer_phone TEXT,
  status TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED', 'APPROVED', 'REJECTED')),
  policy_accepted BOOLEAN NOT NULL DEFAULT true CHECK (policy_accepted = true),
  unopened_sealed_verified BOOLEAN NOT NULL DEFAULT false,
  reason TEXT,
  inspection_notes TEXT,
  rejection_reason TEXT,
  pickup_timestamp TIMESTAMPTZ NOT NULL,
  return_deadline TIMESTAMPTZ NOT NULL,
  stock_restored BOOLEAN NOT NULL DEFAULT false,
  reviewed_by UUID REFERENCES public.profiles(id),
  reviewed_at TIMESTAMPTZ,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_medicine_returns_user ON public.medicine_returns(user_id);
CREATE INDEX IF NOT EXISTS idx_medicine_returns_pharmacy ON public.medicine_returns(pharmacy_id);
CREATE INDEX IF NOT EXISTS idx_medicine_returns_status ON public.medicine_returns(status);
CREATE INDEX IF NOT EXISTS idx_medicine_returns_reservation ON public.medicine_returns(reservation_id);

-- 3. ROW LEVEL SECURITY FOR MEDICINE RETURNS
ALTER TABLE public.medicine_returns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow all medicine_returns" ON public.medicine_returns;
CREATE POLICY "Allow all medicine_returns"
  ON public.medicine_returns
  FOR ALL
  USING (true)
  WITH CHECK (true);

-- 4. SUPABASE STORAGE BUCKET FOR PHARMACY CAMERA & GALLERY UPLOADS
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'medicine-images',
  'medicine-images',
  true,
  5242880, -- 5 MB
  ARRAY['image/jpeg', 'image/jpg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
SET public = true,
    file_size_limit = 5242880,
    allowed_mime_types = ARRAY['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];

DROP POLICY IF EXISTS "Public read medicine images" ON storage.objects;
CREATE POLICY "Public read medicine images"
  ON storage.objects
  FOR SELECT
  USING (bucket_id = 'medicine-images');

DROP POLICY IF EXISTS "Pharmacy folder upload medicine images" ON storage.objects;
CREATE POLICY "Pharmacy folder upload medicine images"
  ON storage.objects
  FOR INSERT
  WITH CHECK (
    bucket_id = 'medicine-images'
    AND (storage.foldername(name))[1] = 'pharmacies'
  );

DROP POLICY IF EXISTS "Pharmacy folder update medicine images" ON storage.objects;
CREATE POLICY "Pharmacy folder update medicine images"
  ON storage.objects
  FOR UPDATE
  USING (
    bucket_id = 'medicine-images'
    AND (storage.foldername(name))[1] = 'pharmacies'
  );

DROP POLICY IF EXISTS "Pharmacy folder delete medicine images" ON storage.objects;
CREATE POLICY "Pharmacy folder delete medicine images"
  ON storage.objects
  FOR DELETE
  USING (
    bucket_id = 'medicine-images'
    AND (storage.foldername(name))[1] = 'pharmacies'
  );

-- 5. ATOMIC RPC: CUSTOMER REQUESTS MEDICINE RETURN (ENFORCES 8-HOUR BACKEND LIMIT)
CREATE OR REPLACE FUNCTION request_medicine_return_atomic(
  p_reservation_id UUID,
  p_user_id UUID,
  p_reason TEXT DEFAULT NULL,
  p_policy_accepted BOOLEAN DEFAULT false,
  p_medicine_image_url TEXT DEFAULT NULL
) RETURNS JSONB AS $$
DECLARE
  v_res RECORD;
  v_med_name TEXT;
  v_pharm_name TEXT;
  v_cust_name TEXT;
  v_cust_phone TEXT;
  v_inv_id UUID;
  v_pickup_at TIMESTAMPTZ;
  v_deadline TIMESTAMPTZ;
  v_return_id UUID;
BEGIN
  IF p_policy_accepted IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'You must accept the strict unopened & sealed medicine return policy.';
  END IF;

  SELECT * INTO v_res
  FROM public.reservations
  WHERE id = p_reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reservation not found.';
  END IF;

  IF v_res.user_id <> p_user_id THEN
    RAISE EXCEPTION 'Unauthorized: You can only request returns for your own picked-up reservations.';
  END IF;

  IF v_res.status <> 'COMPLETED' THEN
    RAISE EXCEPTION 'Returns are allowed only after successful e-pickup confirmation.';
  END IF;

  IF EXISTS (SELECT 1 FROM public.medicine_returns WHERE reservation_id = p_reservation_id) THEN
    RAISE EXCEPTION 'A return request already exists for this reservation.';
  END IF;

  v_pickup_at := COALESCE(v_res.collected_at, v_res.updated_at, v_res.created_at);
  v_deadline := v_pickup_at + interval '8 hours';

  IF timezone('utc'::text, now()) > v_deadline THEN
    RAISE EXCEPTION 'Return period expired: Medicines can only be returned within 8 hours of successful e-pickup.';
  END IF;

  SELECT display_name INTO v_med_name FROM public.medicines WHERE id = v_res.medicine_id;
  SELECT name INTO v_pharm_name FROM public.pharmacies WHERE id = v_res.pharmacy_id;
  SELECT full_name, mobile_number INTO v_cust_name, v_cust_phone FROM public.profiles WHERE id = v_res.user_id;
  SELECT id INTO v_inv_id FROM public.inventory WHERE pharmacy_id = v_res.pharmacy_id AND medicine_id = v_res.medicine_id LIMIT 1;

  INSERT INTO public.medicine_returns (
    reservation_id, user_id, pharmacy_id, medicine_id, inventory_id,
    quantity, unit_price, total_refund_amount,
    medicine_name, medicine_image_url, pharmacy_name, customer_name, customer_phone,
    status, policy_accepted, unopened_sealed_verified, reason,
    pickup_timestamp, return_deadline, stock_restored
  ) VALUES (
    p_reservation_id, v_res.user_id, v_res.pharmacy_id, v_res.medicine_id, v_inv_id,
    v_res.quantity, v_res.unit_price, v_res.total_price,
    COALESCE(v_med_name, 'Medicine'), p_medicine_image_url, v_pharm_name, v_cust_name, v_cust_phone,
    'REQUESTED', true, false, NULLIF(trim(COALESCE(p_reason, '')), ''),
    v_pickup_at, v_deadline, false
  ) RETURNING id INTO v_return_id;

  -- Notify Pharmacy (stock is NOT added until physical inspection & approval)
  INSERT INTO public.alerts (pharmacy_id, listing_id, type, message)
  VALUES (
    v_res.pharmacy_id,
    v_inv_id,
    'RETURN_REQUESTED',
    format('Return Requested: %s requested return for %s (Qty: %s). Physical inspection of unopened sealed strips required before approval.', COALESCE(v_cust_name, 'Customer'), COALESCE(v_med_name, 'Medicine'), v_res.quantity)
  );

  INSERT INTO public.audit_logs (actor_user_id, action, entity_type, entity_id, details)
  VALUES (
    p_user_id,
    'MEDICINE_RETURN_REQUESTED',
    'MEDICINE_RETURNS',
    v_return_id::text,
    jsonb_build_object('reservation_id', p_reservation_id, 'quantity', v_res.quantity, 'pickup_at', v_pickup_at, 'deadline', v_deadline)
  );

  RETURN jsonb_build_object('success', true, 'return_id', v_return_id, 'return_deadline', v_deadline);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- 6. ATOMIC RPC: PHARMACY REVIEWS RETURN & UPDATES STOCK ONLY ON SEALED APPROVAL
CREATE OR REPLACE FUNCTION review_medicine_return_atomic(
  p_return_id UUID,
  p_pharmacy_id UUID,
  p_actor_user_id UUID,
  p_decision TEXT,
  p_unopened_sealed_verified BOOLEAN DEFAULT false,
  p_notes TEXT DEFAULT NULL
) RETURNS JSONB AS $$
DECLARE
  v_ret RECORD;
  v_now TIMESTAMPTZ := timezone('utc'::text, now());
BEGIN
  IF p_decision NOT IN ('APPROVED', 'REJECTED') THEN
    RAISE EXCEPTION 'Invalid return decision. Must be APPROVED or REJECTED.';
  END IF;

  SELECT * INTO v_ret
  FROM public.medicine_returns
  WHERE id = p_return_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Return request not found.';
  END IF;

  IF v_ret.pharmacy_id <> p_pharmacy_id THEN
    RAISE EXCEPTION 'Unauthorized: Pharmacies can only manage returns belonging to their own store.';
  END IF;

  IF v_ret.status <> 'REQUESTED' THEN
    RAISE EXCEPTION 'This return request has already been processed (%).', v_ret.status;
  END IF;

  IF p_decision = 'APPROVED' THEN
    IF p_unopened_sealed_verified IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Physical verification failed: All medicine strips must be confirmed unopened, unused, and sealed before approval.';
    END IF;

    IF v_ret.stock_restored = false THEN
      UPDATE public.inventory
      SET quantity = quantity + v_ret.quantity,
          status = CASE
            WHEN (quantity + v_ret.quantity) >= 10 THEN 'AVAILABLE'
            WHEN (quantity + v_ret.quantity) > 0 THEN 'LOW_STOCK'
            ELSE 'OUT_OF_STOCK'
          END,
          last_updated = v_now,
          updated_by = p_actor_user_id
      WHERE pharmacy_id = v_ret.pharmacy_id
        AND medicine_id = v_ret.medicine_id;
    END IF;

    UPDATE public.medicine_returns
    SET status = 'APPROVED',
        unopened_sealed_verified = true,
        inspection_notes = NULLIF(trim(COALESCE(p_notes, 'All strips verified completely unopened and sealed.')), ''),
        stock_restored = true,
        reviewed_by = p_actor_user_id,
        reviewed_at = v_now,
        updated_at = v_now
    WHERE id = p_return_id;

    INSERT INTO public.alerts (pharmacy_id, user_id, type, message)
    VALUES (
      v_ret.pharmacy_id,
      v_ret.user_id::text,
      'RETURN_APPROVED',
      format('Return Approved: %s approved your sealed return for %s (Qty: %s). Refund amount: ₹%s.', COALESCE(v_ret.pharmacy_name, 'Pharmacy'), v_ret.medicine_name, v_ret.quantity, v_ret.total_refund_amount)
    );
  ELSE
    IF p_notes IS NULL OR trim(p_notes) = '' THEN
      RAISE EXCEPTION 'Please provide a rejection reason (e.g., opened or damaged strips detected).';
    END IF;

    UPDATE public.medicine_returns
    SET status = 'REJECTED',
        unopened_sealed_verified = false,
        rejection_reason = trim(p_notes),
        inspection_notes = trim(p_notes),
        reviewed_by = p_actor_user_id,
        reviewed_at = v_now,
        updated_at = v_now
    WHERE id = p_return_id;

    INSERT INTO public.alerts (pharmacy_id, user_id, type, message)
    VALUES (
      v_ret.pharmacy_id,
      v_ret.user_id::text,
      'RETURN_REJECTED',
      format('Return Rejected: %s rejected your return for %s. Reason: %s', COALESCE(v_ret.pharmacy_name, 'Pharmacy'), v_ret.medicine_name, trim(p_notes))
    );
  END IF;

  INSERT INTO public.audit_logs (actor_user_id, action, entity_type, entity_id, details)
  VALUES (
    p_actor_user_id,
    CASE WHEN p_decision = 'APPROVED' THEN 'MEDICINE_RETURN_APPROVED' ELSE 'MEDICINE_RETURN_REJECTED' END,
    'MEDICINE_RETURNS',
    p_return_id::text,
    jsonb_build_object('decision', p_decision, 'unopened_sealed_verified', p_unopened_sealed_verified, 'notes', p_notes, 'quantity', v_ret.quantity)
  );

  RETURN jsonb_build_object('success', true, 'status', p_decision, 'stock_restored', (p_decision = 'APPROVED'));
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- 7. ENABLE REALTIME FOR MEDICINE RETURNS
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.medicine_returns;
EXCEPTION
  WHEN duplicate_object THEN NULL;
  WHEN undefined_object THEN NULL;
END $$;

COMMIT;
