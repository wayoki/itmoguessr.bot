-- Separate private database. NEVER include this in the game database/export.
PRAGMA secure_delete=ON;
CREATE TABLE IF NOT EXISTS registration_starts (user INTEGER PRIMARY KEY);
CREATE TABLE IF NOT EXISTS registrations (
  user INTEGER PRIMARY KEY,
  id TEXT NOT NULL UNIQUE,
  username TEXT UNIQUE,
  isu TEXT UNIQUE CHECK(isu IS NULL OR (length(isu)=6 AND isu NOT GLOB '*[^0-9]*')),
  is_itmo INTEGER CHECK(is_itmo IN (0,1)),
  name TEXT, faculty TEXT,
  course TEXT CHECK(course IS NULL OR course IN ('1','2','3','4','1 магистр','2 магистр','?')),
  academic_year INTEGER,
  elo INTEGER CHECK(elo IS NULL OR elo BETWEEN 0 AND 99999),
  step TEXT NOT NULL DEFAULT 'isu',
  status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','submitted','approved')),
  consent_at INTEGER, notice TEXT,
  public_profile INTEGER NOT NULL DEFAULT 1 CHECK(public_profile IN (0,1)),
  public_consent_at INTEGER,
  last_message INTEGER NOT NULL,
  created INTEGER NOT NULL, updated INTEGER NOT NULL,
  submitted_at INTEGER,
  screenshot_file_id TEXT, screenshot_message INTEGER, screenshot_at INTEGER,
  admin_id INTEGER,
  photo_delivery TEXT NOT NULL DEFAULT 'ready' CHECK(photo_delivery IN ('ready','sending','sent','uncertain')),
  card_delivery TEXT NOT NULL DEFAULT 'ready' CHECK(card_delivery IN ('ready','sending','sent','uncertain')),
  admin_photo INTEGER, admin_card INTEGER,
  approved_at INTEGER, approved_by INTEGER,
  verification_notice TEXT NOT NULL DEFAULT 'ready' CHECK(verification_notice IN ('ready','sending','sent','uncertain')),
  cleanup_state TEXT NOT NULL DEFAULT 'none'
);
CREATE TABLE IF NOT EXISTS registration_welcomes (
  chat INTEGER NOT NULL, message INTEGER NOT NULL, user INTEGER NOT NULL,
  created INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('sending','sent','uncertain')),
  PRIMARY KEY(chat,message,user)
);
