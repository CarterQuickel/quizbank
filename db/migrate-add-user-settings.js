// Adds the user_settings table. Safe to run more than once.
const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const db = new sqlite3.Database(path.join(__dirname, 'database.db'));

db.run(
    `CREATE TABLE IF NOT EXISTS user_settings (
        user_id INTEGER PRIMARY KEY,
        display_name TEXT NOT NULL DEFAULT '',
        theme TEXT NOT NULL DEFAULT 'light',
        accent TEXT NOT NULL DEFAULT 'green',
        start_page TEXT NOT NULL DEFAULT '/',
        explanation_style TEXT NOT NULL DEFAULT 'short',
        generation_count INTEGER,
        compact INTEGER NOT NULL DEFAULT 0,
        reduce_motion INTEGER NOT NULL DEFAULT 0,
        show_timer INTEGER NOT NULL DEFAULT 1,
        keyboard_answers INTEGER NOT NULL DEFAULT 1,
        avatar_data BLOB,
        avatar_mime TEXT,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`,
    (err) => {
        if (err) {
            console.error('user_settings migration failed:', err.message);
            process.exitCode = 1;
        } else {
            console.log('user_settings table is ready');
        }
        db.close();
    }
);
