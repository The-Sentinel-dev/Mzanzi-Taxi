-- Mzanzi Taxi demo database.
-- Run this file in the Supabase SQL Editor. It uses no paid services or
-- payment provider: every wallet entry is a demo-credit ledger entry.

-- User profiles are created by the auth.users trigger below. Wallet balances
-- are changed only by the SECURITY DEFINER functions in this file.
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  role text not null check (role in ('client', 'driver', 'taxi_boss')),
  name text not null check (char_length(btrim(name)) between 1 and 100),
  boss_id uuid references public.profiles (id) on delete set null,
  boss_code text unique,
  cut_type text not null default 'percentage'
    check (cut_type in ('percentage', 'fixed')),
  cut_value numeric(10, 2) not null default 0 check (cut_value >= 0),
  balance numeric(10, 2) not null default 0 check (balance >= 0),
  created_at timestamptz not null default now(),
  constraint profiles_boss_cut_limit
    check (cut_type <> 'percentage' or cut_value <= 100),
  constraint profiles_boss_code_role
    check (
      (role = 'taxi_boss' and boss_code is not null)
      or (role <> 'taxi_boss' and boss_code is null)
    ),
  constraint profiles_boss_role
    check (boss_id is null or role = 'driver')
);

create table if not exists public.routes (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  base_price numeric(10, 2) not null check (base_price >= 0),
  path jsonb not null check (jsonb_typeof(path) = 'array'),
  created_at timestamptz not null default now()
);

-- A taxi boss sets prices for linked drivers. A driver without a boss owns
-- their own prices. If no owner-specific price exists, the route base price
-- is used as the demo fallback.
create table if not exists public.route_prices (
  owner_id uuid not null references public.profiles (id) on delete cascade,
  route_id uuid not null references public.routes (id) on delete cascade,
  price numeric(10, 2) not null check (price >= 0),
  updated_at timestamptz not null default now(),
  primary key (owner_id, route_id)
);

-- Option names are saved with a request; the accepting driver's owner price
-- is looked up at acceptance, so a client cannot submit a self-chosen price.
create table if not exists public.price_options (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  extra_price numeric(10, 2) not null check (extra_price >= 0),
  created_at timestamptz not null default now(),
  unique (owner_id, name)
);

-- Only one latest-position row is kept per driver. Speed is stored in m/s
-- (the boss screen can display km/h by multiplying it by 3.6).
create table if not exists public.locations (
  driver_id uuid primary key references public.profiles (id) on delete cascade,
  lat double precision,
  lng double precision,
  speed double precision,
  heading double precision,
  is_online boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint locations_coordinate_pair check (
    (lat is null and lng is null)
    or (lat between -90 and 90 and lng between -180 and 180)
  ),
  constraint locations_speed_nonnegative check (speed is null or speed >= 0),
  constraint locations_heading_range check (
    heading is null or heading between 0 and 360
  )
);

-- Each ride is one passenger/seat. Keep the requested option names, then
-- lock the final fare and cut when a driver accepts the request.
create table if not exists public.rides (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.profiles (id),
  driver_id uuid references public.profiles (id),
  route_id uuid not null references public.routes (id),
  selected_options jsonb not null default '[]'::jsonb
    check (jsonb_typeof(selected_options) = 'array'),
  pickup_lat double precision not null check (pickup_lat between -90 and 90),
  pickup_lng double precision not null check (pickup_lng between -180 and 180),
  fare numeric(10, 2) check (fare is null or fare >= 0),
  cut_amount numeric(10, 2) check (cut_amount is null or cut_amount >= 0),
  driver_pay numeric(10, 2) check (driver_pay is null or driver_pay >= 0),
  status text not null default 'requested'
    check (status in ('requested', 'accepted', 'picked_up', 'completed', 'cancelled')),
  requested_at timestamptz not null default now(),
  accepted_at timestamptz,
  picked_up_at timestamptz,
  completed_at timestamptz,
  cancelled_at timestamptz
);

