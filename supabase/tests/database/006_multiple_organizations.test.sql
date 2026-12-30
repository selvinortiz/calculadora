begin;

select plan(24);

insert into auth.users (id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('60000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'multi-owner@example.test', '', now(), '{}', '{}', now(), now()),
  ('60000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'multi-operator@example.test', '', now(), '{}', '{}', now(), now()),
  ('60000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'multi-pending@example.test', '', now(), '{}', '{}', now(), now());
insert into public.profiles (id, display_name, must_change_password) values
  ('60000000-0000-4000-8000-000000000001', 'Multi Owner', false),
  ('60000000-0000-4000-8000-000000000002', 'Multi Operator', false),
  ('60000000-0000-4000-8000-000000000003', 'Pending Owner', true);
insert into public.organizations (id, name) values
  ('60000000-1000-4000-8000-000000000001', 'First Lender'),
  ('60000000-1000-4000-8000-000000000003', 'Pending Lender');
insert into public.organization_members (organization_id, user_id, role, active) values
  ('60000000-1000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000001', 'owner', true),
  ('60000000-1000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000002', 'operator', false),
  ('60000000-1000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000003', 'owner', true);

set local role service_role;
select lives_ok(
  $$ select public.server_create_organization('60000000-0000-4000-8000-000000000001', ' Second Lender ', 'Multi Owner', '{"financing":"PRE","receipt":"REC","adjustment":"AJU"}') $$,
  'an owner can create another organization'
);
select is(
  (select count(*) from public.organization_members where user_id = '60000000-0000-4000-8000-000000000001' and role = 'owner' and active),
  2::bigint, 'the creator owns both organizations'
);
select is(
  (select string_agg(counter.prefix || counter.next_value, ',' order by counter.kind) from public.document_counters counter join public.organizations organization on organization.id = counter.organization_id where organization.name = 'Second Lender'),
  'AJU1,PRE1,REC1', 'the new organization numbers its documents from one'
);
select is(
  (select count(*) from public.audit_events event join public.organizations organization on organization.id = event.organization_id where organization.name = 'Second Lender' and event.action = 'organization.created'),
  1::bigint, 'creation is audited in the new organization'
);
select throws_ok(
  $$ select public.server_create_organization('60000000-0000-4000-8000-000000000001', 'second lender', '', '{"financing":"PRE","receipt":"REC","adjustment":"AJU"}') $$,
  '23505', 'duplicate_organization_name', 'a repeated submission creates nothing'
);
select throws_ok(
  $$ select public.server_create_organization('60000000-0000-4000-8000-000000000001', 'Third', '', '{"financing":"REC","receipt":"REC","adjustment":"AJU"}') $$,
  '22023', 'invalid_organization_settings', 'prefixes must be distinct'
);
select throws_ok(
  $$ select public.server_create_organization('60000000-0000-4000-8000-000000000001', 'Third', '', '{"financing":"FIN"}') $$,
  '22023', 'invalid_organization_settings', 'every prefix is required'
);
select throws_ok(
  $$ select public.server_create_organization('60000000-0000-4000-8000-000000000001', '  ', '', '{"financing":"FIN","receipt":"REC","adjustment":"AJU"}') $$,
  '22023', 'invalid_organization_settings', 'a name is required'
);
select throws_ok(
  $$ select public.server_create_organization('60000000-0000-4000-8000-000000000002', 'Operator Lender', '', '{"financing":"FIN","receipt":"REC","adjustment":"AJU"}') $$,
  '42501', 'owner_required', 'an operator cannot create organizations'
);
select throws_ok(
  $$ select public.server_create_organization('60000000-0000-4000-8000-000000000003', 'Another', '', '{"financing":"FIN","receipt":"REC","adjustment":"AJU"}') $$,
  '42501', 'owner_required', 'a temporary password must be changed first'
);
select throws_ok(
  $$ insert into public.organization_members (organization_id, user_id, role, active)
     select id, '60000000-0000-4000-8000-000000000002', 'operator', true from public.organizations where name = 'Second Lender' $$,
  '23514', 'operator_requires_single_organization', 'even a deactivated operator cannot join another organization'
);
select throws_ok(
  $$ insert into public.organization_members (organization_id, user_id, role, active)
     values ('60000000-1000-4000-8000-000000000003', '60000000-0000-4000-8000-000000000001', 'operator', true) $$,
  '23514', 'operator_requires_single_organization', 'an owner cannot be an operator elsewhere'
);

select lives_ok(
  $$ select public.server_create_customer('60000000-0000-4000-8000-000000000001', (select id from public.organizations where name = 'Second Lender'), 'Second Borrower', '', '') $$,
  'the owner can add a borrower to the new organization'
);
select throws_ok(
  $$ select public.server_update_customer('60000000-0000-4000-8000-000000000001', '60000000-1000-4000-8000-000000000001', (select id from public.customers where name = 'Second Borrower'), false, 'Moved', '', '') $$,
  'P0001', 'customer_not_found', 'a borrower cannot be edited through the other organization'
);
select throws_ok(
  $$ select public.server_create_customer('60000000-0000-4000-8000-000000000003', (select id from public.organizations where name = 'Second Lender'), 'Intruder', '', '') $$,
  '42501', 'active_membership_required', 'another lender cannot write to the new organization'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '60000000-0000-4000-8000-000000000001', true);
select results_eq(
  $$ select name from public.organizations order by name $$,
  $$ values ('First Lender'::text), ('Second Lender'::text) $$,
  'the owner sees only their organizations'
);
select throws_ok(
  $$ select public.server_create_organization('60000000-0000-4000-8000-000000000001', 'Direct', '', '{}') $$,
  '42501', 'permission denied for function server_create_organization', 'browsers cannot call the creation function'
);
select throws_ok(
  $$ select public.update_my_profile('Multi Owner', 'Ambiguous') $$,
  '22023', 'organization_required', 'renaming requires naming the organization'
);
select lives_ok(
  $$ select public.update_my_profile('Multi Owner', 'Renamed Lender', (select id from public.organizations where name = 'Second Lender')) $$,
  'the owner can rename the chosen organization'
);
select results_eq(
  $$ select name from public.organizations order by name $$,
  $$ values ('First Lender'::text), ('Renamed Lender'::text) $$,
  'the other organization keeps its name'
);
select throws_ok(
  $$ select public.update_my_profile('Multi Owner', 'Stolen', '60000000-1000-4000-8000-000000000003') $$,
  '42501', 'active_membership_required', 'another lender cannot be renamed'
);

select set_config('request.jwt.claim.sub', '60000000-0000-4000-8000-000000000003', true);
select is((select count(*) from public.customers), 0::bigint, 'another lender sees none of the borrowers');
select is((select count(*) from public.organizations), 1::bigint, 'another lender sees only itself');
select lives_ok(
  $$ select public.update_my_profile('Pending Owner', null) $$,
  'the previous two-argument call still works with one organization'
);

select * from finish();
rollback;
