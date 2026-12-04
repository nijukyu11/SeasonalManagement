begin;
set local lock_timeout = '15s';

grant truncate, references, trigger, maintain on
  public.operational_checkin_layouts,
  public.operational_checkin_layout_groups,
  public.operational_checkin_layout_members
to authenticated;

commit;
