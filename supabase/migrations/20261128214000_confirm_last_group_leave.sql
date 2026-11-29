BEGIN;

-- Keep the existing workspace implementation and its invoker privileges in the private schema.
-- The public entry point also protects older clients that still use the original 'leave' operation.
ALTER FUNCTION public.member_workspace(uuid,text,jsonb) SET SCHEMA member_work;

CREATE FUNCTION public.member_workspace(p_actor uuid, p_op text, p_data jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,member_work AS $$
DECLARE
  group_id uuid;
BEGIN
  IF p_op IN ('leave','leaveGroup','leaveAndDeleteGroup') THEN
    group_id := (p_data->>'threadId')::uuid;
    IF NOT EXISTS (SELECT FROM public.profiles WHERE id=p_actor AND account_status='active') THEN
      RETURN refusal(403,'inactive member');
    END IF;
    -- The other membership operations and profile erasure acquire this same room lock.
    -- Read the current roster only after taking it; keep it through the actual removal.
    PERFORM id FROM rooms WHERE id=group_id FOR UPDATE;
    IF NOT EXISTS (SELECT FROM members WHERE room_id=group_id AND user_id=p_actor AND status='active') THEN
      RETURN refusal(404,'conversation unavailable');
    END IF;
    IF NOT EXISTS (SELECT FROM rooms WHERE id=group_id AND kind='group') THEN
      RETURN refusal(400,'group required');
    END IF;
    IF p_op<>'leaveAndDeleteGroup' AND NOT EXISTS (
      SELECT FROM members WHERE room_id=group_id AND status='active' AND user_id<>p_actor
    ) THEN
      RETURN refusal(409,'last_member_confirmation_required');
    END IF;
    RETURN member_work.member_workspace(p_actor,'leave',jsonb_build_object('threadId',group_id));
  END IF;
  RETURN member_work.member_workspace(p_actor,p_op,p_data);
END $$;

REVOKE ALL ON FUNCTION public.member_workspace(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.member_workspace(uuid,text,jsonb) TO service_role;

COMMIT;
