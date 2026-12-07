create function public.update_archive_record_client(
  p_record jsonb,
  p_action text,
  p_client_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  edited public.archive_records%rowtype;
  target public.clients%rowtype;
  entered_name text := btrim(p_client_name);
begin
  if auth.uid() is null or public.current_archive_role()::text is distinct from 'ADMIN' then
    raise exception 'Only archive administrators can edit clients.' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('create', 'rename')
     or entered_name is null or entered_name = '' then
    raise exception 'Choose a client action and enter a name.';
  end if;

  edited := pg_catalog.jsonb_populate_record(null::public.archive_records, p_record);
  lock table public.clients in share row exclusive mode;

  perform 1 from public.archive_records
    where archive_id = edited.archive_id and client_id = edited.client_id
    for update;
  if not found then
    raise exception 'The project client has changed. Reload and try again.';
  end if;

  if exists (
    select 1 from public.clients
    where lower(btrim(client_name)) = lower(entered_name)
      and (p_action = 'create' or client_id <> edited.client_id)
  ) then
    raise exception 'That client already exists. Use Select existing client.';
  end if;

  if p_action = 'create' then
    insert into public.clients (client_name) values (entered_name) returning * into target;
  else
    update public.clients set client_name = entered_name
      where client_id = edited.client_id returning * into target;
    if not found then
      raise exception 'The current client could not be found.';
    end if;
  end if;

  perform public.update_archive_record(
    p_archive_id => edited.archive_id,
    p_client_id => target.client_id,
    p_hdd_alpha => edited.hdd_alpha,
    p_hdd_beta => edited.hdd_beta,
    p_project => edited.project,
    p_year => edited.year,
    p_division => edited.division,
    p_category => edited.category,
    p_sub_category_1 => edited.sub_category_1,
    p_sub_category_2 => edited.sub_category_2,
    p_sub_category_3 => edited.sub_category_3,
    p_lead_crew => edited.lead_crew,
    p_asst_1 => edited.asst_1,
    p_asst_2 => edited.asst_2,
    p_asst_3 => edited.asst_3,
    p_city => edited.city,
    p_state => edited.state
  );

  if not exists (
    select 1 from public.archive_records
    where archive_id = edited.archive_id and client_id = target.client_id
  ) then
    raise exception 'The project client could not be saved.';
  end if;

  return pg_catalog.jsonb_build_object('client_id', target.client_id, 'client_name', target.client_name);
end;
$$;

revoke execute on function public.update_archive_record_client(jsonb, text, text) from public, anon;
grant execute on function public.update_archive_record_client(jsonb, text, text) to authenticated;
