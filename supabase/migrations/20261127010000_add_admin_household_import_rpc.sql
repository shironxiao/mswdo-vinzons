CREATE OR REPLACE FUNCTION public.import_household_batch(
  p_action text,
  p_batch jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_missing text[];
  v_duplicates jsonb := '[]'::jsonb;
  v_database_counts jsonb;
  v_household jsonb;
  v_member jsonb;
  v_profile jsonb;
  v_household_id uuid;
  v_member_id uuid;
  v_member_ids jsonb := '{}'::jsonb;
  v_columns text[];
  v_column_list text;
  v_select_list text;
  v_code text;
  v_sequence integer;
  v_profile_key text;
  v_household_count integer := 0;
  v_member_count integer := 0;
  v_household_profile_count integer := 0;
  v_member_profile_count integer := 0;
  v_affected_rows integer;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('preflight', 'commit') THEN
    RAISE EXCEPTION 'Unsupported household import action.';
  END IF;
  IF p_batch IS NULL OR jsonb_typeof(p_batch) <> 'object' THEN
    RAISE EXCEPTION 'Import batch must be a JSON object.';
  END IF;
  IF COALESCE(jsonb_typeof(p_batch->'households'), '') <> 'array'
    OR COALESCE(jsonb_typeof(p_batch->'members'), '') <> 'array'
    OR COALESCE(jsonb_typeof(p_batch->'household_profiles'), '') <> 'array'
    OR COALESCE(jsonb_typeof(p_batch->'member_profiles'), '') <> 'array' THEN
    RAISE EXCEPTION 'Import batch is missing required row arrays.';
  END IF;
  IF jsonb_array_length(p_batch->'households') = 0 THEN
    RAISE EXCEPTION 'Import batch contains no households.';
  END IF;

  SELECT array_agg(format('%s.%s', required.table_name, required.column_name)
                   ORDER BY required.table_name, required.column_name)
  INTO v_missing
  FROM (
    SELECT * FROM (VALUES
      ('households', 'id'),
      ('households', 'household_code'),
      ('households', 'head_name'),
      ('households', 'head_age'),
      ('households', 'head_sex'),
      ('households', 'barangay'),
      ('households', 'purok'),
      ('households', 'head_occupation'),
      ('households', 'vulnerabilities'),
      ('households', 'stub_code'),
      ('households', 'evacuee_status'),
      ('household_members', 'id'),
      ('household_members', 'household_id'),
      ('household_members', 'full_name'),
      ('household_members', 'age'),
      ('household_members', 'age_value'),
      ('household_members', 'age_unit'),
      ('household_members', 'sex'),
      ('household_members', 'relationship_to_head'),
      ('household_members', 'occupation'),
      ('household_members', 'is_household_head'),
      ('household_members', 'vulnerabilities')
    ) AS core(table_name, column_name)
    UNION
    SELECT table_name, column_name
    FROM (
      SELECT 'household_profiles' AS table_name, 'id' AS column_name
      WHERE jsonb_array_length(p_batch->'household_profiles') > 0
      UNION ALL
      SELECT 'household_profiles', 'household_id'
      WHERE jsonb_array_length(p_batch->'household_profiles') > 0
      UNION ALL
      SELECT 'household_profiles', keys.key
      FROM jsonb_array_elements(p_batch->'household_profiles') AS item
      CROSS JOIN LATERAL jsonb_object_keys(item) AS keys(key)
      WHERE keys.key NOT IN ('household_code', 'member_sequence')
      UNION ALL
      SELECT 'household_member_profiles', 'id'
      WHERE jsonb_array_length(p_batch->'member_profiles') > 0
      UNION ALL
      SELECT 'household_member_profiles', 'household_member_id'
      WHERE jsonb_array_length(p_batch->'member_profiles') > 0
      UNION ALL
      SELECT 'household_member_profiles', keys.key
      FROM jsonb_array_elements(p_batch->'member_profiles') AS item
      CROSS JOIN LATERAL jsonb_object_keys(item) AS keys(key)
      WHERE keys.key NOT IN ('household_code', 'member_sequence')
    ) AS profile_columns
  ) AS required
  WHERE NOT EXISTS (
    SELECT 1
    FROM information_schema.columns AS existing
    WHERE existing.table_schema = 'public'
      AND existing.table_name = required.table_name
      AND existing.column_name = required.column_name
  );

  IF COALESCE(cardinality(v_missing), 0) > 0 THEN
    RETURN jsonb_build_object(
      'ready', false,
      'schema_errors', to_jsonb(v_missing),
      'duplicate_household_codes', '[]'::jsonb
    );
  END IF;

  SELECT COALESCE(jsonb_agg(existing.household_code ORDER BY existing.household_code), '[]'::jsonb)
  INTO v_duplicates
  FROM public.households AS existing
  WHERE existing.household_code IN (
    SELECT item->>'household_code'
    FROM jsonb_array_elements(p_batch->'households') AS item
  );

  IF p_action = 'preflight' THEN
    SELECT jsonb_build_object(
      'households', (SELECT count(*) FROM public.households),
      'members', (SELECT count(*) FROM public.household_members)
    )
    INTO v_database_counts;

    RETURN jsonb_build_object(
      'ready', jsonb_array_length(v_duplicates) = 0,
      'schema_errors', '[]'::jsonb,
      'duplicate_household_codes', v_duplicates,
      'database_counts', v_database_counts
    );
  END IF;

  LOCK TABLE public.households IN SHARE ROW EXCLUSIVE MODE;
  SELECT COALESCE(jsonb_agg(existing.household_code ORDER BY existing.household_code), '[]'::jsonb)
  INTO v_duplicates
  FROM public.households AS existing
  WHERE existing.household_code IN (
    SELECT item->>'household_code'
    FROM jsonb_array_elements(p_batch->'households') AS item
  );
  IF jsonb_array_length(v_duplicates) > 0 THEN
    RAISE EXCEPTION 'Household codes already exist; no records were inserted: %',
      (SELECT string_agg(value, ', ') FROM jsonb_array_elements_text(v_duplicates));
  END IF;

  FOR v_household IN SELECT value FROM jsonb_array_elements(p_batch->'households')
  LOOP
    INSERT INTO public.households (
      household_code, head_name, head_age, head_sex, barangay, purok,
      head_occupation, vulnerabilities, stub_code, evacuee_status
    )
    SELECT
      parsed.household_code, parsed.head_name, parsed.head_age, parsed.head_sex,
      parsed.barangay, parsed.purok, parsed.head_occupation,
      parsed.vulnerabilities, parsed.stub_code, parsed.evacuee_status
    FROM jsonb_populate_record(NULL::public.households, v_household) AS parsed
    RETURNING id INTO v_household_id;
    IF v_household_id IS NULL THEN
      RAISE EXCEPTION 'Household insert returned no record.';
    END IF;
    v_household_count := v_household_count + 1;
    v_member_ids := v_member_ids || jsonb_build_object(v_household->>'household_code', v_household_id::text);
  END LOOP;

  FOR v_member IN SELECT value FROM jsonb_array_elements(p_batch->'members')
  LOOP
    v_code := v_member->>'household_code';
    v_sequence := (v_member->>'member_sequence')::integer;
    v_household_id := (v_member_ids->>v_code)::uuid;
    INSERT INTO public.household_members (
      household_id, full_name, age, age_value, age_unit, sex,
      relationship_to_head, occupation, is_household_head, vulnerabilities
    )
    SELECT
      v_household_id, parsed.full_name, parsed.age, parsed.age_value,
      parsed.age_unit, parsed.sex, parsed.relationship_to_head,
      parsed.occupation, parsed.is_household_head, parsed.vulnerabilities
    FROM jsonb_populate_record(NULL::public.household_members, v_member) AS parsed
    RETURNING id INTO v_member_id;
    IF v_member_id IS NULL THEN
      RAISE EXCEPTION 'Household member insert returned no record.';
    END IF;
    v_member_count := v_member_count + 1;
    v_member_ids := v_member_ids || jsonb_build_object(
      format('%s:%s', v_code, v_sequence),
      v_member_id::text
    );
  END LOOP;

  FOR v_profile IN SELECT value FROM jsonb_array_elements(p_batch->'household_profiles')
  LOOP
    v_code := v_profile->>'household_code';
    v_household_id := (v_member_ids->>v_code)::uuid;
    v_columns := ARRAY['household_id'];
    FOR v_profile_key IN SELECT jsonb_object_keys(v_profile)
    LOOP
      IF v_profile_key NOT IN (
        'household_code', 'monthly_income', 'gov_assistance_availed',
        'characteristics_remarks', 'has_worked_dole', 'dole_employment_year',
        'has_received_government_assistance', 'government_assistance_year',
        'has_received_relief_assistance', 'other_income_source', 'flood_depth_level'
      ) THEN
        RAISE EXCEPTION 'Unsupported household profile field: %', v_profile_key;
      END IF;
      IF v_profile_key <> 'household_code' THEN
        v_columns := array_append(v_columns, v_profile_key);
      END IF;
    END LOOP;
    SELECT string_agg(format('%I', column_name), ', '),
           string_agg(format('parsed.%I', column_name), ', ')
    INTO v_column_list, v_select_list
    FROM unnest(v_columns) AS selected_columns(column_name);
    EXECUTE format(
      'INSERT INTO public.household_profiles (%s) SELECT %s ' ||
      'FROM jsonb_populate_record(NULL::public.household_profiles, $1) AS parsed',
      v_column_list,
      v_select_list
    )
    USING v_profile || jsonb_build_object('household_id', v_household_id);
    GET DIAGNOSTICS v_affected_rows = ROW_COUNT;
    IF v_affected_rows <> 1 THEN
      RAISE EXCEPTION 'Household profile insert did not create exactly one record.';
    END IF;
    v_household_profile_count := v_household_profile_count + 1;
  END LOOP;

  FOR v_profile IN SELECT value FROM jsonb_array_elements(p_batch->'member_profiles')
  LOOP
    v_code := v_profile->>'household_code';
    v_sequence := (v_profile->>'member_sequence')::integer;
    v_member_id := (v_member_ids->>format('%s:%s', v_code, v_sequence))::uuid;
    v_columns := ARRAY['household_member_id'];
    FOR v_profile_key IN SELECT jsonb_object_keys(v_profile)
    LOOP
      IF v_profile_key NOT IN (
        'household_code', 'member_sequence', 'monthly_income', 'gov_assistance_availed',
        'characteristics_remarks', 'has_worked_dole', 'dole_employment_year',
        'has_received_government_assistance', 'government_assistance_year',
        'has_received_relief_assistance', 'other_income_source', 'flood_depth_level'
      ) THEN
        RAISE EXCEPTION 'Unsupported member profile field: %', v_profile_key;
      END IF;
      IF v_profile_key NOT IN ('household_code', 'member_sequence') THEN
        v_columns := array_append(v_columns, v_profile_key);
      END IF;
    END LOOP;
    SELECT string_agg(format('%I', column_name), ', '),
           string_agg(format('parsed.%I', column_name), ', ')
    INTO v_column_list, v_select_list
    FROM unnest(v_columns) AS selected_columns(column_name);
    EXECUTE format(
      'INSERT INTO public.household_member_profiles (%s) SELECT %s ' ||
      'FROM jsonb_populate_record(NULL::public.household_member_profiles, $1) AS parsed',
      v_column_list,
      v_select_list
    )
    USING v_profile || jsonb_build_object('household_member_id', v_member_id);
    GET DIAGNOSTICS v_affected_rows = ROW_COUNT;
    IF v_affected_rows <> 1 THEN
      RAISE EXCEPTION 'Member profile insert did not create exactly one record.';
    END IF;
    v_member_profile_count := v_member_profile_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'committed', true,
    'households', v_household_count,
    'members', v_member_count,
    'household_profiles', v_household_profile_count,
    'member_profiles', v_member_profile_count
  );
END;
$$;

REVOKE ALL ON FUNCTION public.import_household_batch(text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.import_household_batch(text, jsonb) TO service_role;
