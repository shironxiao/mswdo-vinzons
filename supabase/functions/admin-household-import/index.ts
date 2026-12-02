import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const MAX_HOUSEHOLDS = 10_000;
const MAX_MEMBERS = 50_000;
const PROFILE_FIELDS = new Set([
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
]);

class RequestError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function respond(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requiredText(value: unknown, label: string, maxLength: number) {
  const result = typeof value === 'string' ? value.trim() : '';
  if (!result || result.length > maxLength) {
    throw new RequestError(`${label} is required and must be at most ${maxLength} characters.`);
  }
  return result;
}

function validateProfileRows(
  rows: unknown,
  householdCodes: Set<string>,
  memberKeys: Set<string>,
  isMemberProfile: boolean
) {
  if (!Array.isArray(rows)) throw new RequestError('The profile rows are invalid.');
  for (const row of rows) {
    if (!isRecord(row)) throw new RequestError('A profile row is invalid.');
    const householdCode = requiredText(row.household_code, 'Profile household code', 100);
    if (!householdCodes.has(householdCode)) {
      throw new RequestError(`Profile row refers to an unknown household code: ${householdCode}.`);
    }
    if (isMemberProfile) {
      const sequence = row.member_sequence;
      if (typeof sequence !== 'number' || !Number.isInteger(sequence) || sequence < 1 ||
        !memberKeys.has(`${householdCode}:${sequence}`)) {
        throw new RequestError(`Member profile has no matching member row for ${householdCode}.`);
      }
    }
    for (const key of Object.keys(row)) {
      if (key !== 'household_code' && key !== 'member_sequence' && !PROFILE_FIELDS.has(key)) {
        throw new RequestError(`Unsupported profile field: ${key}.`);
      }
    }
    if (row.monthly_income !== undefined &&
      (typeof row.monthly_income !== 'number' || !Number.isFinite(row.monthly_income) ||
        row.monthly_income < 0 || row.monthly_income > 99_999_999.99)) {
      throw new RequestError('Profile monthly income must be between 0 and 99,999,999.99.');
    }
    if (row.gov_assistance_availed !== undefined &&
      (!Array.isArray(row.gov_assistance_availed) ||
        !row.gov_assistance_availed.every((item) => typeof item === 'string'))) {
      throw new RequestError('Profile assistance values must be a list of text values.');
    }
    for (const key of [
      'has_worked_dole',
      'has_received_government_assistance',
      'has_received_relief_assistance',
    ]) {
      if (row[key] !== undefined && row[key] !== null && typeof row[key] !== 'boolean') {
        throw new RequestError(`Profile field ${key} must be Yes/No.`);
      }
    }
    for (const key of ['dole_employment_year', 'government_assistance_year']) {
      const year = row[key];
      if (year !== undefined && year !== null &&
        (typeof year !== 'number' || !Number.isInteger(year) || year < 1900 || year > 2200)) {
        throw new RequestError(`Profile field ${key} must be a valid year.`);
      }
    }
    for (const key of ['characteristics_remarks', 'other_income_source', 'flood_depth_level']) {
      if (row[key] !== undefined && row[key] !== null && typeof row[key] !== 'string') {
        throw new RequestError(`Profile field ${key} must be text.`);
      }
    }
  }
}

function validateBatch(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.households) || !Array.isArray(value.members)) {
    throw new RequestError('The import batch is incomplete.');
  }
  const households = value.households;
  const members = value.members;
  const householdProfiles = value.household_profiles;
  const memberProfiles = value.member_profiles;
  if (!Array.isArray(householdProfiles) || !Array.isArray(memberProfiles)) {
    throw new RequestError('The import profile batches are invalid.');
  }
  if (!households.length || households.length > MAX_HOUSEHOLDS || members.length > MAX_MEMBERS) {
    throw new RequestError(`Import is limited to ${MAX_HOUSEHOLDS.toLocaleString()} households and ${MAX_MEMBERS.toLocaleString()} people per batch.`);
  }

  const householdCodes = new Set<string>();
  const householdRows = new Map<string, Record<string, unknown>>();
  for (const household of households) {
    if (!isRecord(household)) throw new RequestError('A household row is invalid.');
    const code = requiredText(household.household_code, 'Household code', 100);
    if (householdCodes.has(code)) throw new RequestError(`Duplicate household code in upload: ${code}.`);
    householdCodes.add(code);
    householdRows.set(code, household);
    requiredText(household.head_name, 'Household head name', 200);
    requiredText(household.barangay, 'Barangay', 100);
    requiredText(household.purok, 'Purok', 100);
    if (typeof household.head_age !== 'number' ||
      !Number.isInteger(household.head_age) || household.head_age < 0) {
      throw new RequestError(`Household ${code} has an invalid head age.`);
    }
    if (!['Male', 'Female'].includes(String(household.head_sex))) {
      throw new RequestError(`Household ${code} has an invalid head sex.`);
    }
    if (!Array.isArray(household.vulnerabilities) ||
      !household.vulnerabilities.every((item) => typeof item === 'string')) {
      throw new RequestError(`Household ${code} has invalid vulnerability values.`);
    }
  }

  const memberKeys = new Set<string>();
  const headCountByHousehold = new Map<string, number>();
  const headMemberByHousehold = new Map<string, Record<string, unknown>>();
  for (const member of members) {
    if (!isRecord(member)) throw new RequestError('A household member row is invalid.');
    const code = requiredText(member.household_code, 'Member household code', 100);
    if (!householdCodes.has(code)) {
      throw new RequestError(`Member refers to an unknown household code: ${code}.`);
    }
    const sequence = member.member_sequence;
    if (typeof sequence !== 'number' || !Number.isInteger(sequence) || sequence < 1) {
      throw new RequestError(`Household ${code} has an invalid member sequence.`);
    }
    const memberKey = `${code}:${sequence}`;
    if (memberKeys.has(memberKey)) throw new RequestError(`Duplicate member sequence in household ${code}.`);
    memberKeys.add(memberKey);
    requiredText(member.full_name, 'Member name', 200);
    if (typeof member.age !== 'number' || !Number.isInteger(member.age) || member.age < 0 ||
      typeof member.age_value !== 'number' || !Number.isFinite(member.age_value) ||
      member.age_value < 0) {
      throw new RequestError(`Member ${member.full_name} has an invalid age.`);
    }
    if (!['Male', 'Female'].includes(String(member.sex))) {
      throw new RequestError(`Member ${member.full_name} has an invalid sex.`);
    }
    if (!['Years', 'Months', 'Days'].includes(String(member.age_unit))) {
      throw new RequestError(`Member ${member.full_name} has an invalid age unit.`);
    }
    if (member.age_unit !== 'Years' && member.age !== 0) {
      throw new RequestError(`Member ${member.full_name} must have age 0 when age is in months or days.`);
    }
    if (typeof member.is_household_head !== 'boolean' ||
      !Array.isArray(member.vulnerabilities) ||
      !member.vulnerabilities.every((item) => typeof item === 'string')) {
      throw new RequestError(`Member ${member.full_name} has invalid household fields.`);
    }
    if (member.is_household_head) {
      headCountByHousehold.set(code, (headCountByHousehold.get(code) || 0) + 1);
      headMemberByHousehold.set(code, member);
    }
  }
  for (const code of householdCodes) {
    if (headCountByHousehold.get(code) !== 1) {
      throw new RequestError(`Household ${code} must have exactly one head member.`);
    }
    const household = householdRows.get(code);
    const headMember = headMemberByHousehold.get(code);
    if (String(household?.head_name).trim().toLowerCase() !==
      String(headMember?.full_name).trim().toLowerCase() ||
      household?.head_age !== headMember?.age ||
      household?.head_sex !== headMember?.sex) {
      throw new RequestError(`Household ${code} does not match its head-member record.`);
    }
  }

  validateProfileRows(householdProfiles, householdCodes, memberKeys, false);
  validateProfileRows(memberProfiles, householdCodes, memberKeys, true);
  return {
    households,
    members,
    household_profiles: householdProfiles,
    member_profiles: memberProfiles,
  };
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return respond({ error: 'Method not allowed.' }, 405);

  try {
    const contentLength = Number(request.headers.get('Content-Length') || 0);
    if (contentLength > MAX_REQUEST_BYTES) {
      throw new RequestError('The import request is too large. Split the workbooks into smaller batches.', 413);
    }
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      throw new RequestError('Household import server configuration is incomplete.', 500);
    }

    const accessToken = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    if (!accessToken) throw new RequestError('Sign in with an administrator account first.', 401);
    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: authData, error: authError } = await authClient.auth.getUser(accessToken);
    if (authError || !authData.user) throw new RequestError('Your session is invalid or expired.', 401);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new RequestError('The import request must contain valid JSON.');
    }
    if (!isRecord(body)) throw new RequestError('The import request must be a JSON object.');
    const action = body.action;
    if (action !== 'preflight' && action !== 'commit') {
      throw new RequestError('Unknown household import action.');
    }
    const batch = validateBatch(body.batch);
    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: caller, error: callerError } = await serviceClient
      .from('user_accounts')
      .select('id, role, status')
      .eq('id', authData.user.id)
      .maybeSingle();
    if (callerError) throw new RequestError(`Could not verify administrator access: ${callerError.message}`, 500);
    if (!caller || caller.role !== 'MSWD Officer' || caller.status !== 'Active') {
      throw new RequestError('An active MSWD Officer account is required to import households.', 403);
    }

    const { data, error } = await serviceClient.rpc('import_household_batch', {
      p_action: action,
      p_batch: batch,
    });
    if (error) {
      throw new RequestError(`Household database ${action} failed: ${error.message}`, 500);
    }
    if (action === 'preflight') return respond({ preflight: data });
    return respond({ result: data });
  } catch (error) {
    const status = error instanceof RequestError ? error.status : 500;
    const message = error instanceof Error ? error.message : 'Unexpected household import error.';
    console.error('admin-household-import request failed:', message);
    return respond({ error: message }, status);
  }
});
