create table if not exists servers (
    id int generated always as identity primary key,
    name text not null unique,
    token_hash bytea not null unique,
    revoked boolean not null default false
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

create table if not exists tiles (
    world_id int not null references worlds,
    level smallint not null,
    x int not null,
    z int not null,
    uri text not null,
    base_y int not null,
    lo float8[] not null,
    hi float8[] not null,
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
