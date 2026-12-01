-- Academic structure imports may contain numeric grade codes (10), while the
-- setup workflow stores the canonical prefixed form (G10). Compatibility is
-- limited to rollover identity matching; historical grade rows are unchanged.

create or replace function app_private.grade_code_key(p_code text)
returns text language sql immutable
as $$ select regexp_replace(upper(btrim(coalesce(p_code, ''))), '^G([0-9]+)$', '\1'); $$;

revoke all on function app_private.grade_code_key(text) from public, anon, authenticated;

create or replace function public.get_academic_rollover_readiness(p_school_id uuid, p_academic_year integer)
returns table(source_grade_id uuid, source_grade_code text, source_grade_name text, next_academic_year integer,
  next_year_configured boolean, next_grade_count integer, next_register_class_count integer,
  active_rule_set_id uuid, active_rule_set_key text, active_rule_set_version text, ready boolean, blockers jsonb)
language plpgsql stable security definer set search_path = pg_catalog, public, app_private
as $rollover_readiness$
declare v_next_year integer := p_academic_year + 1;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_school_id is null or p_academic_year is null then raise exception 'School and academic year are required'; end if;
  if not app_private.has_school_local_role(p_school_id, array['school_admin','principal','deputy_principal']) then raise exception 'Permission denied'; end if;
  return query
  with source_grades as (
    select g.id, g.grade_code, g.display_name from public.grades g
    where g.school_id = p_school_id and g.academic_year = p_academic_year
  ), next_matches as (
    select sg.id, count(distinct ng.id)::integer grade_count, count(distinct rc.id)::integer class_count
    from source_grades sg
    left join public.grades ng on ng.school_id=p_school_id and ng.academic_year=v_next_year
      and app_private.grade_code_key(ng.grade_code)=app_private.grade_code_key(sg.grade_code)
    left join public.register_classes rc on rc.school_id=p_school_id and rc.academic_year=v_next_year and rc.grade_id=ng.id
    group by sg.id
  ), active_rules as (
    select distinct on (prs.grade_id) prs.grade_id, prs.id, prs.rule_set_key, prs.version
    from public.promotion_rule_sets prs where prs.school_id=p_school_id and prs.academic_year=p_academic_year and prs.status='active'
    order by prs.grade_id, prs.updated_at desc, prs.id
  )
  select sg.id, sg.grade_code, sg.display_name, v_next_year,
    exists(select 1 from public.academic_years ay where ay.school_id=p_school_id and ay.year=v_next_year),
    nm.grade_count, nm.class_count, ar.id, ar.rule_set_key, ar.version,
    (exists(select 1 from public.academic_years ay where ay.school_id=p_school_id and ay.year=v_next_year)
      and nm.grade_count=1 and nm.class_count>0 and ar.id is not null),
    jsonb_path_query_array(jsonb_build_array(
      case when not exists(select 1 from public.academic_years ay where ay.school_id=p_school_id and ay.year=v_next_year) then jsonb_build_object('code','missing_next_academic_year','configuration_kind','academic_year','configuration_year',v_next_year) end,
      case when nm.grade_count=0 then jsonb_build_object('code','missing_next_grade','configuration_kind','grade','configuration_year',v_next_year,'source_grade_id',sg.id) end,
      case when nm.grade_count>1 then jsonb_build_object('code','ambiguous_next_grade','configuration_kind','grade','configuration_year',v_next_year,'source_grade_id',sg.id) end,
      case when nm.grade_count=1 and nm.class_count=0 then jsonb_build_object('code','missing_next_register_class','configuration_kind','register_class','configuration_year',v_next_year,'source_grade_id',sg.id) end,
      case when ar.id is null then jsonb_build_object('code','missing_active_promotion_rule_set','configuration_kind','promotion_rule_set','configuration_year',p_academic_year,'source_grade_id',sg.id) end
    ), '$[*] ? (@ != null)')
  from source_grades sg join next_matches nm on nm.id=sg.id left join active_rules ar on ar.grade_id=sg.id order by sg.grade_code;
end;
$rollover_readiness$;

revoke all on function public.get_academic_rollover_readiness(uuid,integer) from public, anon;
grant execute on function public.get_academic_rollover_readiness(uuid,integer) to authenticated;

