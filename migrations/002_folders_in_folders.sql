-- A category can sit inside another one, like "Sister / Maths". The app keeps
-- this to one level, so nobody has to think hard about where something goes.

alter table categories
  add column parent_id bigint,
  add check (parent_id <> id),
  add foreign key (parent_id, space_id) references categories (id, space_id);

-- GET209 and GET207 can each have their own "Past questions".
drop index categories_name_once_per_space;
create unique index categories_name_once_per_parent
  on categories (space_id, coalesce(parent_id, 0), lower(name));
