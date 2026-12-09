-- Preserve canonical receipt privacy and resolve known-id uncertain submissions.
create or replace function public.record_communication_delivery_receipt(
  p_provider_key text,
  p_provider_message_id text,
  p_outcome text,
  p_provider_event_id text default null,
  p_occurred_at timestamptz default now(),
  p_error_code text default null,
  p_error_detail text default null,
  p_provider_metadata jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security definer
set search_path=public
as $$
declare
  v_job public.communication_delivery_jobs%rowtype;
  v_receipt_id uuid;
  v_existing_id uuid;
  v_provider text:=nullif(btrim(coalesce(p_provider_key,'')),'');
  v_message_id text:=nullif(btrim(coalesce(p_provider_message_id,'')),'');
  v_event_id text:=nullif(btrim(coalesce(p_provider_event_id,'')),'');
begin
  if v_provider is null then raise exception 'Provider key is required'; end if;
  if v_message_id is null then raise exception 'Provider message id is required'; end if;
  if p_outcome is null or p_outcome not in ('delivered','failed') then raise exception 'Unsupported delivery receipt outcome'; end if;
  if jsonb_typeof(coalesce(p_provider_metadata,'{}'::jsonb))<>'object' then
    raise exception 'Provider metadata must be a JSON object';
  end if;

  if v_event_id is not null then
    select id into v_existing_id
    from public.communication_delivery_receipts
    where provider_key=v_provider
      and provider_event_id=v_event_id;
    if v_existing_id is not null then return v_existing_id; end if;
  end if;

  select j.* into v_job
  from public.communication_delivery_jobs j
  join public.communication_recipients r on r.id=j.recipient_id
  where coalesce(j.provider_key,'')=v_provider
    and r.provider_message_id=v_message_id
    and j.status in ('completed','uncertain')
  order by j.completed_at desc nulls last,j.created_at desc
  limit 1
  for update of j;

  if not found then raise exception 'Matching submitted delivery job not found'; end if;

  -- Recheck after acquiring the job lock: another receipt may have won the race.
  if v_event_id is not null then
    select id into v_existing_id
    from public.communication_delivery_receipts
    where provider_key=v_provider and provider_event_id=v_event_id;
    if v_existing_id is not null then return v_existing_id; end if;
  end if;

  -- Authenticated terminal provider evidence resolves only the matching known-id
  -- uncertain submission; it never requeues or guesses an unknown message id.
  if v_job.status='uncertain' then
    update public.communication_delivery_jobs
    set status='completed',completed_at=now(),locked_at=null,last_error=null,updated_at=now()
    where id=v_job.id;
    update public.communication_delivery_attempts
    set outcome='accepted',finished_at=coalesce(finished_at,now()),
        error_code=null,error_detail=null
    where delivery_job_id=v_job.id and attempt_number=v_job.attempt_count
      and outcome='uncertain' and provider_message_id=v_message_id;
  end if;

  insert into public.communication_delivery_receipts(
    tenant_id,school_id,delivery_job_id,recipient_id,provider_key,provider_message_id,
    provider_event_id,outcome,occurred_at,error_code,error_detail,provider_metadata
  ) values(
    v_job.tenant_id,v_job.school_id,v_job.id,v_job.recipient_id,v_provider,v_message_id,
    v_event_id,p_outcome,coalesce(p_occurred_at,now()),nullif(btrim(coalesce(p_error_code,'')),''),
    left(nullif(btrim(coalesce(p_error_detail,'')),''),2000),coalesce(p_provider_metadata,'{}'::jsonb)
  ) returning id into v_receipt_id;

  update public.communication_recipients
  set delivery_status=case
        when delivery_status='delivered' then 'delivered'
        when p_outcome='delivered' then 'delivered'
        else 'failed'
      end,
      delivered_at=case
        when delivery_status='delivered' then delivered_at
        when p_outcome='delivered' then coalesce(p_occurred_at,now())
        else null
      end,
      failure_reason=case
        when delivery_status='delivered' or p_outcome='delivered' then null
        else 'Provider reported delivery failure'
      end
  where id=v_job.recipient_id;

  update public.communication_messages m
  set status=case
        when exists(
          select 1 from public.communication_delivery_jobs j
          where j.message_id=m.id and j.status in ('pending','retry','processing','uncertain')
        ) then m.status
        when not exists(
          select 1
          from public.communication_recipients r
          where r.message_id=m.id
            and r.delivery_status not in ('failed','cancelled','skipped')
        ) then 'failed'
        when exists(
          select 1
          from public.communication_recipients r
          where r.message_id=m.id and r.delivery_status='failed'
        ) then 'partially_sent'
        else 'sent'
      end,
      updated_at=now()
  where m.id=v_job.message_id;

  return v_receipt_id;
end;
$$;
revoke all on function public.record_communication_delivery_receipt(text,text,text,text,timestamptz,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.record_communication_delivery_receipt(text,text,text,text,timestamptz,text,text,jsonb) to service_role;
