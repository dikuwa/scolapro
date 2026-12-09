begin;

select plan(45);

select ok(to_regprocedure('public.mark_communication_delivery_uncertain(uuid,integer,text,text,text)') is not null,'uncertain submission evidence function exists');
select ok(to_regprocedure('public.complete_communication_delivery_job(uuid,text,text,integer)') is not null,'attempt-fenced completion function exists');
select ok(to_regprocedure('public.fail_communication_delivery_job(uuid,text,integer,integer,integer)') is not null,'attempt-fenced failure function exists');
select ok(to_regprocedure('public.fence_communication_delivery_submission(uuid,integer)') is not null,'pre-send submission fence exists');
select ok(to_regprocedure('public.record_communication_delivery_acceptance(uuid,integer,text,text)') is not null,'late acceptance function exists');
select ok(not has_function_privilege('authenticated','public.mark_communication_delivery_uncertain(uuid,integer,text,text,text)','EXECUTE'),'clients cannot mark delivery uncertain');
select ok(has_function_privilege('service_role','public.mark_communication_delivery_uncertain(uuid,integer,text,text,text)','EXECUTE'),'service role can mark delivery uncertain');
select ok(has_function_privilege('service_role','public.fence_communication_delivery_submission(uuid,integer)','EXECUTE'),'service role can fence provider submission');
select ok(not has_function_privilege('service_role','public.complete_communication_delivery_job(uuid,text,text)','EXECUTE'),'legacy completion overload is denied');
select ok(not has_function_privilege('service_role','public.fail_communication_delivery_job(uuid,text,integer,integer)','EXECUTE'),'legacy failure overload is denied');

insert into auth.users(id,email,aud,role,created_at,updated_at)
values ('fe600000-0000-4000-8000-000000000001','durable-recovery-author@example.test','authenticated','authenticated',now(),now());

insert into public.school_memberships(tenant_id,school_id,user_id,role_key,active_from)
values('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','fe600000-0000-4000-8000-000000000001','teacher',current_date);

insert into public.communication_messages(
  id,tenant_id,school_id,channel,subject,body,audience_type,status,sensitive,created_by_user_id
) values
  ('fe610000-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','sms','Stale recovery','Unknown provider outcome','individual','sending',false,'fe600000-0000-4000-8000-000000000001'),
  ('fe610000-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','sms','Known provider id','Persistence uncertainty','individual','sending',false,'fe600000-0000-4000-8000-000000000001');

insert into public.communication_recipients(id,tenant_id,school_id,message_id,destination,delivery_status)
values
  ('fe620000-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','fe610000-0000-4000-8000-000000000001','+264810000001','queued'),
  ('fe620000-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','fe610000-0000-4000-8000-000000000002','+264810000002','queued');

insert into public.communication_delivery_jobs(
  id,tenant_id,school_id,message_id,recipient_id,channel,provider_key,status,attempt_count,locked_at,last_attempt_at
) values
  ('fe630000-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','fe610000-0000-4000-8000-000000000001','fe620000-0000-4000-8000-000000000001','sms','mock_sms','processing',1,now()-interval '30 minutes',now()-interval '30 minutes'),
  ('fe630000-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','fe610000-0000-4000-8000-000000000002','fe620000-0000-4000-8000-000000000002','sms','mock_sms','processing',1,now(),now());

insert into public.communication_delivery_attempts(
  tenant_id,school_id,delivery_job_id,attempt_number,provider_key,outcome,started_at
) values
  ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','fe630000-0000-4000-8000-000000000001',1,'mock_sms','processing',now()-interval '30 minutes'),
  ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','fe630000-0000-4000-8000-000000000002',1,'mock_sms','processing',now());

select is(public.recover_stale_communication_delivery_jobs(15,5,10),1,'stale processing job is recovered exactly once');
select is((select status from public.communication_delivery_jobs where id='fe630000-0000-4000-8000-000000000001'),'uncertain','stale job remains visible as uncertain');
select is((select outcome from public.communication_delivery_attempts where delivery_job_id='fe630000-0000-4000-8000-000000000001'),'uncertain','stale attempt records unknown outcome');
select is((select delivery_status from public.communication_recipients where id='fe620000-0000-4000-8000-000000000001'),'queued','unknown delivery is not presented as submitted');
select is((select count(*)::integer from public.communication_delivery_jobs where status in ('pending','retry')) ,0,'uncertain recovery does not create an automatic retry');
select is(public.recover_stale_communication_delivery_jobs(15,5,10),0,'recovery is idempotent after the stale job is quarantined');
select is(public.fence_communication_delivery_submission('fe630000-0000-4000-8000-000000000001',null),false,'null pre-send attempt fence fails closed');
select is(public.fence_communication_delivery_submission('fe630000-0000-4000-8000-000000000002',2),false,'wrong pre-send attempt fence fails closed');
select is(public.fence_communication_delivery_submission('fe630000-0000-4000-8000-000000000002',1),true,'current pre-send attempt fence refreshes the lease');

