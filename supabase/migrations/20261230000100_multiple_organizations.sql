-- Let an owner run several organizations with one login. Operators stay tied to
-- a single organization because its owner can reset their password and email.

-- Fail early instead of leaving a membership that breaks the rule below.
do $$
begin
  if exists (
    select 1 from public.organization_members
    group by user_id
    having count(*) > 1 and bool_or(role = 'operator')
  ) then
    raise exception 'an operator belongs to more than one organization';
  end if;
end;
$$;

drop index public.one_active_organization_per_user;
create index organization_members_user_idx on public.organization_members(user_id);

create or replace function private.enforce_operator_single_organization()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Serialize membership changes per user so concurrent inserts cannot both pass.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('membership:' || new.user_id::text, 0));
  if exists (
    select 1 from public.organization_members other
    where other.user_id = new.user_id
      and other.organization_id <> new.organization_id
      and (new.role = 'operator' or other.role = 'operator')
  ) then
    raise exception using errcode = '23514', message = 'operator_requires_single_organization';
  end if;
  return new;
end;
$$;
revoke all on function private.enforce_operator_single_organization() from public, anon, authenticated;

-- Deactivated memberships count too: their owner can still reset that login.
create trigger enforce_operator_single_organization
before insert or update of organization_id, user_id, role on public.organization_members
for each row execute function private.enforce_operator_single_organization();

create or replace function public.server_create_organization(
  actor_id uuid,
  target_name text,
  target_default_recipient text,
  target_prefixes jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean_name text := pg_catalog.btrim(target_name);
  clean_recipient text := pg_catalog.btrim(coalesce(target_default_recipient, ''));
  financing_prefix text := target_prefixes->>'financing';
  receipt_prefix text := target_prefixes->>'receipt';
  adjustment_prefix text := target_prefixes->>'adjustment';
  organization_id_value uuid;
begin
  if not exists (
    select 1 from public.organization_members membership
    join public.profiles profile on profile.id = membership.user_id
    where membership.user_id = actor_id
      and membership.active
      and membership.role = 'owner'
      and not profile.must_change_password
  ) then
    raise exception using errcode = '42501', message = 'owner_required';
  end if;
  if clean_name is null
     or pg_catalog.char_length(clean_name) not between 1 and 100
     or pg_catalog.char_length(clean_recipient) > 80
     or financing_prefix is null or financing_prefix !~ '^[A-Z0-9]{1,12}$'
     or receipt_prefix is null or receipt_prefix !~ '^[A-Z0-9]{1,12}$'
     or adjustment_prefix is null or adjustment_prefix !~ '^[A-Z0-9]{1,12}$'
     or financing_prefix = receipt_prefix
     or financing_prefix = adjustment_prefix
     or receipt_prefix = adjustment_prefix then
    raise exception using errcode = '22023', message = 'invalid_organization_settings';
  end if;

  -- A repeated submission must not create a second organization.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('membership:' || actor_id::text, 0));
  if exists (
    select 1 from public.organization_members membership
    join public.organizations organization on organization.id = membership.organization_id
    where membership.user_id = actor_id
      and membership.active
      and pg_catalog.lower(organization.name) = pg_catalog.lower(clean_name)
  ) then
    raise exception using errcode = '23505', message = 'duplicate_organization_name';
  end if;

  insert into public.organizations (name, default_recipient)
  values (clean_name, clean_recipient)
  returning id into organization_id_value;
  insert into public.organization_members (organization_id, user_id, role, active)
  values (organization_id_value, actor_id, 'owner', true);
  insert into public.document_counters (organization_id, kind, prefix)
  values (organization_id_value, 'financing', financing_prefix),
    (organization_id_value, 'receipt', receipt_prefix),
    (organization_id_value, 'adjustment', adjustment_prefix);

  perform pg_catalog.set_config('app.business_write', 'on', true);
  insert into public.audit_events (organization_id, actor_id, action, entity_type, entity_id, details)
  values (organization_id_value, actor_id, 'organization.created', 'organization', organization_id_value::text,
    pg_catalog.jsonb_build_object('name', clean_name, 'prefixes', pg_catalog.jsonb_build_object(
      'financing', financing_prefix, 'receipt', receipt_prefix, 'adjustment', adjustment_prefix)));
  return pg_catalog.jsonb_build_object('id', organization_id_value, 'name', clean_name);
end;
$$;

revoke all on function public.server_create_organization(uuid, text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.server_create_organization(uuid, text, text, jsonb)
  to service_role;

-- The profile RPC now names the organization it applies to. The argument is
-- optional so the previous release keeps working for single-organization users.
drop function public.update_my_profile(text, text);
create function public.update_my_profile(
  target_display_name text,
  target_organization_name text default null,
  target_organization_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  current_membership public.organization_members%rowtype;
  clean_display_name text := pg_catalog.btrim(target_display_name);
  clean_organization_name text;
  organization_changed boolean := false;
begin
  if current_user_id is null then raise exception using errcode = '42501', message = 'authentication_required'; end if;
  if clean_display_name is null or pg_catalog.char_length(clean_display_name) not between 1 and 80 then
    raise exception using errcode = '22023', message = 'invalid_display_name';
  end if;
  if target_organization_id is null and (
    select count(*) from public.organization_members membership
    where membership.user_id = current_user_id and membership.active
  ) > 1 then
    raise exception using errcode = '22023', message = 'organization_required';
  end if;
  select membership.* into current_membership from public.organization_members membership
  where membership.user_id = current_user_id and membership.active
    and (target_organization_id is null or membership.organization_id = target_organization_id);
  if current_membership.user_id is null then raise exception using errcode = '42501', message = 'active_membership_required'; end if;
  perform pg_catalog.set_config('app.business_write', 'on', true);
  update public.profiles set display_name = clean_display_name, updated_at = pg_catalog.now() where id = current_user_id;
  insert into public.audit_events (organization_id, actor_id, action, entity_type, entity_id, details)
  values (current_membership.organization_id, current_user_id, 'profile.updated', 'profile', current_user_id::text, '{}'::jsonb);
  if target_organization_name is not null then
    if current_membership.role <> 'owner' then raise exception using errcode = '42501', message = 'owner_required'; end if;
    clean_organization_name := pg_catalog.btrim(target_organization_name);
    if pg_catalog.char_length(clean_organization_name) not between 1 and 100 then
      raise exception using errcode = '22023', message = 'invalid_organization_name';
    end if;
    update public.organizations set name = clean_organization_name, updated_at = pg_catalog.now()
    where id = current_membership.organization_id and name is distinct from clean_organization_name;
    organization_changed := found;
    if organization_changed then
      insert into public.audit_events (organization_id, actor_id, action, entity_type, entity_id, details)
      values (current_membership.organization_id, current_user_id, 'settings.updated', 'organization',
        current_membership.organization_id::text, '{"field":"name"}'::jsonb);
    end if;
  else
    select name into clean_organization_name from public.organizations where id = current_membership.organization_id;
  end if;
  return pg_catalog.jsonb_build_object('displayName', clean_display_name, 'organizationName', clean_organization_name,
    'organizationChanged', organization_changed);
end;
$$;
revoke all on function public.update_my_profile(text, text, uuid) from public, anon;
grant execute on function public.update_my_profile(text, text, uuid) to authenticated;