-- Latest effective internal implementation. The public wrapper from
-- 20260910032000 remains untouched and retains current-school authorization,
-- source-enrolment finality, and idempotent repeat-publication handling.
create or replace function public.publish_year_end_progression_internal(p_progression_id uuid, p_destination_register_class_id uuid default null, p_effective_on date default null)
returns uuid language plpgsql security definer set search_path=public,app_private
as $$
declare
  v_progression public.year_end_progressions%rowtype; v_source_enrolment public.enrolments%rowtype;
  v_source_grade public.grades%rowtype; v_destination_grade public.grades%rowtype;
  v_destination_class public.register_classes%rowtype; v_destination_year public.academic_years%rowtype;
  v_destination_enrolment_id uuid; v_publication_id uuid; v_effective_on date;
  v_destination_grade_code text; v_destination_grade_count integer;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select * into v_progression from public.year_end_progressions where id=p_progression_id for update;
  if not found then raise exception 'Progression decision not found'; end if;
  if not app_private.has_school_role(v_progression.school_id,array['school_admin','principal','deputy_principal']) and not app_private.has_platform_role(array['platform_admin']) then raise exception 'Permission denied'; end if;
  if v_progression.status<>'locked' then raise exception 'Only locked progression decisions can be published'; end if;
  if v_progression.outcome not in ('promoted','not_promoted','condoned','completed') then raise exception 'This progression outcome is completed through another governed workflow'; end if;
  select id into v_publication_id from public.year_end_progression_publications where progression_id=v_progression.id;
  if v_publication_id is not null then return v_publication_id; end if;
  select * into v_source_enrolment from public.enrolments where id=v_progression.enrolment_id for update;
  if not found or v_source_enrolment.learner_id<>v_progression.learner_id or v_source_enrolment.school_id<>v_progression.school_id or v_source_enrolment.academic_year<>v_progression.academic_year then raise exception 'Progression source enrolment does not match the locked decision'; end if;
  if v_source_enrolment.status<>'current' then raise exception 'Only a current source enrolment can be published into year-end rollover'; end if;
  select * into v_source_grade from public.grades where id=v_progression.source_grade_id;
  if not found or v_source_grade.school_id<>v_progression.school_id or v_source_grade.academic_year<>v_progression.academic_year then raise exception 'Progression source grade does not match the locked decision'; end if;
  v_effective_on:=coalesce(p_effective_on,make_date(v_progression.academic_year,12,31));
  if v_effective_on<v_source_enrolment.enrolled_from then raise exception 'Rollover effective date cannot be before the source enrolment'; end if;
  if v_progression.outcome='completed' then
    if p_destination_register_class_id is not null then raise exception 'Completed learners do not receive a destination class'; end if;
    update public.enrolments set status='completed',enrolled_to=coalesce(enrolled_to,v_effective_on),updated_at=now() where id=v_source_enrolment.id and status='current';
  else
    select * into v_destination_year from public.academic_years where school_id=v_progression.school_id and year=v_progression.academic_year+1;
    if not found then raise exception 'Configure the next academic year before publishing progression'; end if;
    v_destination_grade_code:=case when v_progression.outcome='not_promoted' then v_source_grade.grade_code else nullif(btrim(coalesce(v_progression.destination_grade_code,'')),'') end;
    if v_destination_grade_code is null then raise exception 'Approved progression does not identify a destination grade'; end if;
    select count(*)::integer into v_destination_grade_count from public.grades where school_id=v_progression.school_id and academic_year=v_progression.academic_year+1 and app_private.grade_code_key(grade_code)=app_private.grade_code_key(v_destination_grade_code);
    if v_destination_grade_count=0 then raise exception 'Destination grade is not configured for the next academic year'; end if;
    if v_destination_grade_count>1 then raise exception 'Destination grade code is ambiguous for the next academic year'; end if;
    select * into v_destination_grade from public.grades where school_id=v_progression.school_id and academic_year=v_progression.academic_year+1 and app_private.grade_code_key(grade_code)=app_private.grade_code_key(v_destination_grade_code);
    if p_destination_register_class_id is not null then
      select * into v_destination_class from public.register_classes where id=p_destination_register_class_id;
      if not found or v_destination_class.school_id<>v_progression.school_id or v_destination_class.academic_year<>v_progression.academic_year+1 or v_destination_class.grade_id<>v_destination_grade.id then raise exception 'Destination register class does not match the next-year grade'; end if;
    end if;
    if exists(select 1 from public.enrolments where school_id=v_progression.school_id and learner_id=v_progression.learner_id and academic_year=v_progression.academic_year+1) then raise exception 'Learner already has an enrolment for the destination academic year'; end if;
    insert into public.enrolments(tenant_id,school_id,learner_id,academic_year,grade_id,register_class_id,admission_number,enrolled_from,status)
      values(v_progression.tenant_id,v_progression.school_id,v_progression.learner_id,v_progression.academic_year+1,v_destination_grade.id,v_destination_class.id,v_source_enrolment.admission_number,coalesce(v_destination_year.starts_on,make_date(v_progression.academic_year+1,1,1)),'current') returning id into v_destination_enrolment_id;
    update public.enrolments set status='completed',enrolled_to=coalesce(enrolled_to,v_effective_on),updated_at=now() where id=v_source_enrolment.id and status='current';
  end if;
  insert into public.year_end_progression_publications(tenant_id,school_id,progression_id,learner_id,source_enrolment_id,source_academic_year,outcome,destination_academic_year,destination_grade_id,destination_register_class_id,destination_enrolment_id,effective_on,published_by_user_id,decision_snapshot)
    values(v_progression.tenant_id,v_progression.school_id,v_progression.id,v_progression.learner_id,v_progression.enrolment_id,v_progression.academic_year,v_progression.outcome,case when v_progression.outcome='completed' then null else v_progression.academic_year+1 end,v_destination_grade.id,v_destination_class.id,v_destination_enrolment_id,v_effective_on,auth.uid(),jsonb_build_object('progression_id',v_progression.id,'outcome',v_progression.outcome,'source_grade_id',v_progression.source_grade_id,'destination_grade_code',v_progression.destination_grade_code,'rule_set_key',v_progression.rule_set_key,'rule_set_version',v_progression.rule_set_version,'rationale',v_progression.rationale,'decided_by_user_id',v_progression.decided_by_user_id,'decided_at',v_progression.decided_at,'locked_at',v_progression.locked_at)) returning id into v_publication_id;
  insert into public.audit_events(tenant_id,school_id,actor_user_id,event_type,entity_type,entity_id,metadata)
    values(v_progression.tenant_id,v_progression.school_id,auth.uid(),'progression.published','year_end_progression_publication',v_publication_id,jsonb_build_object('progression_id',v_progression.id,'outcome',v_progression.outcome,'destination_enrolment_id',v_destination_enrolment_id,'destination_academic_year',case when v_progression.outcome='completed' then null else v_progression.academic_year+1 end));
  return v_publication_id;
end;
$$;

revoke all on function public.publish_year_end_progression_internal(uuid,uuid,date) from public, anon, authenticated;
comment on function app_private.grade_code_key(text) is 'Normalizes legacy numeric and prefixed grade codes for rollover matching only.';
