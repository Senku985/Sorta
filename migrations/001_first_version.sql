-- Sorta's first schema. The README explains why it is shaped this way.

create table users (
  id               bigint generated always as identity primary key,
  name             text not null,
  whatsapp_number  text not null unique check (whatsapp_number ~ '^[0-9]+$'),
  created_at       timestamptz not null default now()
);

-- A space is a shelf of categories: one person's private shelf, or a class's shared one.
-- level, session and status exist for the handover to juniors: archive the old
-- class space, let juniors join it read-only, and start a new space.
create table spaces (
  id          bigint generated always as identity primary key,
  name        text not null,
  kind        text not null check (kind in ('personal', 'class')),
  level       text,                          -- e.g. '200'
  session     text,                          -- e.g. '2026/27'
  status      text not null default 'active' check (status in ('active', 'archived')),
  created_at  timestamptz not null default now(),
  check (kind = 'personal' or (level is not null and session is not null))
);

-- Only owners and editors may add to a space. Everyone else is a reader.
create table space_members (
  space_id  bigint not null references spaces on delete cascade,
  user_id   bigint not null references users on delete cascade,
  role      text not null check (role in ('owner', 'editor', 'reader')),
  primary key (space_id, user_id)
);

create table categories (
  id               bigint generated always as identity primary key,
  space_id         bigint not null references spaces on delete cascade,
  name             text not null check (name <> ''),
  kind             text not null check (kind in ('course', 'general')),
  starter_words    text not null default '', -- helps sorting before there are any items
  created_at       timestamptz not null default now(),
  unique (id, space_id)                      -- lets items prove category and space match
);

-- "gym" and "Gym" are the same category.
create unique index categories_name_once_per_space on categories (space_id, lower(name));

-- What a file is, identified by its contents. Two items can point at one file.
create table files (
  id          bigint generated always as identity primary key,
  sha256      text not null unique,
  name        text not null,
  mime_type   text not null,
  size_bytes  bigint not null,
  created_at  timestamptz not null default now()
);

-- Everything anyone saves is an item: a note has text, a PDF has a file.
create table items (
  id                   bigint generated always as identity primary key,
  space_id             bigint not null references spaces on delete cascade,
  category_id          bigint,               -- empty means "still need to ask"
  added_by             bigint not null references users,
  kind                 text not null check (kind in ('note', 'document', 'photo')),
  title                text not null,
  caption              text,
  text                 text,                 -- the note, or words read from the file
  file_id              bigint references files,
  drive_file_id        text,                 -- this item's copy in Google Drive
  created_at           timestamptz not null default now(),
  search               tsvector generated always as (
    to_tsvector('english',
      regexp_replace(title || ' ' || coalesce(caption, ''), '[^[:alnum:]]+', ' ', 'g')
      || ' ' || coalesce(text, ''))
  ) stored,
  foreign key (category_id, space_id) references categories (id, space_id),
  check ((kind = 'note') = (file_id is null)),
  check (text is not null or file_id is not null)
);

create index items_search on items using gin (search);
create index items_newest_in_category on items (space_id, category_id, created_at desc);
-- The same file is saved only once per space.
create unique index items_file_once_per_space on items (space_id, file_id);

-- Every WhatsApp message handled or sent, and the item it was about.
-- It does two jobs: WhatsApp can deliver a message twice, and the primary key
-- lets it count only once; and "move to GET207" can find the item it replies to.
create table messages (
  whatsapp_message_id  text primary key,
  item_id              bigint references items on delete cascade,
  created_at           timestamptz not null default now()
);
