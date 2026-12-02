ALTER TABLE public.household_members
  ADD COLUMN IF NOT EXISTS room_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'household_members_room_id_fkey'
      AND conrelid = 'public.household_members'::regclass
  ) THEN
    ALTER TABLE public.household_members
      ADD CONSTRAINT household_members_room_id_fkey
      FOREIGN KEY (room_id)
      REFERENCES public.rooms (id)
      ON DELETE SET NULL;
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_household_members_room_id
  ON public.household_members USING btree (room_id);

INSERT INTO public.household_members (
  household_id,
  full_name,
  age,
  age_value,
  age_unit,
  sex,
  relationship_to_head,
  occupation,
  is_household_head,
  vulnerabilities
)
SELECT
  household.id,
  household.head_name,
  COALESCE(household.head_age, 0),
  COALESCE(household.head_age, 0),
  'Years',
  COALESCE(household.head_sex, 'Male'),
  'HEAD',
  household.head_occupation,
  true,
  COALESCE(household.vulnerabilities, ARRAY[]::text[])
FROM public.households AS household
WHERE NULLIF(BTRIM(household.head_name), '') IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.household_members AS member
    WHERE member.household_id = household.id
      AND (
        member.is_household_head IS TRUE
        OR LOWER(BTRIM(member.full_name)) = LOWER(BTRIM(household.head_name))
      )
  );

CREATE OR REPLACE FUNCTION public.ensure_household_head_member()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  head_member_id uuid;
BEGIN
  IF NULLIF(BTRIM(NEW.head_name), '') IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT member.id
  INTO head_member_id
  FROM public.household_members AS member
  WHERE member.household_id = NEW.id
    AND (
      member.is_household_head IS TRUE
      OR LOWER(BTRIM(member.full_name)) = LOWER(BTRIM(NEW.head_name))
    )
  ORDER BY member.is_household_head DESC NULLS LAST
  LIMIT 1;

  IF head_member_id IS NULL THEN
    INSERT INTO public.household_members (
      household_id,
      full_name,
      age,
      age_value,
      age_unit,
      sex,
      relationship_to_head,
      occupation,
      is_household_head,
      vulnerabilities
    )
    VALUES (
      NEW.id,
      NEW.head_name,
      COALESCE(NEW.head_age, 0),
      COALESCE(NEW.head_age, 0),
      'Years',
      COALESCE(NEW.head_sex, 'Male'),
      'HEAD',
      NEW.head_occupation,
      true,
      COALESCE(NEW.vulnerabilities, ARRAY[]::text[])
    );
  ELSE
    UPDATE public.household_members
    SET full_name = NEW.head_name,
        age = COALESCE(NEW.head_age, 0),
        age_value = COALESCE(NEW.head_age, 0),
        age_unit = 'Years',
        sex = COALESCE(NEW.head_sex, 'Male'),
        relationship_to_head = 'HEAD',
        occupation = NEW.head_occupation,
        is_household_head = true
    WHERE id = head_member_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS households_ensure_head_member ON public.households;

CREATE TRIGGER households_ensure_head_member
AFTER INSERT OR UPDATE OF head_name, head_age, head_sex, head_occupation
ON public.households
FOR EACH ROW
EXECUTE FUNCTION public.ensure_household_head_member();
