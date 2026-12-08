-- A login's phone number must not change while "Confirm phone" is off: with no
-- code to prove the new number, a signed-in user could take someone else's, and
-- F2M uses the login's number to link a person to their records.
--
-- Run in Dashboard → SQL Editor. Safe to run more than once.
--
-- It stops dashboard edits too. To move a real user to a new number, drop the
-- trigger, make the change, then run this file again.
-- Once SMS works and "Confirm phone" is on, drop it:
--   drop trigger f2m_no_phone_change on auth.users;

create or replace function public.f2m_refuse_phone_change()
returns trigger
language plpgsql
as $$
begin
  if coalesce(new.phone, '') is distinct from coalesce(old.phone, '') then
    raise exception 'The phone number of an F2M login cannot be changed';
  end if;
  -- A pending change waiting for a code is refused as well.
  if coalesce(new.phone_change, '') <> '' then
    raise exception 'The phone number of an F2M login cannot be changed';
  end if;
  return new;
end;
$$;

drop trigger if exists f2m_no_phone_change on auth.users;
create trigger f2m_no_phone_change
  before update of phone, phone_change on auth.users
  for each row execute function public.f2m_refuse_phone_change();
