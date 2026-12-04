CREATE TABLE book_upload_settings (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 member_upload INTEGER NOT NULL CHECK(member_upload IN(0,1))
);
INSERT INTO book_upload_settings SELECT 1, NOT EXISTS(SELECT 1 FROM users);
CREATE TABLE book_uploads (
 id TEXT PRIMARY KEY, owner INTEGER NOT NULL REFERENCES users(id),
 name TEXT NOT NULL, target_name TEXT NOT NULL, folder TEXT NOT NULL,
 policy TEXT NOT NULL CHECK(policy IN('rename','skip','fail')),
 size INTEGER NOT NULL CHECK(size>0), sha256 TEXT NOT NULL,
 received INTEGER NOT NULL DEFAULT 0 CHECK(received>=0 AND received<=size),
 state TEXT NOT NULL DEFAULT 'open' CHECK(state IN('open','publishing','complete','skipped'))
);
CREATE UNIQUE INDEX book_uploads_reserved ON book_uploads(folder COLLATE NOCASE) WHERE state IN('open','publishing');
CREATE INDEX book_uploads_owner ON book_uploads(owner,state);
CREATE TABLE book_upload_requests (
 owner INTEGER NOT NULL REFERENCES users(id), request_id TEXT NOT NULL,
 task TEXT NOT NULL REFERENCES book_uploads(id) ON DELETE CASCADE,
 PRIMARY KEY(owner,request_id)
);
PRAGMA user_version=12;
