import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const allowedRoles = [
  'MSWD Officer',
  'Public Services Officer II',
  'Social Welfare Officer II',
  'Child Development Worker II',
  'Administrative Aide IV',
  'Social Welfare Aide',
  'Social Welfare Assistant',
  'OSCA Head',
  'PDAO Officer',
  'Job Order',
];

const accountSelect = `
  id, email, full_name, role, assigned_center_id, status, created_at,
  center:evacuation_centers ( id, name, location )
`;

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

function requiredText(value: unknown, label: string, maxLength: number) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length > maxLength) {
    throw new RequestError(`${label} is required and must be at most ${maxLength} characters.`);
  }
  return text;
}

function validateUser(user: Record<string, unknown>, creating = false) {
  const name = requiredText(user.name, 'Full name', 150);
  const email = requiredText(user.email, 'Email', 254).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new RequestError('Enter a valid email address.');
  }

  const role = requiredText(user.role, 'Role', 80);
  if (!allowedRoles.includes(role)) throw new RequestError('Select a valid role.');

  const status = user.status === 'Inactive' ? 'Inactive' : user.status === 'Active' ? 'Active' : '';
  if (!status) throw new RequestError('Select a valid account status.');

  const assignedCenterId = typeof user.assignedCenterId === 'string' && user.assignedCenterId.trim()
    ? user.assignedCenterId.trim()
    : null;

  const result: Record<string, unknown> = {
    name,
    email,
    role,
    status,
    assignedCenterId,
  };

  if (creating) {
    const password = typeof user.password === 'string' ? user.password : '';
    if (password.length < 8) throw new RequestError('Initial password must be at least 8 characters.');
    result.password = password;
  }

  return result;
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (request.method !== 'POST') return respond({ error: 'Method not allowed.' }, 405);

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL');
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!supabaseUrl || !anonKey || !serviceRoleKey) {
      throw new RequestError('User-management server configuration is incomplete.', 500);
    }

    const authorization = request.headers.get('Authorization') || '';
    const accessToken = authorization.replace(/^Bearer\s+/i, '');
    if (!accessToken) throw new RequestError('Sign in with an administrator account first.', 401);

    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: authData, error: authError } = await authClient.auth.getUser(accessToken);
    if (authError || !authData.user) throw new RequestError('Your session is invalid or expired.', 401);

    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const body = await request.json();
    const action = body?.action;

    const { data: caller, error: callerError } = await serviceClient
      .from('user_accounts')
      .select('id, role, status')
      .eq('id', authData.user.id)
      .maybeSingle();

    if (callerError) throw new RequestError(`Could not verify user account access: ${callerError.message}`, 500);

    if (action === 'mobile-current') {
      if (!caller || caller.status !== 'Active') {
        throw new RequestError('Only active accounts listed in User Management can use Mobile Login.', 403);
      }

      const { data: account, error } = await serviceClient
        .from('user_accounts')
        .select(accountSelect)
        .eq('id', authData.user.id)
        .single();
      if (error) throw new RequestError(`Could not load mobile account profile: ${error.message}`, 500);
      return respond({ account });
    }

    if (!caller || caller.role !== 'MSWD Officer' || caller.status !== 'Active') {
      throw new RequestError('An active MSWD Officer account is required to manage users.', 403);
    }

    if (action === 'current') {
      const { data, error } = await serviceClient
        .from('user_accounts')
        .select(accountSelect)
        .eq('id', caller.id)
        .single();
      if (error) throw new RequestError(`Could not load administrator profile: ${error.message}`, 500);
      return respond({ account: data });
    }

    if (action === 'list') {
      const { data, error } = await serviceClient
        .from('user_accounts')
        .select(accountSelect)
        .order('created_at', { ascending: false });
      if (error) throw new RequestError(`Could not load user accounts: ${error.message}`, 500);
      return respond({ users: data || [] });
    }

    if (action === 'set-password') {
      const id = requiredText(body.id, 'User ID', 80);
      const password = typeof body.password === 'string' ? body.password : '';
      if (password.length < 8) throw new RequestError('Password must be at least 8 characters.');

      const { data: target, error: targetError } = await serviceClient
        .from('user_accounts')
        .select('id, role')
        .eq('id', id)
        .maybeSingle();
      if (targetError) throw new RequestError(`Could not verify target account: ${targetError.message}`, 500);
      if (!target) throw new RequestError('User account was not found.', 404);
      if (target.role === 'MSWD Officer' || target.role === 'admin') {
        throw new RequestError('Use Admin Account Information to change the administrator password.', 403);
      }

      const { error: passwordError } = await serviceClient.auth.admin.updateUserById(id, { password });
      if (passwordError) throw new RequestError(`Could not update user password: ${passwordError.message}`, 400);
      return respond({ success: true });
    }

    if (action === 'create') {
      const user = validateUser(body.user || {}, true);
      if (user.assignedCenterId) {
        const { data: center, error } = await serviceClient
          .from('evacuation_centers')
          .select('id')
          .eq('id', user.assignedCenterId)
          .maybeSingle();
        if (error) throw new RequestError(`Could not verify assigned center: ${error.message}`, 500);
        if (!center) throw new RequestError('The selected evacuation center does not exist.');
      }

      const { data: authResult, error: createAuthError } = await serviceClient.auth.admin.createUser({
        email: String(user.email),
        password: String(user.password),
        email_confirm: true,
        user_metadata: { full_name: user.name },
      });
      if (createAuthError) throw new RequestError(`Could not create login account: ${createAuthError.message}`, 400);
      if (!authResult.user) throw new RequestError('Supabase Auth did not return the new user account.', 500);

      const { data: account, error: profileError } = await serviceClient
        .from('user_accounts')
        .insert({
          id: authResult.user.id,
          email: user.email,
          full_name: user.name,
          role: user.role,
          assigned_center_id: user.assignedCenterId,
          status: user.status,
        })
        .select(accountSelect)
        .single();

      if (profileError) {
        const { error: rollbackError } = await serviceClient.auth.admin.deleteUser(authResult.user.id);
        if (rollbackError) {
          throw new RequestError(
            `The profile could not be saved (${profileError.message}); cleanup of the new login also failed (${rollbackError.message}).`,
            500
          );
        }
        throw new RequestError(`The login was rolled back because its user profile could not be saved: ${profileError.message}`);
      }
      return respond({ user: account }, 201);
    }

    if (action === 'update') {
      const id = requiredText(body.id, 'User ID', 80);
      const user = validateUser(body.user || {});
      if (id === caller.id && (user.role !== caller.role || user.status !== 'Active')) {
        throw new RequestError('You cannot deactivate or remove your own administrator access.');
      }
      if (user.assignedCenterId) {
        const { data: center, error } = await serviceClient
          .from('evacuation_centers')
          .select('id')
          .eq('id', user.assignedCenterId)
          .maybeSingle();
        if (error) throw new RequestError(`Could not verify assigned center: ${error.message}`, 500);
        if (!center) throw new RequestError('The selected evacuation center does not exist.');
      }

      const { data: existing, error: existingError } = await serviceClient
        .from('user_accounts')
        .select('id, email, full_name')
        .eq('id', id)
        .maybeSingle();
      if (existingError) throw new RequestError(`Could not load user account: ${existingError.message}`, 500);
      if (!existing) throw new RequestError('User account was not found.', 404);

      const emailChanged = String(user.email) !== existing.email;
      if (emailChanged) {
        const { error: authUpdateError } = await serviceClient.auth.admin.updateUserById(id, {
          email: String(user.email),
          email_confirm: true,
        });
        if (authUpdateError) throw new RequestError(`Could not update login email: ${authUpdateError.message}`);
      }

      const { data: account, error: updateError } = await serviceClient
        .from('user_accounts')
        .update({
          email: user.email,
          full_name: user.name,
          role: user.role,
          assigned_center_id: user.assignedCenterId,
          status: user.status,
        })
        .eq('id', id)
        .select(accountSelect)
        .single();

      if (updateError) {
        if (emailChanged) {
          const { error: rollbackError } = await serviceClient.auth.admin.updateUserById(id, {
            email: existing.email,
            email_confirm: true,
          });
          if (rollbackError) {
            throw new RequestError(
              `The profile was not saved (${updateError.message}); restoring the login email also failed (${rollbackError.message}).`,
              500
            );
          }
        }
        throw new RequestError(`Could not save user profile: ${updateError.message}`, 500);
      }

      return respond({ user: account });
    }

    if (action === 'delete') {
      const id = requiredText(body.id, 'User ID', 80);
      if (id === caller.id) throw new RequestError('You cannot delete your own administrator account.');
      const { data: target, error: targetError } = await serviceClient
        .from('user_accounts')
        .select('id')
        .eq('id', id)
        .maybeSingle();
      if (targetError) throw new RequestError(`Could not verify user account: ${targetError.message}`, 500);
      if (!target) throw new RequestError('User account was not found.', 404);

      const { error } = await serviceClient.auth.admin.deleteUser(id);
      if (error) throw new RequestError(`Could not delete user account: ${error.message}`, 500);
      return respond({ deleted: true });
    }

    throw new RequestError('Unknown user-management action.');
  } catch (error) {
    const status = error instanceof RequestError ? error.status : 500;
    const message = error instanceof Error ? error.message : 'Unexpected user-management error.';
    console.error('admin-user-management request failed:', message);
    return respond({ error: message }, status);
  }
});
