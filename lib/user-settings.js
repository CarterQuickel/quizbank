// Per-user site settings (theme, profile picture, study and AI preferences).
const { get, run } = require('./db');

const CHOICES = {
    theme: ['light', 'dark', 'auto'],
    accent: ['green', 'forest', 'blue', 'purple', 'orange'],
    start_page: ['/', '/classes', '/courses'],
    explanation_style: ['short', 'steps'],
    generation_count: [5, 10, 20]
};
const TOGGLES = ['compact', 'reduce_motion', 'show_timer', 'keyboard_answers'];
const DEFAULTS = Object.freeze({
    display_name: '',
    theme: 'light',
    accent: 'green',
    start_page: '/',
    explanation_style: 'short',
    generation_count: null, // null = QUESTION_GENERATOR_ROUND_COUNT
    compact: 0,
    reduce_motion: 0,
    show_timer: 1,
    keyboard_answers: 1,
    has_avatar: 0,
    avatar_version: ''
});
const AVATAR_MAX_BYTES = 2 * 1024 * 1024;

async function getSettings(userId) {
    const row = userId ? await get(
        `SELECT display_name, theme, accent, start_page, explanation_style, generation_count,
                compact, reduce_motion, show_timer, keyboard_answers,
                avatar_data IS NOT NULL AS has_avatar, updated_at AS avatar_version
         FROM user_settings WHERE user_id = ?`,
        [userId]
    ) : null;
    return { ...DEFAULTS, ...(row || {}) };
}

function pick(name, value) {
    const match = CHOICES[name].find((choice) => String(choice) === String(value));
    return match === undefined ? DEFAULTS[name] : match;
}

/** Identify an image by its leading bytes; the browser-supplied type is not trusted. */
function sniffImageType(buffer) {
    if (!buffer || buffer.length < 12) return null;
    if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
    if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
    return null;
}

async function saveSettings(userId, body = {}) {
    const values = {
        display_name: String(body.display_name || '').trim().slice(0, 60),
        theme: pick('theme', body.theme),
        accent: pick('accent', body.accent),
        start_page: pick('start_page', body.start_page),
        explanation_style: pick('explanation_style', body.explanation_style),
        generation_count: pick('generation_count', body.generation_count)
    };
    TOGGLES.forEach((name) => { values[name] = body[name] ? 1 : 0; });
    const columns = Object.keys(values);
    await run(
        `INSERT INTO user_settings (user_id, ${columns.join(', ')})
         VALUES (?, ${columns.map(() => '?').join(', ')})
         ON CONFLICT(user_id) DO UPDATE SET
            ${columns.map((c) => `${c} = excluded.${c}`).join(', ')},
            updated_at = CURRENT_TIMESTAMP`,
        [userId, ...columns.map((c) => values[c])]
    );
}

/** Store or clear (buffer = null) the profile picture. A settings row must already exist. */
async function saveAvatar(userId, buffer, mimeType) {
    await run(
        'UPDATE user_settings SET avatar_data = ?, avatar_mime = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?',
        [buffer, mimeType, userId]
    );
}

async function getAvatar(userId) {
    return get('SELECT avatar_data, avatar_mime FROM user_settings WHERE user_id = ? AND avatar_data IS NOT NULL', [userId]);
}

module.exports = { getSettings, saveSettings, saveAvatar, getAvatar, sniffImageType, DEFAULTS, AVATAR_MAX_BYTES };