select ok(public.mark_communication_delivery_uncertain('fe630000-0000-4000-8000-000000000002',1,'mock_sms','provider-known-1','completion persistence timed out'),'known provider id is recorded as uncertainty evidence');
select is((select status from public.communication_delivery_jobs where id='fe630000-0000-4000-8000-000000000002'),'uncertain','known-id job remains reconciliation-visible');
select is((select provider_message_id from public.communication_delivery_attempts where delivery_job_id='fe630000-0000-4000-8000-000000000002'),'provider-known-1','attempt preserves known provider message id');
select is((select provider_message_id from public.communication_recipients where id='fe620000-0000-4000-8000-000000000002'),'provider-known-1','recipient preserves known provider message id');
select is((select delivery_status from public.communication_recipients where id='fe620000-0000-4000-8000-000000000002'),'submitted','known provider id marks submission without claiming delivery');
select is((select delivered_at from public.communication_recipients where id='fe620000-0000-4000-8000-000000000002'),null::timestamptz,'known provider id does not fabricate delivery');

select ok(public.record_communication_delivery_acceptance('fe630000-0000-4000-8000-000000000002',1,'mock_sms','provider-known-1'),'same-attempt late acceptance is preserved without resending');
select is((select status from public.communication_delivery_jobs where id='fe630000-0000-4000-8000-000000000002'),'completed','late acceptance completes the recovered job');
select is((select outcome from public.communication_delivery_attempts where delivery_job_id='fe630000-0000-4000-8000-000000000002'),'accepted','late acceptance records accepted attempt outcome');
select ok(public.record_communication_delivery_acceptance('fe630000-0000-4000-8000-000000000002',1,'mock_sms','provider-known-1'),'late acceptance replay is idempotent');
select throws_ok(
  $$select public.record_communication_delivery_acceptance('fe630000-0000-4000-8000-000000000002',1,'mock_sms','different-provider-id')$$,
  null,
  'Mismatching provider acceptance identifier',
  'late evidence cannot overwrite a known provider id'
);

select throws_ok(
  $$select public.mark_communication_delivery_uncertain('fe630000-0000-4000-8000-000000000002',2,'mock_sms',null,'stale worker')$$,
  null,
  'Communication delivery attempt fence mismatch',
  'stale worker cannot overwrite a different attempt'
);

select throws_ok(
  $$select public.mark_communication_delivery_uncertain('fe630000-0000-4000-8000-000000000002',null,'mock_sms',null,'missing fence')$$,
  null,
  'Communication delivery attempt fence mismatch',
  'null attempt fence cannot bypass authorization'
);

select ok(public.record_communication_delivery_receipt('mock_sms','provider-known-1','delivered','durable-recovery-event') is not null,'known-id uncertainty is reconciled by authenticated receipt');
select is((select status from public.communication_delivery_jobs where id='fe630000-0000-4000-8000-000000000002'),'completed','receipt resolves the outbox job');
select is((select delivery_status from public.communication_recipients where id='fe620000-0000-4000-8000-000000000002'),'delivered','receipt confirms delivery');
select is((select outcome from public.communication_delivery_attempts where delivery_job_id='fe630000-0000-4000-8000-000000000002'),'accepted','attempt retains acceptance semantics');
select is(public.record_communication_delivery_receipt('mock_sms','provider-known-1','delivered','durable-recovery-event'),(select id from public.communication_delivery_receipts where provider_key='mock_sms' and provider_event_id='durable-recovery-event'),'replayed receipt remains idempotent');
select is((select count(*)::integer from public.communication_delivery_receipts where delivery_job_id='fe630000-0000-4000-8000-000000000002'),1,'no duplicate receipt');
select throws_ok($$select public.record_communication_delivery_receipt('mock_sms','unknown-id','delivered','unmatched-event')$$,null,'Matching submitted delivery job not found','unknown identifiers cannot guess a job');
select is((select status from public.communication_delivery_jobs where id='fe630000-0000-4000-8000-000000000001'),'uncertain','unmatched uncertain job remains quarantined');


-- A late acceptance cannot conceal a sibling's terminal failure.
insert into public.communication_recipients(id,tenant_id,school_id,message_id,destination,delivery_status)
values ('fe620000-0000-4000-8000-000000000003','11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','fe610000-0000-4000-8000-000000000001','+264810000003','failed');
insert into public.communication_delivery_jobs(id,tenant_id,school_id,message_id,recipient_id,channel,provider_key,status,attempt_count)
values ('fe630000-0000-4000-8000-000000000003','11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','fe610000-0000-4000-8000-000000000001','fe620000-0000-4000-8000-000000000003','sms','mock_sms','dead',5);
select ok(public.record_communication_delivery_acceptance('fe630000-0000-4000-8000-000000000001',1,'mock_sms','late-stale-id'),'recovered unknown attempt accepts late provider evidence');
select is((select status from public.communication_messages where id='fe610000-0000-4000-8000-000000000001'),'partially_sent','late acceptance preserves dead sibling failure');
select is((select delivery_status from public.communication_recipients where id='fe620000-0000-4000-8000-000000000003'),'failed','late acceptance does not change failed sibling');
select ok(public.record_communication_delivery_acceptance('fe630000-0000-4000-8000-000000000002',1,'mock_sms','provider-known-1'),'acceptance replay after terminal receipt is idempotent');
select is((select delivery_status from public.communication_recipients where id='fe620000-0000-4000-8000-000000000002'),'delivered','late replay preserves delivered status');

select * from finish();
rollback;
