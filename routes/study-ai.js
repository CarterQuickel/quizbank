// Student AI helpers: explain a missed question and ask the coach a follow-up.
const express = require('express');
const { get } = require('../lib/db');
const config = require('../lib/config');
const { createRateLimiter } = require('../lib/rate-limit');
const { getCoachContext } = require('../lib/quiz-attempts');
const { getCourseMastery } = require('../lib/study-insights');
const { getSettings } = require('../lib/user-settings');
const { explainAnswer, answerCoachQuestion } = require('../lib/question-assist');

const router = express.Router();

const limiter = createRateLimiter({
    windowMs: config.questionGenerateRateLimitWindowMs,
    max: config.questionGenerateRateLimitMax,
    message: 'Too many AI requests, please wait a moment'
});

function requireLogin(req, res, next) {
    if (!req.session || !req.session.userId) return res.status(401).json({ error: 'Please sign in again.' });
    next();
}

function completedAttempt(attemptId, userId) {
    return get('SELECT id FROM quiz_attempts WHERE id = ? AND user_id = ? AND completed_at IS NOT NULL', [attemptId, userId]);
}

router.post('/study/explain', requireLogin, limiter, async (req, res) => {
    try {
        const attemptId = parseInt(req.body && req.body.attemptId, 10);
        const answerId = parseInt(req.body && req.body.answerId, 10);
        const userId = req.session.userId;
        if (!(await completedAttempt(attemptId, userId))) return res.status(404).json({ error: 'Attempt not found' });
        const row = await get(
            `SELECT q.prompt, q.answers, q.correct_index, qaa.chosen_index
             FROM quiz_attempt_answers qaa JOIN questions q ON q.id = qaa.question_id
             WHERE qaa.id = ? AND qaa.attempt_id = ? AND COALESCE(q.quality, '') != 'bad'`,
            [answerId, attemptId]
        );
        if (!row) return res.status(404).json({ error: 'Question not found' });
        const answers = JSON.parse(row.answers || '[]');
        const settings = await getSettings(userId);
        const text = await explainAnswer({
            prompt: row.prompt,
            answers,
            correct: answers[row.correct_index],
            chosen: row.chosen_index == null ? null : answers[row.chosen_index],
            style: settings.explanation_style
        });
        res.json({ text });
    } catch (err) {
        console.error('Explain error:', err.message);
        res.status(500).json({ error: 'The AI coach is unavailable right now.' });
    }
});

router.post('/study/ask', requireLogin, limiter, async (req, res) => {
    try {
        const userId = req.session.userId;
        const message = String((req.body && req.body.message) || '').trim().slice(0, 500);
        if (!message) return res.status(400).json({ error: 'Type a question first.' });
        const attemptId = parseInt(req.body && req.body.attemptId, 10);
        const courseId = parseInt(req.body && req.body.courseId, 10);
        let context = null;
        if (attemptId) {
            if (await completedAttempt(attemptId, userId)) context = await getCoachContext(attemptId);
        } else if (courseId) {
            const course = await get(
                `SELECT c.id, c.name FROM courses c
                 WHERE c.id = ? AND (c.owner_id = ? OR EXISTS (
                     SELECT 1 FROM class_courses cc JOIN class_members cm ON cm.class_id = cc.class_id
                     WHERE cc.course_id = c.id AND cm.user_id = ?))`,
                [courseId, userId, userId]
            );
            if (course) context = { course, mastery: await getCourseMastery(userId, courseId) };
        }
        if (!context) return res.status(404).json({ error: 'Nothing to coach on yet.' });
        const settings = await getSettings(userId);
        res.json({ text: await answerCoachQuestion({ message, context, style: settings.explanation_style }) });
    } catch (err) {
        console.error('Coach question error:', err.message);
        res.status(500).json({ error: 'The AI coach is unavailable right now.' });
    }
});

module.exports = router;
