-- phase: expand
-- OpenVibe.Rent: sharing a board (server/board/board.js). A person may turn on one read-only link to their board, for
-- a partner, a roommate or a family member; turning it off deletes this row, and the old link stops at once. No row
-- means not shared (every board made before this migration). The token is the link's only key: it is never exported,
-- logged or shown to anyone but the board's owner. The shared page shows the listings, never the notes.
CREATE TABLE IF NOT EXISTS rent_board_shares (
    subject     text COLLATE "C" PRIMARY KEY,                    -- user:usr_… (the person whose board it is)
    token       text COLLATE "C" NOT NULL UNIQUE,                -- 32 base64url characters from 24 random bytes
    created_at  text COLLATE "C" NOT NULL
);
