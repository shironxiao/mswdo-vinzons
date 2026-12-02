import { supabase } from './supabase.js';

const HOUSEHOLD_IMPORT_FUNCTION = 'admin-household-import';
const MAX_IMPORT_REQUEST_BYTES = 7 * 1024 * 1024;

const PROFILE_FIELDS = [
  'monthly_income',
  'gov_assistance_availed',
  'characteristics_remarks',
  'has_worked_dole',
  'dole_employment_year',
  'has_received_government_assistance',
  'government_assistance_year',
  'has_received_relief_assistance',
  'other_income_source',
  'flood_depth_level',
];

function importBatchFromPreview(preview) {
  const households = preview.households.map((household) => ({
    household_code: household.household_code,
    head_name: household.head_name,
    head_age: household.head_age,
    head_sex: household.head_sex,
    barangay: household.barangay,
    purok: household.purok,
    head_occupation: household.head_occupation || null,
    vulnerabilities: household.vulnerabilities || [],
    stub_code: null,
    evacuee_status: 'Not Active',
  }));
  const members = preview.members.map((member) => ({
    household_code: member.household_code,
    member_sequence: member.member_sequence,
    full_name: member.full_name,
    age: member.age,
    age_value: member.age_value,
    age_unit: member.age_unit,
    sex: member.sex,
    relationship_to_head: member.relationship_to_head || 'MEMBER',
    occupation: member.occupation || null,
    is_household_head: Boolean(member.is_household_head),
    vulnerabilities: member.vulnerabilities || [],
  }));
  const profiles = (rows, includeMemberSequence = false) => rows.map((row) => ({
    household_code: row.household_code,
    ...(includeMemberSequence ? { member_sequence: row.member_sequence } : {}),
    ...Object.fromEntries(
      PROFILE_FIELDS
        .filter((field) => row[field] !== '' && row[field] !== undefined)
        .map((field) => [field, row[field]])
    ),
  }));

  return {
    households,
    members,
    household_profiles: profiles(preview.householdProfiles),
    member_profiles: profiles(preview.memberProfiles, true),
  };
}

async function invokeHouseholdImport(action, preview) {
  const body = {
    action,
    batch: importBatchFromPreview(preview),
  };
  if (new Blob([JSON.stringify(body)]).size > MAX_IMPORT_REQUEST_BYTES) {
    throw new Error('This import batch is too large for one transaction. Split the workbooks and validate smaller batches.');
  }

  const { data, error } = await supabase.functions.invoke(HOUSEHOLD_IMPORT_FUNCTION, {
    body,
  });

  if (error) {
    let message = error.message || 'The household import service is unavailable.';
    if (typeof error.context?.json === 'function') {
      try {
        const responseBody = await error.context.json();
        if (responseBody?.error) message = responseBody.error;
      } catch {
        // Use the Functions client message when the response has no JSON error body.
      }
    }
    const serviceError = new Error(message);
    serviceError.status = error.context?.status;
    throw serviceError;
  }
  if (data?.error) throw new Error(data.error);
  if (!data) throw new Error('The household import service returned no response.');
  return data;
}

export function preflightHouseholdImport(preview) {
  return invokeHouseholdImport('preflight', preview);
}

export function commitHouseholdImport(preview) {
  return invokeHouseholdImport('commit', preview);
}
