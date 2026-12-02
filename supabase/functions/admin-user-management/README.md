# Admin user management function

The browser must never use a Supabase service-role key. This function performs
user account administration on the server and only accepts active
`MSWD Officer` accounts authenticated with Supabase Auth.

## Deploy

1. Link the Supabase CLI to the project's Supabase project.
2. Set the project service-role key as an Edge Function secret:

   ```sh
   supabase secrets set SUPABASE_SERVICE_ROLE_KEY=<service-role-key>
   ```

   Do not add this key to Vite environment variables or commit it to source
   control. Supabase provides `SUPABASE_URL` and `SUPABASE_ANON_KEY` to Edge
   Functions.
3. Deploy the function:

   ```sh
   supabase functions deploy admin-user-management
   ```

4. Create or update the first administrator in Supabase:
   - In **Authentication → Users**, add the administrator using an email address
     you control. For this setup, use `mswdovinzons@gmail.com`. Set a strong
     temporary password in the Supabase Dashboard and confirm the email.
   - If you already ran the previous setup SQL, make sure this new Auth user
     exists with UUID `da30fa5c-6c2a-4fe5-8e7c-7f70b220989f`, then update the
     existing profile in the Supabase SQL Editor:

     ```sql
     update public.user_accounts
     set id = 'da30fa5c-6c2a-4fe5-8e7c-7f70b220989f',
         email = 'mswdovinzons@gmail.com'
     where id = 'fe05c452-2e58-4c19-ab7c-30cbd205b94f'
     returning id, email, full_name, role, status;
     ```

     The update should return one row. If you only changed the email on the
     existing Auth user (rather than creating a new one), Auth keeps its UUID:
     use that original UUID in the profile instead of changing `id`.
   - For a fresh setup with no existing profile row, insert one with the Auth
     user's exact UUID and email. The Auth user and profile row must share the
     same UUID. Admin sign-in and the function reject accounts without this
     matching active profile.

5. Sign in at `/admin/login`, then create additional accounts in User
   Management. Change the temporary password after first sign-in. Never add a
   default password to the source code, README, or browser environment.

User creation confirms the Auth email immediately; provide the initial
password to the new user through your organization's approved channel.
