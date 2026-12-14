/*
  Tables behind the living album: comments, stickers, requests to take photos
  down, asking friends for a photo, activity, notifications and "photos of you".

  Immich stays the source of truth for albums, people and photos; these tables
  only hold what Immich has no place for. Names are copied in so the feed still
  reads properly after someone leaves.
*/

const NOW = '(strftime(\'%Y-%m-%dT%H:%M:%fZ\', \'now\'))'

export const LIVING_SCHEMA = `
  CREATE TABLE IF NOT EXISTS living_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  -- Per-album rules the owner can change. No row means the defaults.
  CREATE TABLE IF NOT EXISTS album_rules (
    album_id TEXT PRIMARY KEY,
    comments INTEGER NOT NULL DEFAULT 1,
    asks INTEGER NOT NULL DEFAULT 1,
    hide_waiting INTEGER NOT NULL DEFAULT 1,
    escalate INTEGER NOT NULL DEFAULT 1,
    round_up INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    album_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    asset_owner_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT ${NOW},
    edited_at TEXT,
    deleted_at TEXT,
    deleted_by TEXT
  );
  CREATE INDEX IF NOT EXISTS comments_photo ON comments (album_id, asset_id);
  CREATE TABLE IF NOT EXISTS stickers (
    album_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    asset_owner_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    kind TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT ${NOW},
    PRIMARY KEY (album_id, asset_id, user_id, kind)
  );
  -- People the owner has paused from commenting
  CREATE TABLE IF NOT EXISTS comment_pauses (
    album_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    PRIMARY KEY (album_id, user_id)
  );

  -- One row per photo; a group is one message to one person about 1+ photos.
  -- status: open (with whoever added it), escalated (with the album owner),
  -- kept (requester still has a say), settled, out, deleted, withdrawn
  CREATE TABLE IF NOT EXISTS takedowns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id TEXT NOT NULL,
    album_id TEXT NOT NULL,
    album_name TEXT NOT NULL,
    album_owner_id TEXT NOT NULL,
    album_owner_name TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    asset_owner_id TEXT NOT NULL,
    asset_owner_name TEXT NOT NULL,
    requester_id TEXT NOT NULL,
    requester_name TEXT NOT NULL,
    want TEXT NOT NULL,
    why TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    hide INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'open',
    reply TEXT NOT NULL DEFAULT '',
    decided_by TEXT,
    decided_by_name TEXT,
    decided_as TEXT,
    created_at TEXT NOT NULL DEFAULT ${NOW},
    escalate_at TEXT,
    decided_at TEXT,
    thanked_at TEXT
  );
  CREATE INDEX IF NOT EXISTS takedowns_album ON takedowns (album_id, status);
  CREATE INDEX IF NOT EXISTS takedowns_asset ON takedowns (asset_id);
  CREATE INDEX IF NOT EXISTS takedowns_group ON takedowns (group_id);
  -- "Hide it just for me"
  CREATE TABLE IF NOT EXISTS hidden_photos (
    user_id TEXT NOT NULL,
    album_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    PRIMARY KEY (user_id, album_id, asset_id)
  );

  -- "Has anyone got a photo of…?" to_user NULL asks everyone.
  CREATE TABLE IF NOT EXISTS lookups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    album_id TEXT NOT NULL,
    album_name TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    text TEXT NOT NULL,
    day TEXT NOT NULL DEFAULT '',
    to_user TEXT,
    status TEXT NOT NULL DEFAULT 'open',
    created_at TEXT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS lookups_album ON lookups (album_id, status);
  CREATE TABLE IF NOT EXISTS lookup_answers (
    lookup_id INTEGER NOT NULL,
    asset_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT ${NOW},
    PRIMARY KEY (lookup_id, asset_id)
  );
  CREATE TABLE IF NOT EXISTS lookup_passes (
    lookup_id INTEGER NOT NULL,
    user_id TEXT NOT NULL,
    PRIMARY KEY (lookup_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS album_joins (
    album_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT ${NOW},
    PRIMARY KEY (album_id, user_id)
  );
  -- since: start of "since you last looked"; seen_at: last page view
  CREATE TABLE IF NOT EXISTS album_seen (
    user_id TEXT NOT NULL,
    album_id TEXT NOT NULL,
    album_name TEXT NOT NULL DEFAULT '',
    since TEXT NOT NULL,
    seen_at TEXT NOT NULL,
    PRIMARY KEY (user_id, album_id)
  );

  CREATE TABLE IF NOT EXISTS push_devices (
    endpoint TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    sid_hash TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    tz TEXT NOT NULL DEFAULT 'UTC',
    created_at TEXT NOT NULL DEFAULT ${NOW}
  );
  CREATE INDEX IF NOT EXISTS push_devices_user ON push_devices (user_id);
  CREATE TABLE IF NOT EXISTS notice_prefs (
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    PRIMARY KEY (user_id, kind)
  );
  CREATE TABLE IF NOT EXISTS album_mutes (
    user_id TEXT NOT NULL,
    album_id TEXT NOT NULL,
    PRIMARY KEY (user_id, album_id)
  );
  -- Outbox: nothing is sent from a request, so quiet hours and restarts are safe
  CREATE TABLE IF NOT EXISTS notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    merge_key TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    url TEXT NOT NULL,
    send_after TEXT NOT NULL,
    sent_at TEXT
  );
  CREATE INDEX IF NOT EXISTS notices_due ON notices (sent_at, send_after);

  -- Photos of you. Immich groups faces per account, and only that account can
  -- read its groups. So each person decides two things: whether to look for
  -- themselves (finds), and whether friends may look in photos they added
  -- (shares). The index is only ever built with the photo owner's own sign-in.
  CREATE TABLE IF NOT EXISTS face_people (
    user_id TEXT PRIMARY KEY,
    finds INTEGER NOT NULL DEFAULT 0,
    shares INTEGER NOT NULL DEFAULT 0,
    indexed_at TEXT
  );
  CREATE TABLE IF NOT EXISTS face_index (
    owner_id TEXT NOT NULL,
    album_id TEXT NOT NULL,
    asset_id TEXT NOT NULL,
    person_id TEXT NOT NULL,
    PRIMARY KEY (album_id, asset_id, person_id)
  );
  CREATE INDEX IF NOT EXISTS face_index_person ON face_index (owner_id, person_id);
  -- One face to show for each group, as fractions of the photo
  CREATE TABLE IF NOT EXISTS face_covers (
    owner_id TEXT NOT NULL,
    album_id TEXT NOT NULL,
    person_id TEXT NOT NULL,
    person_name TEXT NOT NULL DEFAULT '',
    asset_id TEXT NOT NULL,
    x REAL NOT NULL,
    y REAL NOT NULL,
    w REAL NOT NULL,
    h REAL NOT NULL,
    ratio REAL NOT NULL,
    PRIMARY KEY (owner_id, album_id, person_id)
  );
  CREATE TABLE IF NOT EXISTS face_answers (
    user_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    person_id TEXT NOT NULL,
    is_me INTEGER NOT NULL,
    PRIMARY KEY (user_id, owner_id, person_id)
  );
`
