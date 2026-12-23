/**
 * JSON endpoints behind the class editor page (GET /classes/:classId).
 * Mounted from routes/teacher.js at /classes/:classId/editor, after requireLogin.
 * Every handler requires the signed-in user to be a teacher of the class and
 * only touches courses/quizzes that user owns. All SQL is parameterized.
 */
const express = require('express');
const { get, all, run } = require('../lib/db');
const { loadClassState } = require('../lib/class-state');

const router = express.Router({ mergeParams: true });

function fail(res, status, error) {
    return res.status(status).json({ ok: false, error });
}

function wrap(fn) {
    return (req, res, next) => Promise.resolve(fn(req, res, next)).catch((err) => {
        console.error('Class editor error:', err.message);
        if (!res.headersSent) fail(res, 500, 'Something went wrong');
    });
}

router.use(wrap(async (req, res, next) => {
    const classId = parseInt(req.params.classId, 10);
    const userId = req.session && req.session.userId;
    if (!classId || !userId) return fail(res, 403, 'Not allowed');
    const row = await get(
        'SELECT class_id FROM class_members WHERE class_id = ? AND user_id = ? AND role = ?',
        [classId, userId, 'teacher']
    );
    if (!row) return fail(res, 403, 'Not allowed');
    req.classId = classId;
    req.userId = parseInt(userId, 10);
    next();
}));

router.get('/state', wrap(async (req, res) => {
    const state = await loadClassState(req.classId, req.userId, { sync: req.query.sync === '1' });
    if (!state) return fail(res, 404, 'Class not found');
    res.json({ ok: true, ...state });
}));

router.post('/courses', wrap(async (req, res) => {
    const { action, mastery_intensity } = req.body || {};
    const courseId = parseInt(req.body && req.body.course_id, 10);
    const classId = req.classId;
    if (!courseId) return fail(res, 400, 'Choose a course');
    const owns = await get('SELECT id FROM courses WHERE id = ? AND owner_id = ?', [courseId, req.userId]);
    if (!owns) return fail(res, 403, 'Not allowed');

    if (action === 'assign') {
        await run(
            "INSERT OR IGNORE INTO class_courses (class_id, course_id, assigned_by, mastery_intensity) VALUES (?, ?, ?, 'standard')",
            [classId, courseId, req.userId]
        );
    } else if (action === 'set-intensity') {
        const intensity = String(mastery_intensity || '').toLowerCase();
        const value = ['relaxed', 'standard', 'intense'].includes(intensity) ? intensity : 'standard';
        await run('UPDATE class_courses SET mastery_intensity = ? WHERE class_id = ? AND course_id = ?', [value, classId, courseId]);
    } else if (action === 'unassign') {
        // Removing a course from a class clears members' mastery for that course.
        const members = await all('SELECT user_id FROM class_members WHERE class_id = ?', [classId]);
        const ids = (members || []).map((r) => r.user_id);
        if (ids.length) {
            await run(
                `DELETE FROM task_mastery WHERE course_id = ? AND user_id IN (${ids.map(() => '?').join(',')})`,
                [courseId, ...ids]
            );
        }
        await run('DELETE FROM class_courses WHERE class_id = ? AND course_id = ?', [classId, courseId]);
        await run('UPDATE classes SET focused_course_id = NULL WHERE id = ? AND focused_course_id = ?', [classId, courseId]);
    } else {
        return fail(res, 400, 'Unknown action');
    }
    res.json({ ok: true });
}));

router.post('/focus', wrap(async (req, res) => {
    const raw = req.body && req.body.course_id;
    if (raw == null || String(raw).trim() === '') {
        await run('UPDATE classes SET focused_course_id = NULL WHERE id = ?', [req.classId]);
        return res.json({ ok: true });
    }
    const courseId = parseInt(raw, 10);
    const assigned = courseId > 0 && await get(
        'SELECT course_id FROM class_courses WHERE class_id = ? AND course_id = ?',
        [req.classId, courseId]
    );
    if (!assigned) return fail(res, 400, 'Assign the course to this class first');
    await run('UPDATE classes SET focused_course_id = ? WHERE id = ?', [courseId, req.classId]);
    res.json({ ok: true });
}));

router.post('/quizzes', wrap(async (req, res) => {
    const { action } = req.body || {};
    const quizId = parseInt(req.body && req.body.quiz_id, 10);
    if (!quizId) return fail(res, 400, 'Choose a quiz');
    const owns = await get(
        'SELECT q.id FROM quizzes q JOIN courses c ON q.course_id = c.id WHERE q.id = ? AND c.owner_id = ?',
        [quizId, req.userId]
    );
    if (!owns) return fail(res, 403, 'Not allowed');
    if (action === 'assign') {
        await run('INSERT OR IGNORE INTO class_quizzes (class_id, quiz_id, assigned_by) VALUES (?, ?, ?)', [req.classId, quizId, req.userId]);
    } else if (action === 'unassign') {
        await run('DELETE FROM class_quizzes WHERE class_id = ? AND quiz_id = ?', [req.classId, quizId]);
    } else {
        return fail(res, 400, 'Unknown action');
    }
    res.json({ ok: true });
}));

module.exports = router;
