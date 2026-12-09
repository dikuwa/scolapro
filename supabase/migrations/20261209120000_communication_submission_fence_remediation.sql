-- Close the stale-worker send race and retire unfenced delivery RPC overloads.
-- Recovery and a worker's final pre-send fence serialize on the job row: a
-- worker may send only while its processing lease is still current.

create or replace function public.fence_communication_delivery_submission(
  p_job_id uuid,
  p_attempt_number integer
)
returns boolean
language plpgsql
security definer
set search_path=public
as $$
declare
  v_job public.communication_delivery_jobs%rowtype;
begin
  select * into v_job
  from public.communication_delivery_jobs
  where id=p_job_id
  for update;

  if not found or v_job.status<>'processing'
     or v_job.attempt_count is distinct from p_attempt_number
     or v_job.locked_at is null
     or v_job.locked_at <= now() - interval '15 minutes' then
    return false;
  end if;

  update public.communication_delivery_jobs
  set locked_at=now(),updated_at=now()
  where id=v_job.id;
  return true;
end;
$$;

create or replace function public.record_communication_delivery_acceptance(
  p_job_id uuid,
  p_attempt_number integer,
  p_provider_key text,
  p_provider_message_id text
)
returns boolean
language plpgsql
security definer
set search_path=public
as $$
declare
  v_job public.communication_delivery_jobs%rowtype;
  v_attempt public.communication_delivery_attempts%rowtype;
  v_recipient public.communication_recipients%rowtype;
  v_provider text:=nullif(btrim(coalesce(p_provider_key,'')),'');
  v_message_id text:=nullif(btrim(coalesce(p_provider_message_id,'')),'');
begin
  if v_provider is null or v_message_id is null then
    raise exception 'Provider acceptance requires provider and message identifiers';
  end if;

  select * into v_job from public.communication_delivery_jobs where id=p_job_id for update;
  if not found or v_job.attempt_count is distinct from p_attempt_number then
    raise exception 'Communication delivery attempt fence mismatch';
  end if;

  select * into v_attempt
  from public.communication_delivery_attempts
  where delivery_job_id=p_job_id and attempt_number=p_attempt_number;
  if not found then
    raise exception 'Communication delivery attempt fence mismatch';
  end if;
  select * into v_recipient from public.communication_recipients where id=v_job.recipient_id;
  if not found then
    raise exception 'Communication delivery recipient not found';
  end if;

  if coalesce(v_attempt.provider_message_id,'') not in ('',v_message_id)
     or coalesce(v_recipient.provider_message_id,'') not in ('',v_message_id)
     or coalesce(v_attempt.provider_key,'') not in ('',v_provider)
     or coalesce(v_job.provider_key,'') not in ('',v_provider) then
    raise exception 'Mismatching provider acceptance identifier';
  end if;

  if v_job.status='completed' then
    return true;
  end if;
  if v_job.status not in ('processing','uncertain') then
    raise exception 'Communication delivery job is not acceptance-reconcilable';
  end if;

  update public.communication_delivery_jobs
  set status='completed',provider_key=v_provider,completed_at=coalesce(completed_at,now()),
      locked_at=null,last_error=null,updated_at=now()
  where id=v_job.id;
  update public.communication_delivery_attempts
  set provider_key=v_provider,provider_message_id=v_message_id,outcome='accepted',
      finished_at=coalesce(finished_at,now()),error_code=null,error_detail=null
  where delivery_job_id=p_job_id and attempt_number=p_attempt_number;
  update public.communication_recipients
  set delivery_status='submitted',provider_message_id=v_message_id,
      submitted_at=coalesce(submitted_at,now()),delivered_at=delivered_at,failure_reason=null
  where id=v_job.recipient_id;

  -- A message becomes sent only after every sibling job is terminal; an
  -- unresolved sibling must keep its current message status visible.
  if not exists(
    select 1 from public.communication_delivery_jobs
    where message_id=v_job.message_id and status in ('pending','retry','processing','uncertain')
  ) then
    update public.communication_messages
    set status=case
          when exists(select 1 from public.communication_delivery_jobs j where j.message_id=v_job.message_id and j.status='dead')
            or exists(select 1 from public.communication_recipients r where r.message_id=v_job.message_id and r.delivery_status='failed')
          then 'partially_sent'
          else 'sent'
        end,
        sent_at=coalesce(sent_at,now()),updated_at=now()
    where id=v_job.message_id;
  end if;
  return true;
end;
$$;

-- Historical migrations are immutable. Their old overloads remain in the
-- catalog, but are deliberately unusable so no caller can bypass the fence.
create or replace function public.complete_communication_delivery_job(
  p_job_id uuid,
  p_provider_key text default null,
  p_provider_message_id text default null
)
returns boolean
language plpgsql
security definer
set search_path=public
as $$
begin
  raise exception 'Unfenced communication completion RPC is retired';
end;
$$;

create or replace function public.fail_communication_delivery_job(
  p_job_id uuid,
  p_error text,
  p_retry_after_seconds integer default 300,
  p_max_attempts integer default 5
)
returns boolean
language plpgsql
security definer
set search_path=public
as $$
begin
  raise exception 'Unfenced communication failure RPC is retired';
end;
$$;

revoke all on function public.fence_communication_delivery_submission(uuid,integer) from public,anon,authenticated;
grant execute on function public.fence_communication_delivery_submission(uuid,integer) to service_role;
revoke all on function public.record_communication_delivery_acceptance(uuid,integer,text,text) from public,anon,authenticated;
grant execute on function public.record_communication_delivery_acceptance(uuid,integer,text,text) to service_role;
revoke all on function public.complete_communication_delivery_job(uuid,text,text) from public,anon,authenticated,service_role;
revoke all on function public.fail_communication_delivery_job(uuid,text,integer,integer) from public,anon,authenticated,service_role;

comment on function public.fence_communication_delivery_submission(uuid,integer) is
'Refreshes and validates the current attempt immediately before provider submission; stale workers cannot send.';
comment on function public.record_communication_delivery_acceptance(uuid,integer,text,text) is
'Idempotently preserves same-attempt late provider acceptance after recovery without resending or downgrading terminal evidence.';
