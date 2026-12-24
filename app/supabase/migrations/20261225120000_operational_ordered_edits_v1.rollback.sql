begin;

drop function if exists public.apply_operational_edits_v1(uuid,bigint,jsonb,boolean,boolean);
drop function if exists public.validate_operational_allocation_v1(jsonb,text[]);
drop function if exists public.merge_operational_allocation_v1(text,jsonb,jsonb,jsonb);
notify pgrst, 'reload schema';

commit;
