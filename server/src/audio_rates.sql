CREATE TABLE audio_rates(
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    music INTEGER NOT NULL CHECK(music IN (0,1)),
    percent INTEGER NOT NULL CHECK(percent IN (50,75,100,125,150,175,200,250,300)),
    PRIMARY KEY(user_id,music)
);
PRAGMA user_version=30;
