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

4. Create the first administrator in Supabase:
   - In **Authentication → Users**, add the administrator using an email address
     you control. For this setup, use `sevillaronald32@gmail.com`. Set a strong
     temporary password in the Supabase Dashboard and confirm the email.
   - Verify the Auth user's UUID is
     `fe05c452-2e58-4c19-ab7c-30cbd205b94f`, then run this in the Supabase SQL
     Editor:

     ```sql
     insert into public.user_accounts (id, email, full_name, role, status)
     values (
       'fe05c452-2e58-4c19-ab7c-30cbd205b94f',
       'sevillaronald32@gmail.com',
       'MSWDO Administrator',
       'MSWD Officer',
       'Active'
     );
     ```

   Use the same email address in both steps. The Auth user and profile row must
   share the same UUID. Admin sign-in and the function reject accounts without
   this matching active profile.

5. Sign in at `/admin/login`, then create additional accounts in User
   Management. Change the temporary password after first sign-in. Never add a
   default password to the source code, README, or browser environment.

User creation confirms the Auth email immediately; provide the initial
password to the new user through your organization's approved channel.
