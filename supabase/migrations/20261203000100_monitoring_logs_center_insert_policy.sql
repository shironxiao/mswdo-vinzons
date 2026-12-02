CREATE OR REPLACE FUNCTION public.can_insert_monitoring_log(
  p_center_id uuid,
  p_household_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_accounts AS account
    WHERE account.id = auth.uid()
      AND account.status = 'Active'
      AND (
        account.role = 'MSWD Officer'
        OR account.assigned_center_id = p_center_id
      )
  )
  AND EXISTS (
    SELECT 1
    FROM public.households AS household
    WHERE household.id = p_household_id
      AND (
        household.center_id = p_center_id
        OR EXISTS (
          SELECT 1
          FROM public.room_placements AS placement
          WHERE placement.household_id = household.id
            AND placement.center_id = p_center_id
            AND placement.status = 'Evacuated'
        )
      )
  );
$$;

REVOKE ALL ON FUNCTION public.can_insert_monitoring_log(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.can_insert_monitoring_log(uuid, uuid) TO authenticated;

CREATE POLICY "Active center users can insert monitoring logs"
  ON public.monitoring_logs
  FOR INSERT
  TO authenticated
  WITH CHECK (
    public.can_insert_monitoring_log(center_id, household_id)
  );
