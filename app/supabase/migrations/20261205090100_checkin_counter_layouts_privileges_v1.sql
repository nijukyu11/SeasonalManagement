-- Supabase default ACL grants every table privilege to authenticated on new
-- public tables. The layout tables only need the four DML privileges granted in
-- 20261205090000; TRUNCATE in particular would bypass their RLS policies.
begin;
set local lock_timeout = '15s';

revoke truncate, references, trigger, maintain on
  public.operational_checkin_layouts,
  public.operational_checkin_layout_groups,
  public.operational_checkin_layout_members
from authenticated;

commit;
