begin;

select plan(22);

insert into public.schools(id,tenant_id,name,emis_number,region,town) values
  ('fd100000-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','Rollover Compatibility A','FD-A','Erongo','Walvis Bay'),
  ('fd100000-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','Rollover Compatibility B','FD-B','Erongo','Swakopmund');

insert into auth.users(id,email,aud,role,created_at,updated_at) values
  ('fd000000-0000-4000-8000-000000000001','rollover-compat-a@example.test','authenticated','authenticated',now(),now()),
  ('fd000000-0000-4000-8000-000000000002','rollover-compat-b@example.test','authenticated','authenticated',now(),now()),
  ('fd000000-0000-4000-8000-000000000003','rollover-compat-platform@example.test','authenticated','authenticated',now(),now());

insert into public.school_memberships(tenant_id,school_id,user_id,role_key,active_from) values
  ('11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001','fd000000-0000-4000-8000-000000000001','school_admin',current_date),
  ('11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000002','fd000000-0000-4000-8000-000000000002','school_admin',current_date);
insert into public.platform_memberships(user_id,role_key,active_from)
values('fd000000-0000-4000-8000-000000000003','platform_admin',current_date);

insert into public.academic_years(id,tenant_id,school_id,year,status,starts_on,ends_on) values
  ('fd200000-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001',2026,'active','2026-01-01','2026-12-31'),
  ('fd200000-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001',2027,'setup','2027-01-01','2027-12-31');

insert into public.grades(id,tenant_id,school_id,academic_year,grade_code,display_name) values
  ('fd300000-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001',2026,'10','Legacy Grade 10'),
  ('fd300000-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001',2027,'G10','Prefixed Grade 10'),
  ('fd300000-0000-4000-8000-000000000003','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001',2027,'10','Duplicate legacy Grade 10'),
  ('fd300000-0000-4000-8000-000000000004','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001',2026,'G11','Prefixed Grade 11'),
  ('fd300000-0000-4000-8000-000000000005','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001',2027,'11','Legacy Grade 11');

insert into public.register_classes(id,tenant_id,school_id,grade_id,academic_year,class_code,display_name) values
  ('fd400000-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001','fd300000-0000-4000-8000-000000000002',2027,'10A','Grade 10 A');
insert into public.register_classes(id,tenant_id,school_id,grade_id,academic_year,class_code,display_name) values
  ('fd400000-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001','fd300000-0000-4000-8000-000000000005',2027,'11A','Grade 11 A');

insert into public.learners(id,tenant_id,first_names,surname) values
  ('fd500000-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','Compatibility','Learner'),
  ('fd500000-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','Stale','Learner'),
  ('fd500000-0000-4000-8000-000000000003','11111111-1111-4111-8111-111111111111','Reverse','Learner');
insert into public.enrolments(id,tenant_id,school_id,learner_id,academic_year,grade_id,register_class_id,enrolled_from,status) values
  ('fd600000-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001','fd500000-0000-4000-8000-000000000001',2026,'fd300000-0000-4000-8000-000000000001',null,'2026-01-01','current'),
  ('fd600000-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001','fd500000-0000-4000-8000-000000000002',2026,'fd300000-0000-4000-8000-000000000001',null,'2026-01-01','completed'),
  ('fd600000-0000-4000-8000-000000000003','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001','fd500000-0000-4000-8000-000000000003',2026,'fd300000-0000-4000-8000-000000000004',null,'2026-01-01','current');

insert into public.year_end_progressions(id,tenant_id,school_id,learner_id,enrolment_id,academic_year,source_grade_id,outcome,rule_set_key,rule_set_version,rationale,status,decided_by_user_id,decided_at,locked_at) values
  ('fd700000-0000-4000-8000-000000000001','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001','fd500000-0000-4000-8000-000000000001','fd600000-0000-4000-8000-000000000001',2026,'fd300000-0000-4000-8000-000000000001','not_promoted','compat','1','{}'::jsonb,'locked','fd000000-0000-4000-8000-000000000001',now(),now()),
  ('fd700000-0000-4000-8000-000000000002','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001','fd500000-0000-4000-8000-000000000002','fd600000-0000-4000-8000-000000000002',2026,'fd300000-0000-4000-8000-000000000001','not_promoted','compat','1','{}'::jsonb,'locked','fd000000-0000-4000-8000-000000000001',now(),now()),
  ('fd700000-0000-4000-8000-000000000003','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001','fd500000-0000-4000-8000-000000000003','fd600000-0000-4000-8000-000000000003',2026,'fd300000-0000-4000-8000-000000000004','not_promoted','compat','1','{}'::jsonb,'locked','fd000000-0000-4000-8000-000000000001',now(),now());

select set_config('request.jwt.claim.role','authenticated',true);
select set_config('request.jwt.claim.sub','fd000000-0000-4000-8000-000000000001',true);
select ok(not has_function_privilege('authenticated','public.publish_year_end_progression_internal(uuid,uuid,date)','EXECUTE'),'authenticated clients cannot bypass the protected publication wrapper');
select ok(has_function_privilege('authenticated','public.publish_year_end_progression(uuid,uuid,date)','EXECUTE'),'authenticated clients can execute only the governed publication wrapper');