create table if not exists public.transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id),
  amount numeric(10, 2) not null,
  type text not null check (
    type in ('test_credit', 'ride_payment', 'driver_earning', 'boss_earning')
  ),
  ride_id uuid references public.rides (id),
  created_at timestamptz not null default now()
);

create index if not exists rides_open_requests_idx
  on public.rides (status, requested_at)
  where status = 'requested' and driver_id is null;
create index if not exists rides_driver_active_idx
  on public.rides (driver_id, status)
  where status in ('accepted', 'picked_up');
create index if not exists rides_client_history_idx
  on public.rides (client_id, requested_at desc);
create index if not exists transactions_user_history_idx
  on public.transactions (user_id, created_at desc);

-- Replace these illustrative routes and prices with real route paths and
-- prices agreed with the taxi association before using the demo with them.
insert into public.routes (name, base_price, path)
values
  (
    'Town Centre Loop',
    20.00,
    '[{"lat":-22.3500,"lng":30.0400},{"lat":-22.3450,"lng":30.0550},{"lat":-22.3600,"lng":30.0650}]'::jsonb
  ),
  (
    'Clinic and Market Route',
    25.00,
    '[{"lat":-22.3500,"lng":30.0400},{"lat":-22.3650,"lng":30.0300},{"lat":-22.3750,"lng":30.0450}]'::jsonb
  )
on conflict (name) do nothing;

-- Small security-definer helpers let RLS check roles and relationships
-- without recursively querying the profiles table through its own policies.
create or replace function public.current_profile_role()
returns text
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
  select p.role
  from public.profiles as p
  where p.id = auth.uid()
$function$;

create or replace function public.is_taxi_boss()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
  select coalesce(public.current_profile_role() = 'taxi_boss', false)
$function$;

create or replace function public.is_driver()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
  select coalesce(public.current_profile_role() = 'driver', false)
$function$;

create or replace function public.is_client()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
  select coalesce(public.current_profile_role() = 'client', false)
$function$;

