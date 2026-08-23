-- Parts fitted to repair jobs (Phase 4b).
-- Run this after migrations 00000 through 00016.
--
-- WHAT WAS WRONG
--
-- `allocate_part_to_job()` has existed since migration 00004, fully written and
-- correct — it locks the inventory row, checks available stock, deducts it and
-- records the allocation. Nothing has ever called it.
--
-- So fitting a ₹3,500 screen changed nothing. Stock still said the screen was on
-- the shelf, and it was promised to the next customer. Job cost was whatever
-- someone typed into a free-text notes field — the placeholder on that field
-- literally reads "Parts used", which is what the workaround looked like. And
-- invoicing meant retyping every part by hand, which is where wrong prices and
-- forgotten items come from.
--
-- WHAT THIS ADDS
--
-- Cost capture at the moment of fitting, so margin per repair is knowable; a way
-- to undo an allocation, because fitting the wrong part is an ordinary mistake;
-- and a per-job summary so the job card and the invoice can both read one number.

-- ============================================================ cost capture

/*
 * `unit_price` already stores the selling price at the time of fitting, which is
 * right: repricing a part next month must not rewrite what a customer was charged
 * last month. Cost needs the same treatment for the same reason — otherwise margin
 * is computed against today's supplier price and quietly drifts.
 */
ALTER TABLE public.job_parts_allocated
  ADD COLUMN IF NOT EXISTS cost_price NUMERIC(10, 2) CHECK (cost_price IS NULL OR cost_price >= 0);

/*
 * Backfill from the item's current cost.
 *
 * An approximation, and the only one available: nothing recorded the historical
 * cost of parts fitted before this migration. In practice the table is almost
 * certainly empty, because nothing could write to it.
 */
UPDATE public.job_parts_allocated a
SET cost_price = i.cost_price
FROM public.inventory_items i
WHERE a.item_id = i.id
  AND a.cost_price IS NULL;

-- Reading a job's fitted parts is the common query.
CREATE INDEX IF NOT EXISTS idx_job_parts_job ON public.job_parts_allocated (job_id);
CREATE INDEX IF NOT EXISTS idx_job_parts_item ON public.job_parts_allocated (item_id);

-- ============================================================ fit a part

/*
 * Replaces the version in migration 00004. Same locking and stock checks, now
 * also capturing the cost at the moment of fitting.
 *
 * Still RAISEs rather than returning a status object, unlike the newer functions
 * here. Deliberate: its messages are written for staff and are more useful than
 * anything the application would substitute — "Insufficient stock. Available: 2,
 * Requested: 3" tells the technician exactly what to do next.
 *
 * `p_allocated_by` is nullable since migration 00011: the owner signs in with a
 * console access code and has no `profiles` row to attribute the action to.
 */
