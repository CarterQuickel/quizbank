// Account settings page and profile picture. Mounted behind isAuthenticated.
const express = require('express');
const multer = require('multer');
const config = require('../lib/config');
const {
    getSettings, saveSettings, saveAvatar, getAvatar, sniffImageType, AVATAR_MAX_BYTES
} = require('../lib/user-settings');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: AVATAR_MAX_BYTES, files: 1 } }).single('avatar');

const ERRORS = {
    size: 'That picture is larger than 2 MB.',
    type: 'Use a PNG, JPG or WebP picture.',
    save: 'Your settings could not be saved. Please try again.'
};

router.get('/settings', async (req, res) => {
    res.render('settings', {
        user: req.session.user,
        settings: await getSettings(req.session.userId),
        defaultGenerationCount: config.questionGeneratorRoundCount,
        saved: req.query.saved === '1',
        error: ERRORS[req.query.error] || ''
    });
});

router.post('/settings', (req, res) => {
    upload(req, res, async (uploadError) => {
        if (uploadError) {
            return res.redirect('/settings?error=' + (uploadError.code === 'LIMIT_FILE_SIZE' ? 'size' : 'save'));
        }
        try {
            const userId = req.session.userId;
            const mimeType = req.file ? sniffImageType(req.file.buffer) : null;
            if (req.file && !mimeType) return res.redirect('/settings?error=type');
            await saveSettings(userId, req.body);
            if (req.file) await saveAvatar(userId, req.file.buffer, mimeType);
            else if (req.body.remove_avatar) await saveAvatar(userId, null, null);
            res.redirect('/settings?saved=1');
        } catch (err) {
            console.error('Error saving settings:', err.message);
            res.redirect('/settings?error=save');
        }
    });
});

// Each user can only fetch their own picture.
router.get('/settings/avatar', async (req, res) => {
    const avatar = await getAvatar(req.session.userId);
    if (!avatar) return res.sendStatus(404);
    res.set('Content-Type', avatar.avatar_mime);
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Cache-Control', 'private, no-cache');
    res.send(avatar.avatar_data);
});

module.exports = router;
