create table if not exists servers (
    id int generated always as identity primary key,
    name text not null unique,
    token_hash bytea not null unique,
    revoked boolean not null default false,
    -- id of the build team in the BTE API
    team text
);

create table if not exists worlds (
    id int generated always as identity primary key,
    server_id int not null references servers,
    name text not null,
    offset_x int not null,
    offset_y int not null,
    offset_z int not null,
    unique (server_id, name)
);

create sequence if not exists change_number;

-- Which land belongs to which team. Replaced as a whole by "receiver set-areas".
create table if not exists areas (
    id int primary key,
    team text not null,
    name text not null,
    manual boolean not null,
    km2 float8 not null,
    shape bytea not null,
    version bigint not null
);

-- All full-detail tiles that ever had chunks, including those hidden behind another team's world.
create table if not exists source_tiles (
    world_id int not null references worlds,
    x int not null,
    z int not null,
    primary key (world_id, x, z)
);

-- The job queue: full-detail tiles whose chunks changed. x and z count 128-block tiles.
create table if not exists dirty_tiles (
    world_id int not null references worlds,
    x int not null,
    z int not null,
    change bigint not null,
    live boolean not null,
    ready_at timestamptz not null,
    attempts int not null default 0,
    error text,
    primary key (world_id, x, z)
);
create index if not exists dirty_tiles_order on dirty_tiles (live desc, ready_at);

-- Tiles of map format 3 and older are all replaced.
do $$ begin
    if exists (select 1 from information_schema.columns where table_schema = current_schema() and table_name = 'tiles' and column_name = 'base_y') then
        insert into garbage (uri) select distinct uri from tiles on conflict do nothing;
        drop table tiles;
    end if;
end $$;

-- lo and hi are the lowest and highest point in blocks.
create table if not exists tiles (
    world_id int not null references worlds,
    level smallint not null,
    x int not null,
    z int not null,
    uri text not null,
    lo float8 not null,
    hi float8 not null,
    primary key (world_id, level, x, z)
);
create index if not exists tiles_uri on tiles (uri);

-- Independently loaded parts of the map, as listed in manifest.json.
create table if not exists cells (
    id text primary key,
    uri text not null,
    map text not null,
    lon float8 not null,
    lat float8 not null
);

-- Replaced files. They stay for a while because open browsers may still load them.
create table if not exists garbage (
    uri text primary key,
    since timestamptz not null default now()
);

-- Added for monitoring: when a server last used its token, and what its plugin said about itself.
alter table servers add column if not exists last_seen timestamptz;
alter table servers add column if not exists report text;

-- The warps that a server's plugin last sent, as a JSON list with block positions.
alter table servers add column if not exists warps text;

-- Services without an address of their own show here that they are running.
create table if not exists services (
    name text primary key,
    seen timestamptz not null,
    problem text not null
);

-- Problems that were announced and are not solved yet.
create table if not exists alerts (
    key text primary key,
    message text not null,
    since timestamptz not null,
    told timestamptz not null
);

-- Added for large maps: cells are published in groups, so that a browser only loads what is near.
-- origin is the north-west corner on the BTE grid; view is a 16 x 16 picture from above (RGB, black where empty);
-- footprint has one bit for every full-detail tile that exists.
alter table cells add column if not exists origin_x int;
alter table cells add column if not exists origin_z int;
alter table cells add column if not exists group_x int;
alter table cells add column if not exists group_z int;
alter table cells add column if not exists view bytea;
alter table cells add column if not exists footprint bytea;
-- what a browser needs to show a cell before it knows its other tiles; see TileFiles.Root
alter table cells add column if not exists top text;
alter table cells add column if not exists lo int;
alter table cells add column if not exists hi int;
alter table cells add column if not exists frame float8[];
create index if not exists cells_group on cells (group_x, group_z);

create table if not exists groups (
    x int not null,
    z int not null,
    -- cells changed since the group's file was written
    changed boolean not null,
    uri text,
    lon float8,
    lat float8,
    radius float8,
    primary key (x, z)
);

-- its pictures from above, for the view from far away; see TileFiles.Group
alter table groups add column if not exists pictures text[];

-- The file with one colour for every cell on the planet; at most one row.
create table if not exists overview (
    uri text not null,
    made timestamptz not null
);
