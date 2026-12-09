-- Durable recovery for provider submissions whose outcome is not known locally.
-- Unknown submissions remain visible for reconciliation and are never auto-retried.

alter table public.communication_delivery_jobs
  drop constraint if exists communication_delivery_jobs_status_check;
alter table public.communication_delivery_jobs
  add constraint communication_delivery_jobs_status_check
  check (status in ('pending','processing','retry','completed','dead','uncertain','cancelled'));

alter table public.communication_delivery_attempts
  drop constraint if exists communication_delivery_attempts_outcome_check;
alter table public.communication_delivery_attempts
  add constraint communication_delivery_attempts_outcome_check
  check (outcome in ('processing','accepted','delivered','retry','uncertain','failed'));

create or replace function public.mark_communication_delivery_uncertain(
  p_job_id uuid,
  p_attempt_number integer,
  p_provider_key text default null,
  p_provider_message_id text default null,
  p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path=public
as $$
declare
  v_job public.communication_delivery_jobs%rowtype;
  v_provider text := nullif(btrim(coalesce(p_provider_key,'')), '');
  v_provider_message_id text := nullif(btrim(coalesce(p_provider_message_id,'')), '');
begin
  select * into v_job
  from public.communication_delivery_jobs
  where id=p_job_id
  for update;
  if not found then raise exception 'Delivery job not found'; end if;
  if v_job.status<>'processing' or v_job.attempt_count is distinct from p_attempt_number then
    raise exception 'Communication delivery attempt fence mismatch';
  end if;

  update public.communication_delivery_jobs
  set status='uncertain',
      provider_key=coalesce(v_provider,provider_key),
      locked_at=null,
      last_error='Provider submission outcome requires reconciliation',
      updated_at=now()
  where id=v_job.id;

  update public.communication_delivery_attempts
  set provider_key=coalesce(v_provider,provider_key),
      provider_message_id=coalesce(v_provider_message_id,provider_message_id),
      outcome='uncertain',
      finished_at=coalesce(finished_at,now()),
      error_code='submission_outcome_unknown',
      error_detail=left(coalesce(nullif(btrim(p_error),''),'Provider submission outcome requires reconciliation'),2000)
  where delivery_job_id=v_job.id
    and attempt_number=p_attempt_number
    and outcome='processing';

  update public.communication_recipients
  set provider_message_id=coalesce(v_provider_message_id,provider_message_id),
      delivery_status=case when coalesce(v_provider_message_id,provider_message_id) is not null then 'submitted' else delivery_status end,
      submitted_at=case when coalesce(v_provider_message_id,provider_message_id) is not null then coalesce(submitted_at,now()) else submitted_at end,
      failure_reason='Provider submission outcome requires reconciliation'
  where id=v_job.recipient_id;

  return true;
end;
$$;

create or replace function public.complete_communication_delivery_job(
  p_job_id uuid,
  p_provider_key text,
  p_provider_message_id text,
  p_attempt_number integer
)
returns boolean
language plpgsql
security definer
set search_path=public
as $$
declare
  v_job public.communication_delivery_jobs%rowtype;
  v_provider text;
  v_provider_message_id text;
begin
  select * into v_job from public.communication_delivery_jobs where id=p_job_id for update;
  if not found then raise exception 'Delivery job not found'; end if;
  if v_job.status<>'processing' or v_job.attempt_count is distinct from p_attempt_number then
    raise exception 'Communication delivery attempt fence mismatch';
  end if;
  v_provider:=coalesce(nullif(btrim(coalesce(p_provider_key,'')),''),v_job.provider_key);
  v_provider_message_id:=nullif(btrim(coalesce(p_provider_message_id,'')),'');

  update public.communication_delivery_jobs
  set status='completed',provider_key=v_provider,completed_at=now(),locked_at=null,last_error=null,updated_at=now()
  where id=v_job.id;
  update public.communication_delivery_attempts
  set provider_key=coalesce(v_provider,provider_key),provider_message_id=coalesce(v_provider_message_id,provider_message_id),outcome='accepted',finished_at=now(),error_code=null,error_detail=null
  where delivery_job_id=v_job.id and attempt_number=p_attempt_number;
  update public.communication_recipients
  set delivery_status='submitted',provider_message_id=coalesce(v_provider_message_id,provider_message_id),submitted_at=coalesce(submitted_at,now()),delivered_at=null,failure_reason=null
  where id=v_job.recipient_id;
  if not exists(select 1 from public.communication_delivery_jobs where message_id=v_job.message_id and status not in ('completed','cancelled')) then
    update public.communication_messages set status='sent',sent_at=coalesce(sent_at,now()),updated_at=now() where id=v_job.message_id;
  end if;
  return true;
end;
$$;

create or replace function public.fail_communication_delivery_job(
  p_job_id uuid,
  p_error text,
  p_retry_after_seconds integer,
  p_max_attempts integer,
  p_attempt_number integer
)
returns boolean
language plpgsql
security definer
set search_path=public
as $$
declare
  v_job public.communication_delivery_jobs%rowtype;
  v_dead boolean;
begin
  select * into v_job from public.communication_delivery_jobs where id=p_job_id for update;
  if not found then raise exception 'Delivery job not found'; end if;
  if v_job.status<>'processing' or v_job.attempt_count is distinct from p_attempt_number then
    raise exception 'Communication delivery attempt fence mismatch';
  end if;
  v_dead:=v_job.attempt_count>=greatest(1,coalesce(p_max_attempts,5));
  update public.communication_delivery_jobs
  set status=case when v_dead then 'dead' else 'retry' end,
      available_at=case when v_dead then available_at else now()+make_interval(secs=>greatest(30,coalesce(p_retry_after_seconds,300))) end,
      locked_at=null,last_error=left(coalesce(p_error,'Delivery failed'),2000),updated_at=now()
  where id=v_job.id;
  update public.communication_delivery_attempts
  set outcome=case when v_dead then 'failed' else 'retry' end,finished_at=now(),error_detail=left(coalesce(p_error,'Delivery failed'),2000)
  where delivery_job_id=v_job.id and attempt_number=p_attempt_number and outcome='processing';
  update public.communication_recipients
  set delivery_status=case when v_dead then 'failed' else 'queued' end,failure_reason=case when v_dead then 'Provider delivery failed' else null end
  where id=v_job.recipient_id;
  if v_dead then
    update public.communication_messages
    set status=case when exists(select 1 from public.communication_delivery_jobs where message_id=v_job.message_id and status='completed') then 'partially_sent' else 'failed' end,updated_at=now()
    where id=v_job.message_id;
  end if;
  return true;
end;
$$;

create or replace function public.recover_stale_communication_delivery_jobs(
  p_stale_after_minutes integer default 15,
  p_max_attempts integer default 5,
  p_limit integer default 100
)
returns integer
language plpgsql
security definer
set search_path=public
as $$
declare
  v_job public.communication_delivery_jobs%rowtype;
  v_count integer := 0;
begin
  for v_job in
    select *
    from public.communication_delivery_jobs
    where status='processing'
      and locked_at is not null
      and locked_at <= now() - make_interval(mins=>greatest(1,coalesce(p_stale_after_minutes,15)))
    order by locked_at
    for update skip locked
    limit greatest(1,least(coalesce(p_limit,100),500))
  loop
    update public.communication_delivery_jobs
    set status='uncertain',locked_at=null,
        last_error='Provider submission outcome requires reconciliation',updated_at=now()
    where id=v_job.id;
    update public.communication_delivery_attempts
    set outcome='uncertain',finished_at=coalesce(finished_at,now()),
        error_code=coalesce(error_code,'submission_outcome_unknown'),
        error_detail=coalesce(error_detail,'Provider submission outcome requires reconciliation')
    where delivery_job_id=v_job.id and attempt_number=v_job.attempt_count and outcome='processing';
    update public.communication_recipients
    set delivery_status=case when provider_message_id is not null then 'submitted' else delivery_status end,
        failure_reason='Provider submission outcome requires reconciliation'
    where id=v_job.recipient_id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke all on function public.mark_communication_delivery_uncertain(uuid,integer,text,text,text) from public,anon,authenticated;
grant execute on function public.mark_communication_delivery_uncertain(uuid,integer,text,text,text) to service_role;
revoke all on function public.complete_communication_delivery_job(uuid,text,text,integer) from public,anon,authenticated;
grant execute on function public.complete_communication_delivery_job(uuid,text,text,integer) to service_role;
revoke all on function public.fail_communication_delivery_job(uuid,text,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.fail_communication_delivery_job(uuid,text,integer,integer,integer) to service_role;
revoke all on function public.recover_stale_communication_delivery_jobs(integer,integer,integer) from public,anon,authenticated;
grant execute on function public.recover_stale_communication_delivery_jobs(integer,integer,integer) to service_role;

comment on function public.mark_communication_delivery_uncertain(uuid,integer,text,text,text) is
'Attempt-fenced evidence for an unknown provider submission. Retains a known provider message id and never requeues the job.';
comment on function public.recover_stale_communication_delivery_jobs(integer,integer,integer) is
'Marks stale processing communication jobs uncertain for reconciliation. It never automatically retries an unknown provider submission.';