select is(app_private.grade_code_key('G10'),'10','prefixed grade code normalizes to the legacy numeric identity');
select is((select next_grade_count from public.get_academic_rollover_readiness('fd100000-0000-4000-8000-000000000001',2026) where source_grade_id='fd300000-0000-4000-8000-000000000001'),2,'readiness sees both numeric and prefixed matches');
select ok((select blockers @> '[{"code":"ambiguous_next_grade"}]'::jsonb from public.get_academic_rollover_readiness('fd100000-0000-4000-8000-000000000001',2026) where source_grade_id='fd300000-0000-4000-8000-000000000001'),'readiness reports ambiguous normalized matches');
select throws_ok($$select public.publish_year_end_progression('fd700000-0000-4000-8000-000000000001','fd400000-0000-4000-8000-000000000001','2026-12-31')$$,'Destination grade code is ambiguous for the next academic year','publication rejects ambiguous normalized destination grades');
select is((select count(*)::integer from public.year_end_progression_publications where progression_id='fd700000-0000-4000-8000-000000000001'),0,'ambiguous publication creates no receipt');
select is((select status from public.enrolments where id='fd600000-0000-4000-8000-000000000001'),'current','ambiguous publication leaves the source current');

delete from public.grades where id='fd300000-0000-4000-8000-000000000003';
insert into public.register_classes(id,tenant_id,school_id,grade_id,academic_year,class_code,display_name) values
  ('fd400000-0000-4000-8000-000000000003','11111111-1111-4111-8111-111111111111','fd100000-0000-4000-8000-000000000001','fd300000-0000-4000-8000-000000000002',2027,'10B','Grade 10 B');
select is((select next_grade_count from public.get_academic_rollover_readiness('fd100000-0000-4000-8000-000000000001',2026) where source_grade_id='fd300000-0000-4000-8000-000000000001'),1,'multiple classes do not multiply the matching grade count');
select is((select next_register_class_count from public.get_academic_rollover_readiness('fd100000-0000-4000-8000-000000000001',2026) where source_grade_id='fd300000-0000-4000-8000-000000000001'),2,'both destination register classes are counted');
select ok((select not (blockers @> '[{"code":"ambiguous_next_grade"}]'::jsonb) from public.get_academic_rollover_readiness('fd100000-0000-4000-8000-000000000001',2026) where source_grade_id='fd300000-0000-4000-8000-000000000001'),'one matching grade with two classes is not ambiguous');

select lives_ok($$select public.publish_year_end_progression('fd700000-0000-4000-8000-000000000001','fd400000-0000-4000-8000-000000000001','2026-12-31')$$,'legacy numeric source publishes into the prefixed next-year grade');
select is((select count(*)::integer from public.year_end_progression_publications where progression_id='fd700000-0000-4000-8000-000000000001'),1,'compatible publication records one receipt');
select is((select destination_grade_id from public.year_end_progression_publications where progression_id='fd700000-0000-4000-8000-000000000001'),'fd300000-0000-4000-8000-000000000002'::uuid,'publication selects the prefixed destination identity');
select is((select count(*)::integer from public.audit_events where event_type='progression.published' and metadata->>'progression_id'='fd700000-0000-4000-8000-000000000001'),1,'compatible publication is audited once');
select is((select public.publish_year_end_progression('fd700000-0000-4000-8000-000000000001','fd400000-0000-4000-8000-000000000001','2026-12-31')),(select id from public.year_end_progression_publications where progression_id='fd700000-0000-4000-8000-000000000001'),'publication remains idempotent');
select lives_ok($$select public.publish_year_end_progression('fd700000-0000-4000-8000-000000000003','fd400000-0000-4000-8000-000000000002','2026-12-31')$$,'prefixed source publishes into the legacy numeric next-year grade');
select is((select destination_grade_id from public.year_end_progression_publications where progression_id='fd700000-0000-4000-8000-000000000003'),'fd300000-0000-4000-8000-000000000005'::uuid,'reverse compatibility selects the numeric destination identity');

select set_config('request.jwt.claim.sub','fd000000-0000-4000-8000-000000000002',true);
select throws_ok($$select public.publish_year_end_progression('fd700000-0000-4000-8000-000000000001','fd400000-0000-4000-8000-000000000001','2026-12-31')$$,'Permission denied','another school cannot publish the progression');
select set_config('request.jwt.claim.sub','fd000000-0000-4000-8000-000000000003',true);
select throws_ok($$select public.publish_year_end_progression('fd700000-0000-4000-8000-000000000001','fd400000-0000-4000-8000-000000000001','2026-12-31')$$,'Permission denied','platform-only authority cannot publish the progression');
select set_config('request.jwt.claim.sub','fd000000-0000-4000-8000-000000000001',true);
select throws_ok($$select public.publish_year_end_progression('fd700000-0000-4000-8000-000000000002',null,'2026-12-31')$$,'Only a current source enrolment can be published into year-end rollover','non-current source enrolment is rejected');
select is((select count(*)::integer from public.year_end_progression_publications where progression_id='fd700000-0000-4000-8000-000000000002'),0,'non-current rejection creates no receipt');

select * from finish();
rollback;