CREATE OR REPLACE FUNCTION public.allocate_part_to_job(
  p_job_id UUID,
  p_item_id UUID,
  p_quantity INTEGER,
  p_allocated_by UUID
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_available INTEGER;
  v_unit_price NUMERIC(10,2);
  v_cost_price NUMERIC(10,2);
  v_allocation_id UUID;
  v_job_status public.job_status;
BEGIN
  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'Quantity must be at least 1.';
  END IF;

  SELECT status INTO v_job_status
  FROM public.repair_jobs
  WHERE id = p_job_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Job not found: %', p_job_id;
  END IF;

  -- Parts go on after the customer has approved the quote. Fitting before that
  -- would commit stock to work nobody has agreed to pay for.
  IF v_job_status NOT IN ('approved', 'in_repair') THEN
    RAISE EXCEPTION 'Parts can only be fitted once the quote is approved. This job is %.', v_job_status;
  END IF;

  -- FOR UPDATE serialises two technicians claiming the last unit.
  SELECT quantity, selling_price, cost_price
  INTO v_available, v_unit_price, v_cost_price
  FROM public.inventory_items
  WHERE id = p_item_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Inventory item not found: %', p_item_id;
  END IF;

  IF v_available < p_quantity THEN
    RAISE EXCEPTION 'Insufficient stock. Available: %, Requested: %', v_available, p_quantity;
  END IF;

  UPDATE public.inventory_items
  SET quantity = quantity - p_quantity,
      updated_at = now()
  WHERE id = p_item_id;

  INSERT INTO public.job_parts_allocated (job_id, item_id, quantity, unit_price, cost_price, allocated_by)
  VALUES (p_job_id, p_item_id, p_quantity, v_unit_price, v_cost_price, p_allocated_by)
  RETURNING id INTO v_allocation_id;

  RETURN v_allocation_id;
END;
$$;

REVOKE ALL ON FUNCTION public.allocate_part_to_job(UUID, UUID, INTEGER, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.allocate_part_to_job(UUID, UUID, INTEGER, UUID) TO service_role;

-- ============================================================ take a part back

/*
 * Removes an allocation and puts the stock back.
 *
 * Fitting the wrong part, or the wrong quantity, is an ordinary workshop mistake.
 * Without this the only remedy is editing the database, and the practical result is
 * that nobody records parts at all — which is exactly the state this migration is
 * trying to leave behind.
 *
 * Deletes rather than reverses. This is a small workshop correcting its own entry
 * minutes later, not a ledger that needs immutable contra rows; and an allocation
 * that never really happened should not sit in the job's cost forever.
 */
CREATE OR REPLACE FUNCTION public.return_part_from_job(p_allocation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_item_id UUID;
  v_quantity INTEGER;
  v_job_id UUID;
  v_job_status job_status;
BEGIN
  SELECT a.item_id, a.quantity, a.job_id
  INTO v_item_id, v_quantity, v_job_id
  FROM public.job_parts_allocated a
  WHERE a.id = p_allocation_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_found');
  END IF;

  SELECT status INTO v_job_status FROM public.repair_jobs WHERE id = v_job_id;

  /*
   * Once a device has been handed over, its parts are the record of what was
   * actually fitted and what the customer was charged for. Returning stock at that
   * point would inflate inventory with a part that is physically inside a laptop on
   * someone's desk.
   */
  IF v_job_status IN ('delivered') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'job_delivered');
  END IF;

  -- Lock the item so the restore cannot interleave with a concurrent allocation.
  PERFORM 1 FROM public.inventory_items WHERE id = v_item_id FOR UPDATE;

  UPDATE public.inventory_items
  SET quantity = quantity + v_quantity,
      updated_at = now()
  WHERE id = v_item_id;

  DELETE FROM public.job_parts_allocated WHERE id = p_allocation_id;

  RETURN jsonb_build_object('ok', true, 'returned', v_quantity, 'item_id', v_item_id);
END;
$$;

REVOKE ALL ON FUNCTION public.return_part_from_job(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.return_part_from_job(UUID) TO service_role;

-- ============================================================ per-job summary

/*
 * What the parts on a job add up to.
 *
 * `parts_cost` sums only the rows where cost is known, and `unknown_cost_lines`
 * reports how many were skipped — so a margin shown next to it can be labelled as
 * incomplete rather than presented as fact. A confident-looking wrong margin is
 * worse than an admitted gap.
 */
CREATE OR REPLACE FUNCTION public.job_parts_summary(p_job_id UUID)
RETURNS TABLE (
  line_count BIGINT,
  total_units BIGINT,
  parts_revenue NUMERIC,
  parts_cost NUMERIC,
  unknown_cost_lines BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    count(*)::BIGINT,
    coalesce(sum(a.quantity), 0)::BIGINT,
    coalesce(sum(a.quantity * a.unit_price), 0)::NUMERIC,
    coalesce(sum(a.quantity * a.cost_price) FILTER (WHERE a.cost_price IS NOT NULL), 0)::NUMERIC,
    count(*) FILTER (WHERE a.cost_price IS NULL)::BIGINT
  FROM public.job_parts_allocated a
  WHERE a.job_id = p_job_id;
$$;

REVOKE ALL ON FUNCTION public.job_parts_summary(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.job_parts_summary(UUID) TO service_role;

-- ============================================================ stock movement

/*
 * Where an item's units went.
 *
 * The inventory detail screen needs to answer "it says three on the shelf, is that
 * true?" — and the only way to check is to see which jobs consumed units.
 */
CREATE OR REPLACE FUNCTION public.item_allocation_history(p_item_id UUID, p_limit INTEGER DEFAULT 25)
RETURNS TABLE (
  allocation_id UUID,
  job_id UUID,
  job_card_number TEXT,
  quantity INTEGER,
  unit_price NUMERIC,
  allocated_at TIMESTAMPTZ,
  job_status job_status
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT a.id, j.id, j.job_card_number, a.quantity, a.unit_price, a.allocated_at, j.status
  FROM public.job_parts_allocated a
  JOIN public.repair_jobs j ON j.id = a.job_id
  WHERE a.item_id = p_item_id
  ORDER BY a.allocated_at DESC
  LIMIT greatest(coalesce(p_limit, 25), 1);
$$;

REVOKE ALL ON FUNCTION public.item_allocation_history(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.item_allocation_history(UUID, INTEGER) TO service_role;

SELECT 'Job parts installed: stock now moves when a part is fitted, and margin is recorded.' AS status;