create or replace function public.is_boss_of(p_driver_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
  select exists (
    select 1
    from public.profiles as driver
    join public.profiles as boss on boss.id = driver.boss_id
    where driver.id = p_driver_id
      and driver.role = 'driver'
      and boss.id = auth.uid()
      and boss.role = 'taxi_boss'
  )
$function$;

-- A position older than 60 seconds is treated as offline everywhere.
create or replace function public.is_online_driver(p_driver_id uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
  select exists (
    select 1
    from public.profiles as driver
    join public.locations as location on location.driver_id = driver.id
    where driver.id = p_driver_id
      and driver.role = 'driver'
      and location.is_online
      and location.updated_at > now() - interval '60 seconds'
  )
$function$;

-- The default and the client-side js/config.js MAX_SEATS must stay in sync.
create or replace function public.max_taxi_seats()
returns integer
language sql
immutable
set search_path = pg_catalog, public, pg_temp
as $function$
  select 4
$function$;

create or replace function public.distance_m(
  p_lat_1 double precision,
  p_lng_1 double precision,
  p_lat_2 double precision,
  p_lng_2 double precision
)
returns double precision
language sql
immutable
strict
set search_path = pg_catalog, public, pg_temp
as $function$
  select 6371000.0 * 2.0 * asin(
    sqrt(
      power(sin(radians(p_lat_2 - p_lat_1) / 2.0), 2)
      + cos(radians(p_lat_1)) * cos(radians(p_lat_2))
      * power(sin(radians(p_lng_2 - p_lng_1) / 2.0), 2)
    )
  )
$function$;

-- The signup form puts only role, name, and (for drivers) an optional boss
-- code in auth user metadata. Boss codes are generated server-side.
create or replace function public.create_profile_for_new_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_role text;
  v_name text;
  v_boss_code text;
  v_boss_id uuid;
begin
  v_role := new.raw_user_meta_data ->> 'role';
  v_name := nullif(btrim(new.raw_user_meta_data ->> 'name'), '');

  if v_role is null or v_role not in ('client', 'driver', 'taxi_boss') then
    raise exception 'Choose client, driver, or taxi boss when signing up.';
  end if;
  if v_name is null or char_length(v_name) > 100 then
    raise exception 'Enter a name between 1 and 100 characters.';
  end if;

  if v_role = 'taxi_boss' then
    loop
      v_boss_code := substr(replace(upper(gen_random_uuid()::text), '-', ''), 1, 6);
      exit when not exists (
        select 1 from public.profiles as existing
        where existing.boss_code = v_boss_code
      );
    end loop;
  elsif v_role = 'driver' then
    if nullif(btrim(new.raw_user_meta_data ->> 'boss_code'), '') is not null then
      select boss.id
      into v_boss_id
      from public.profiles as boss
      where boss.role = 'taxi_boss'
        and boss.boss_code = upper(btrim(new.raw_user_meta_data ->> 'boss_code'));

      if v_boss_id is null then
        raise exception 'That taxi boss code was not found. Check the code and try again.';
      end if;
    end if;
  end if;

  insert into public.profiles (id, role, name, boss_id, boss_code)
  values (
    new.id,
    v_role,
    v_name,
    v_boss_id,
    v_boss_code
  );
  return new;
end
$function$;

drop trigger if exists on_auth_user_created_profile on auth.users;
create trigger on_auth_user_created_profile
  after insert on auth.users
  for each row execute function public.create_profile_for_new_user();

-- Save a new client request at the client's current pickup location. Option
-- prices are intentionally not trusted or accepted from the browser.
create or replace function public.request_ride(
  p_route_id uuid,
  p_selected_options text[],
  p_pickup_lat double precision,
  p_pickup_lng double precision
)
returns public.rides
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_options text[];
  v_ride public.rides%rowtype;
begin
  if not public.is_client() then
    raise exception 'Only a client account can request a ride.';
  end if;
  if p_pickup_lat is null or p_pickup_lat not between -90 and 90
    or p_pickup_lng is null or p_pickup_lng not between -180 and 180 then
    raise exception 'A valid pickup location is required.';
  end if;
  if not exists (select 1 from public.routes where id = p_route_id) then
    raise exception 'Choose a valid taxi route.';
  end if;
  if exists (
    select 1
    from unnest(coalesce(p_selected_options, array[]::text[]))
      as requested_option(option_name)
    where requested_option.option_name is null
      or char_length(btrim(requested_option.option_name)) = 0
      or char_length(btrim(requested_option.option_name)) > 60
  ) then
    raise exception 'Ride extras must have a name between 1 and 60 characters.';
  end if;

  select coalesce(array_agg(options.option_name order by options.option_name), array[]::text[])
  into v_options
  from (
    select distinct btrim(requested_option.option_name) as option_name
    from unnest(coalesce(p_selected_options, array[]::text[]))
      as requested_option(option_name)
  ) as options;

  insert into public.rides (
    client_id,
    route_id,
    selected_options,
    pickup_lat,
    pickup_lng
  )
  values (
    auth.uid(),
    p_route_id,
    to_jsonb(v_options),
    p_pickup_lat,
    p_pickup_lng
  )
  returning * into v_ride;

  return v_ride;
end
$function$;

-- A client may cancel a request until the driver marks the passenger picked up.
create or replace function public.cancel_ride(p_ride_id uuid)
returns public.rides
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_ride public.rides%rowtype;
begin
  select * into v_ride
  from public.rides as ride
  where ride.id = p_ride_id
  for update;

  if not found or v_ride.client_id <> auth.uid() then
    raise exception 'That ride request was not found.';
  end if;
  if v_ride.status not in ('requested', 'accepted') then
    raise exception 'A ride can only be cancelled before pickup.';
  end if;

  update public.rides
  set status = 'cancelled',
      cancelled_at = now()
  where id = p_ride_id
  returning * into v_ride;

  return v_ride;
end
$function$;

-- Lock both the driver and request rows so the last seat cannot be accepted
-- twice and two drivers cannot accept the same request.
create or replace function public.accept_ride(p_ride_id uuid)
returns public.rides
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_driver public.profiles%rowtype;
  v_ride public.rides%rowtype;
  v_owner_id uuid;
  v_base_price numeric(10, 2);
  v_extra_price numeric(10, 2);
  v_option_count integer;
  v_matched_option_count integer;
  v_fare numeric(10, 2);
  v_cut_type text;
  v_cut_value numeric(10, 2);
  v_cut numeric(10, 2);
  v_active_seats integer;
begin
  select * into v_driver
  from public.profiles as driver
  where driver.id = auth.uid()
    and driver.role = 'driver'
  for update;

  if not found then
    raise exception 'Only a driver account can accept a ride.';
  end if;
  if not public.is_online_driver(auth.uid()) then
    raise exception 'Go online and share a fresh location before accepting rides.';
  end if;

  select * into v_ride
  from public.rides as ride
  where ride.id = p_ride_id
  for update;

  if not found or v_ride.status <> 'requested' or v_ride.driver_id is not null then
    raise exception 'This request is no longer available.';
  end if;

  select count(*) into v_active_seats
  from public.rides as active_ride
  where active_ride.driver_id = auth.uid()
    and active_ride.status in ('accepted', 'picked_up');

  if v_active_seats >= public.max_taxi_seats() then
    raise exception 'Your taxi is at its maximum of % passengers.', public.max_taxi_seats();
  end if;

  v_owner_id := coalesce(v_driver.boss_id, v_driver.id);

  select coalesce(route_price.price, route.base_price)
  into v_base_price
  from public.routes as route
  left join public.route_prices as route_price
    on route_price.route_id = route.id
   and route_price.owner_id = v_owner_id
  where route.id = v_ride.route_id;

  select count(*) into v_option_count
  from jsonb_array_elements_text(v_ride.selected_options);

  select count(option.id), coalesce(sum(option.extra_price), 0)
  into v_matched_option_count, v_extra_price
  from jsonb_array_elements_text(v_ride.selected_options)
    as requested_option(option_name)
  left join public.price_options as option
    on option.owner_id = v_owner_id
   and option.name = requested_option.option_name;

  if v_matched_option_count <> v_option_count then
    raise exception 'This driver does not offer one or more selected extras.';
  end if;

  v_fare := (v_base_price + v_extra_price)::numeric(10, 2);

  if v_driver.boss_id is null then
    v_cut := 0;
  else
    select boss.cut_type, boss.cut_value
    into v_cut_type, v_cut_value
    from public.profiles as boss
    where boss.id = v_driver.boss_id
      and boss.role = 'taxi_boss';

    if v_cut_type = 'percentage' then
      v_cut := round(v_fare * v_cut_value / 100, 2);
    else
      v_cut := least(v_cut_value, v_fare);
    end if;
  end if;

  update public.rides
  set driver_id = auth.uid(),
      fare = v_fare,
      cut_amount = v_cut,
      driver_pay = v_fare - v_cut,
      status = 'accepted',
      accepted_at = now()
  where id = p_ride_id
  returning * into v_ride;

  return v_ride;
end
$function$;

-- Update a client's pickup only while their request is active and only after
-- they have moved more than 30 metres from the saved pickup point.
create or replace function public.update_pickup(
  p_ride_id uuid,
  p_pickup_lat double precision,
  p_pickup_lng double precision
)
returns public.rides
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_ride public.rides%rowtype;
begin
  if p_pickup_lat is null or p_pickup_lat not between -90 and 90
    or p_pickup_lng is null or p_pickup_lng not between -180 and 180 then
    raise exception 'A valid pickup location is required.';
  end if;

  select * into v_ride
  from public.rides as ride
  where ride.id = p_ride_id
  for update;

  if not found or v_ride.client_id <> auth.uid() then
    raise exception 'That ride request was not found.';
  end if;
  if v_ride.status not in ('requested', 'accepted') then
    raise exception 'The pickup can no longer be changed.';
  end if;

  if public.distance_m(
    v_ride.pickup_lat, v_ride.pickup_lng, p_pickup_lat, p_pickup_lng
  ) > 30 then
    update public.rides
    set pickup_lat = p_pickup_lat,
        pickup_lng = p_pickup_lng
    where id = p_ride_id
    returning * into v_ride;
  end if;

  return v_ride;
end
$function$;

-- Ride transitions and all wallet movements happen in the same transaction.
-- If the client cannot cover the locked fare, PostgreSQL rolls back everything.
create or replace function public.advance_ride(
  p_ride_id uuid,
  p_step text
)
returns public.rides
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_ride public.rides%rowtype;
  v_driver_boss_id uuid;
begin
  if not public.is_driver() then
    raise exception 'Only a driver can update a ride.';
  end if;

  select * into v_ride
  from public.rides as ride
  where ride.id = p_ride_id
    and ride.driver_id = auth.uid()
  for update;

  if not found then
    raise exception 'That ride was not found for this driver.';
  end if;

  if p_step = 'picked_up' then
    if v_ride.status <> 'accepted' then
      raise exception 'A passenger can only be picked up after the ride is accepted.';
    end if;

    update public.rides
    set status = 'picked_up',
        picked_up_at = now()
    where id = p_ride_id
    returning * into v_ride;
    return v_ride;
  end if;

  if p_step is null or p_step <> 'completed' or v_ride.status <> 'picked_up' then
    raise exception 'A ride must be picked up before it can be finished.';
  end if;
  if v_ride.fare is null or v_ride.cut_amount is null or v_ride.driver_pay is null then
    raise exception 'This ride has no locked fare and cannot be finished.';
  end if;

  select driver.boss_id
  into v_driver_boss_id
  from public.profiles as driver
  where driver.id = v_ride.driver_id;

  -- Stable lock ordering reduces wallet deadlocks when a client takes
  -- multiple rides close together.
  perform profile.id
  from public.profiles as profile
  where profile.id = any (
    array[v_ride.client_id, v_ride.driver_id, v_driver_boss_id]
  )
  order by profile.id
  for update;

  update public.profiles
  set balance = balance - v_ride.fare
  where id = v_ride.client_id
    and balance >= v_ride.fare;

  if not found then
    raise exception 'The client does not have enough demo credits to pay this fare.';
  end if;

  update public.profiles
  set balance = balance + v_ride.driver_pay
  where id = v_ride.driver_id;

  insert into public.transactions (user_id, amount, type, ride_id)
  values
    (v_ride.client_id, -v_ride.fare, 'ride_payment', v_ride.id),
    (v_ride.driver_id, v_ride.driver_pay, 'driver_earning', v_ride.id);

  if v_driver_boss_id is not null and v_ride.cut_amount > 0 then
    update public.profiles
    set balance = balance + v_ride.cut_amount
    where id = v_driver_boss_id;

    insert into public.transactions (user_id, amount, type, ride_id)
    values (v_driver_boss_id, v_ride.cut_amount, 'boss_earning', v_ride.id);
  end if;

  update public.rides
  set status = 'completed',
      completed_at = now()
  where id = p_ride_id
  returning * into v_ride;

  return v_ride;
end
$function$;

-- Add exactly R100 in demo credits. There is deliberately no arbitrary amount
-- parameter and no connection to real money.
create or replace function public.add_test_credits()
returns numeric
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_balance numeric(10, 2);
begin
  if public.current_profile_role() is null then
    raise exception 'Sign in before adding demo credits.';
  end if;

  update public.profiles
  set balance = balance + 100.00
  where id = auth.uid()
  returning balance into v_balance;

  if not found then
    raise exception 'Your profile could not be found.';
  end if;

  insert into public.transactions (user_id, amount, type)
  values (auth.uid(), 100.00, 'test_credit');

  return v_balance;
end
$function$;

-- Bosses configure a percentage or fixed-rand amount; the fixed amount is
-- capped at the fare when the driver accepts a ride.
create or replace function public.set_cut(
  p_cut_type text,
  p_cut_value numeric
)
returns public.profiles
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_profile public.profiles%rowtype;
begin
  if not public.is_taxi_boss() then
    raise exception 'Only a taxi boss can set the boss cut.';
  end if;
  if p_cut_type is null or p_cut_type not in ('percentage', 'fixed')
    or p_cut_value is null
    or p_cut_value < 0
    or (p_cut_type = 'percentage' and p_cut_value > 100) then
    raise exception 'Use a percentage from 0 to 100 or a non-negative fixed rand amount.';
  end if;

  update public.profiles
  set cut_type = p_cut_type,
      cut_value = p_cut_value
  where id = auth.uid()
  returning * into v_profile;

  return v_profile;
end
$function$;

-- A linked driver cannot override the boss's prices. Independent drivers and
-- bosses can set a route price for their own taxi/driver group.
create or replace function public.set_route_price(
  p_route_id uuid,
  p_price numeric
)
returns public.route_prices
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_profile public.profiles%rowtype;
  v_price public.route_prices%rowtype;
begin
  select * into v_profile
  from public.profiles as profile
  where profile.id = auth.uid();

  if not found or v_profile.role not in ('driver', 'taxi_boss')
    or (v_profile.role = 'driver' and v_profile.boss_id is not null) then
    raise exception 'Only a taxi boss or independent driver can set route prices.';
  end if;
  if p_price is null or p_price < 0 then
    raise exception 'Enter a non-negative route price in rand.';
  end if;
  if not exists (select 1 from public.routes where id = p_route_id) then
    raise exception 'Choose a valid taxi route.';
  end if;

  insert into public.route_prices (owner_id, route_id, price, updated_at)
  values (auth.uid(), p_route_id, p_price, now())
  on conflict (owner_id, route_id)
  do update set price = excluded.price,
                updated_at = excluded.updated_at
  returning * into v_price;

  return v_price;
end
$function$;

-- Create a named extra for the caller's taxi pricing owner.
create or replace function public.add_price_option(
  p_name text,
  p_extra_price numeric
)
returns public.price_options
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_profile public.profiles%rowtype;
  v_option public.price_options%rowtype;
begin
  select * into v_profile
  from public.profiles as profile
  where profile.id = auth.uid();

  if not found or v_profile.role not in ('driver', 'taxi_boss')
    or (v_profile.role = 'driver' and v_profile.boss_id is not null) then
    raise exception 'Only a taxi boss or independent driver can add price options.';
  end if;
  if p_name is null or char_length(btrim(p_name)) not between 1 and 60 then
    raise exception 'Enter an option name between 1 and 60 characters.';
  end if;
  if p_extra_price is null or p_extra_price < 0 then
    raise exception 'Enter a non-negative extra price in rand.';
  end if;

  insert into public.price_options (owner_id, name, extra_price)
  values (auth.uid(), btrim(p_name), p_extra_price)
  returning * into v_option;

  return v_option;
end
$function$;

-- Going offline preserves the one latest position but hides it from other
-- users. Going online requires a first location fix.
create or replace function public.set_driver_online(
  p_is_online boolean,
  p_lat double precision default null,
  p_lng double precision default null,
  p_speed double precision default null,
  p_heading double precision default null
)
returns public.locations
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_location public.locations%rowtype;
begin
  if not public.is_driver() then
    raise exception 'Only a driver can change online status.';
  end if;
  if p_is_online is null then
    raise exception 'Choose whether you want to be online or offline.';
  end if;

  if not p_is_online then
    insert into public.locations (driver_id, is_online, updated_at)
    values (auth.uid(), false, now())
    on conflict (driver_id)
    do update set is_online = false,
                  updated_at = excluded.updated_at
    returning * into v_location;
    return v_location;
  end if;

  if p_lat is null or p_lat not between -90 and 90
    or p_lng is null or p_lng not between -180 and 180 then
    raise exception 'A valid location fix is needed to go online.';
  end if;
  if p_speed is not null and p_speed < 0 then
    raise exception 'Speed cannot be negative.';
  end if;
  if p_heading is not null and p_heading not between 0 and 360 then
    raise exception 'Heading must be between 0 and 360 degrees.';
  end if;

  insert into public.locations (driver_id, lat, lng, speed, heading, is_online, updated_at)
  values (auth.uid(), p_lat, p_lng, p_speed, p_heading, true, now())
  on conflict (driver_id)
  do update set lat = excluded.lat,
                lng = excluded.lng,
                speed = excluded.speed,
                heading = excluded.heading,
                is_online = true,
                updated_at = excluded.updated_at
  returning * into v_location;

  return v_location;
end
$function$;

-- The browser watches the driver only while online. The database independently
-- enforces the 15 m / 30 second upload rule before replacing the latest row.
create or replace function public.update_driver_location(
  p_lat double precision,
  p_lng double precision,
  p_speed double precision default null,
  p_heading double precision default null
)
returns public.locations
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_location public.locations%rowtype;
begin
  if not public.is_driver() then
    raise exception 'Only a driver can update a driver location.';
  end if;
  if p_lat is null or p_lat not between -90 and 90
    or p_lng is null or p_lng not between -180 and 180 then
    raise exception 'A valid location fix is required.';
  end if;
  if p_speed is not null and p_speed < 0 then
    raise exception 'Speed cannot be negative.';
  end if;
  if p_heading is not null and p_heading not between 0 and 360 then
    raise exception 'Heading must be between 0 and 360 degrees.';
  end if;

  select * into v_location
  from public.locations as location
  where location.driver_id = auth.uid()
  for update;

  if not found or not v_location.is_online then
    raise exception 'Go online before sending a location update.';
  end if;

  if v_location.lat is null or public.distance_m(
    v_location.lat, v_location.lng, p_lat, p_lng
  ) > 15 or v_location.updated_at <= now() - interval '30 seconds' then
    update public.locations
    set lat = p_lat,
        lng = p_lng,
        speed = p_speed,
        heading = p_heading,
        is_online = true,
        updated_at = now()
    where driver_id = auth.uid()
    returning * into v_location;
  end if;

  return v_location;
end
$function$;

-- A client can learn only the assigned driver's name for their own ride.
-- This avoids granting access to the driver's wallet or boss settings.
create or replace function public.get_ride_driver_name(p_ride_id uuid)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public, pg_temp
as $function$
declare
  v_driver_name text;
begin
  if not public.is_client() then
    raise exception 'Only a client can view their ride driver name.';
  end if;

  select driver.name
  into v_driver_name
  from public.rides as ride
  join public.profiles as driver on driver.id = ride.driver_id
  where ride.id = p_ride_id
    and ride.client_id = auth.uid();

  if v_driver_name is null then
    raise exception 'A driver has not been assigned to this ride yet.';
  end if;

  return v_driver_name;
end
$function$;

-- RLS is enabled on every application table. There are deliberately no
-- client-side insert/update/delete grants for wallets, rides, or the ledger.
alter table public.profiles enable row level security;
alter table public.routes enable row level security;
alter table public.route_prices enable row level security;
alter table public.price_options enable row level security;
alter table public.locations enable row level security;
alter table public.rides enable row level security;
alter table public.transactions enable row level security;

revoke all on table
  public.profiles,
  public.routes,
  public.route_prices,
  public.price_options,
  public.locations,
  public.rides,
  public.transactions
from public, anon, authenticated;

grant select on table
  public.profiles,
  public.routes,
  public.route_prices,
  public.price_options,
  public.locations,
  public.rides,
  public.transactions
to authenticated;

drop policy if exists "profiles_read_self_and_boss_drivers" on public.profiles;
create policy "profiles_read_self_and_boss_drivers"
  on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_boss_of(id));

drop policy if exists "routes_read_signed_in" on public.routes;
create policy "routes_read_signed_in"
  on public.routes for select to authenticated
  using (auth.uid() is not null);

drop policy if exists "route_prices_read_signed_in" on public.route_prices;
create policy "route_prices_read_signed_in"
  on public.route_prices for select to authenticated
  using (auth.uid() is not null);

drop policy if exists "price_options_read_signed_in" on public.price_options;
create policy "price_options_read_signed_in"
  on public.price_options for select to authenticated
  using (auth.uid() is not null);

drop policy if exists "locations_read_self_boss_drivers_or_online" on public.locations;
create policy "locations_read_self_boss_drivers_or_online"
  on public.locations for select to authenticated
  using (
    driver_id = auth.uid()
    or public.is_boss_of(driver_id)
    or (
      public.current_profile_role() <> 'taxi_boss'
      and is_online
      and updated_at > now() - interval '60 seconds'
    )
  );

drop policy if exists "rides_read_role_scoped" on public.rides;
create policy "rides_read_role_scoped"
  on public.rides for select to authenticated
  using (
    client_id = auth.uid()
    or driver_id = auth.uid()
    or (
      driver_id is null
      and status = 'requested'
      and public.is_online_driver(auth.uid())
    )
    or (driver_id is not null and public.is_boss_of(driver_id))
  );

drop policy if exists "transactions_read_self_or_boss_driver" on public.transactions;
create policy "transactions_read_self_or_boss_driver"
  on public.transactions for select to authenticated
  using (user_id = auth.uid() or public.is_boss_of(user_id));

-- Browser-facing functions are executable only by signed-in users. Each
-- SECURITY DEFINER function still validates the caller's role and ownership.
revoke all on function public.current_profile_role() from public, anon, authenticated;
revoke all on function public.is_taxi_boss() from public, anon, authenticated;
revoke all on function public.is_driver() from public, anon, authenticated;
revoke all on function public.is_client() from public, anon, authenticated;
revoke all on function public.is_boss_of(uuid) from public, anon, authenticated;
revoke all on function public.is_online_driver(uuid) from public, anon, authenticated;
revoke all on function public.max_taxi_seats() from public, anon, authenticated;
revoke all on function public.distance_m(double precision, double precision, double precision, double precision)
  from public, anon, authenticated;
revoke all on function public.create_profile_for_new_user() from public, anon, authenticated;
revoke all on function public.request_ride(uuid, text[], double precision, double precision)
  from public, anon, authenticated;
revoke all on function public.cancel_ride(uuid) from public, anon, authenticated;
revoke all on function public.accept_ride(uuid) from public, anon, authenticated;
revoke all on function public.update_pickup(uuid, double precision, double precision)
  from public, anon, authenticated;
revoke all on function public.advance_ride(uuid, text) from public, anon, authenticated;
revoke all on function public.add_test_credits() from public, anon, authenticated;
revoke all on function public.set_cut(text, numeric) from public, anon, authenticated;
revoke all on function public.set_route_price(uuid, numeric) from public, anon, authenticated;
revoke all on function public.add_price_option(text, numeric) from public, anon, authenticated;
revoke all on function public.set_driver_online(boolean, double precision, double precision, double precision, double precision)
  from public, anon, authenticated;
revoke all on function public.update_driver_location(double precision, double precision, double precision, double precision)
  from public, anon, authenticated;
revoke all on function public.get_ride_driver_name(uuid)
  from public, anon, authenticated;

grant execute on function public.current_profile_role() to authenticated;
grant execute on function public.is_taxi_boss() to authenticated;
grant execute on function public.is_driver() to authenticated;
grant execute on function public.is_client() to authenticated;
grant execute on function public.is_boss_of(uuid) to authenticated;
grant execute on function public.is_online_driver(uuid) to authenticated;
grant execute on function public.request_ride(uuid, text[], double precision, double precision) to authenticated;
grant execute on function public.cancel_ride(uuid) to authenticated;
grant execute on function public.accept_ride(uuid) to authenticated;
grant execute on function public.update_pickup(uuid, double precision, double precision) to authenticated;
grant execute on function public.advance_ride(uuid, text) to authenticated;
grant execute on function public.add_test_credits() to authenticated;
grant execute on function public.set_cut(text, numeric) to authenticated;
grant execute on function public.set_route_price(uuid, numeric) to authenticated;
grant execute on function public.add_price_option(text, numeric) to authenticated;
grant execute on function public.set_driver_online(boolean, double precision, double precision, double precision, double precision)
  to authenticated;
grant execute on function public.update_driver_location(double precision, double precision, double precision, double precision)
  to authenticated;
grant execute on function public.get_ride_driver_name(uuid) to authenticated;
