/**
 * JSON endpoints behind the single-page course editor (GET /courses/:courseId/edit).
 * Mounted from routes/teacher.js at /courses/:courseId/editor, after the teacher guard.
 * Every handler is scoped to a course owned by the signed-in user and uses parameterized SQL.
 */
const express = require('express');
const { get, all, run } = require('../lib/db');
const { getQuestionTime, normalizeQuestionTime } = require('../lib/question-time-limit');

const router = express.Router({ mergeParams: true });

const GOOD = "COALESCE(q.quality, '') != 'bad'";

function fail(res, status, error) {
    return res.status(status).json({ ok: false, error });
}

function wrap(fn) {
    return (req, res, next) => Promise.resolve(fn(req, res, next)).catch((err) => {
        console.error('Course editor error:', err.message);
        if (!res.headersSent) fail(res, 500, 'Something went wrong');
    });
}

router.use(wrap(async (req, res, next) => {
    const courseId = parseInt(req.params.courseId, 10);
    const userId = req.session && req.session.userId;
    if (!courseId || !userId) return fail(res, 403, 'Not allowed');
    const course = await get('SELECT id, owner_id, name, is_public FROM courses WHERE id = ?', [courseId]);
    if (!course || course.owner_id !== parseInt(userId, 10)) return fail(res, 403, 'Not allowed');
    req.course = course;
    req.courseId = courseId;
    next();
}));

const text = (v) => (typeof v === 'string' ? v.trim() : '');
const intList = (v) => (Array.isArray(v) ? [...new Set(v.map((n) => parseInt(n, 10)).filter(Boolean))] : []);

function parseAnswers(answers) {
    if (Array.isArray(answers)) return answers.map((a) => String(a).trim()).filter(Boolean);
    if (typeof answers === 'string') return answers.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    return [];
}

async function nextOrder(table, courseId) {
    const row = await get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM ' + table + ' WHERE course_id = ?', [courseId]);
    return row.n;
}

async function ownedTask(courseId, id) {
    return get('SELECT id FROM tasks WHERE id = ? AND course_id = ?', [parseInt(id, 10), courseId]);
}

// ---------- state ----------

router.get('/state', wrap(async (req, res) => {
    const id = req.courseId;
    const [tasks, units, vocab, quizzes, unitTasks, unitVocab, quizCounts] = await Promise.all([
        all(
            `SELECT t.id, t.name, t.target, t.description, t.sort_order,
                    (SELECT COUNT(*) FROM questions q WHERE q.task_id = t.id AND ${GOOD}) AS question_count
             FROM tasks t WHERE t.course_id = ? ORDER BY t.sort_order, t.id`, [id]),
        all('SELECT id, name, sort_order FROM units WHERE course_id = ? ORDER BY sort_order, id', [id]),
        all('SELECT id, term, definition, sort_order FROM vocab_terms WHERE course_id = ? ORDER BY term COLLATE NOCASE', [id]),
        all('SELECT id, name, sort_order FROM quizzes WHERE course_id = ? ORDER BY sort_order, id', [id]),
        all('SELECT ut.unit_id, ut.task_id FROM unit_tasks ut JOIN units u ON u.id = ut.unit_id WHERE u.course_id = ? ORDER BY ut.sort_order', [id]),
        all('SELECT uv.unit_id, uv.vocab_term_id FROM unit_vocab uv JOIN units u ON u.id = uv.unit_id WHERE u.course_id = ? ORDER BY uv.sort_order', [id]),
        all(
            `SELECT qq.quiz_id, COUNT(*) AS c FROM quiz_questions qq
             JOIN quizzes z ON z.id = qq.quiz_id JOIN questions q ON q.id = qq.question_id
             WHERE z.course_id = ? AND ${GOOD} GROUP BY qq.quiz_id`, [id])
    ]);
    units.forEach((u) => {
        u.task_ids = unitTasks.filter((r) => r.unit_id === u.id).map((r) => r.task_id);
        u.vocab_ids = unitVocab.filter((r) => r.unit_id === u.id).map((r) => r.vocab_term_id);
    });
    quizzes.forEach((z) => {
        const row = quizCounts.find((r) => r.quiz_id === z.id);
        z.question_count = row ? row.c : 0;
    });
    res.json({
        ok: true,
        course: { id, name: req.course.name },
        tasks, units, vocab, quizzes,
        question_count: tasks.reduce((n, t) => n + t.question_count, 0)
    });
}));

// ---------- course ----------

router.put('/course', wrap(async (req, res) => {
    const name = text(req.body && req.body.name);
    if (!name) return fail(res, 400, 'Name is required');
    await run('UPDATE courses SET name = ? WHERE id = ?', [name, req.courseId]);
    res.json({ ok: true });
}));

// ---------- tasks ----------

router.post('/tasks', wrap(async (req, res) => {
    const b = req.body || {};
    const name = text(b.name);
    if (!name) return fail(res, 400, 'Name is required');
    const order = await nextOrder('tasks', req.courseId);
    const r = await run(
        'INSERT INTO tasks (course_id, name, target, description, sort_order) VALUES (?, ?, ?, ?, ?)',
        [req.courseId, name, text(b.target), text(b.description) || null, order]
    );
    res.status(201).json({ ok: true, id: r.lastID });
}));

router.put('/tasks/:tid', wrap(async (req, res) => {
    const b = req.body || {};
    const name = text(b.name);
    if (!name) return fail(res, 400, 'Name is required');
    if (!(await ownedTask(req.courseId, req.params.tid))) return fail(res, 404, 'Task not found');
    await run('UPDATE tasks SET name = ?, target = ?, description = ? WHERE id = ?',
        [name, text(b.target), text(b.description) || null, parseInt(req.params.tid, 10)]);
    res.json({ ok: true });
}));

router.delete('/tasks/:tid', wrap(async (req, res) => {
    const taskId = parseInt(req.params.tid, 10);
    if (!(await ownedTask(req.courseId, taskId))) return fail(res, 404, 'Task not found');
    await run('DELETE FROM quiz_questions WHERE question_id IN (SELECT id FROM questions WHERE task_id = ?)', [taskId]);
    await run('DELETE FROM questions WHERE task_id = ?', [taskId]);
    await run('DELETE FROM task_mastery WHERE course_id = ? AND task_id = ?', [req.courseId, taskId]);
    await run('DELETE FROM unit_tasks WHERE task_id = ?', [taskId]);
    await run('DELETE FROM tasks WHERE id = ?', [taskId]);
    res.json({ ok: true });
}));

// ---------- questions ----------

router.get('/tasks/:tid/questions', wrap(async (req, res) => {
    const taskId = parseInt(req.params.tid, 10);
    if (!(await ownedTask(req.courseId, taskId))) return fail(res, 404, 'Task not found');
    const rows = await all(
        `SELECT q.id, q.prompt, q.correct_answer, q.correct_index, q.answers, q.time
         FROM questions q WHERE q.task_id = ? AND ${GOOD} ORDER BY q.id`, [taskId]);
    res.json({
        ok: true,
        questions: rows.map((q) => ({ ...q, answers: JSON.parse(q.answers || '[]') }))
    });
}));

function questionFields(b) {
    const prompt = text(b.prompt);
    const answers = parseAnswers(b.answers);
    let idx = parseInt(b.correct_index, 10);
    if (!(idx >= 0 && idx < answers.length)) idx = 0;
    const time = normalizeQuestionTime(b.time, getQuestionTime(prompt, answers));
    return { prompt, answers, idx, correct: answers[idx] || '', time };
}

router.post('/tasks/:tid/questions', wrap(async (req, res) => {
    const taskId = parseInt(req.params.tid, 10);
    if (!(await ownedTask(req.courseId, taskId))) return fail(res, 404, 'Task not found');
    const f = questionFields(req.body || {});
    if (!f.prompt) return fail(res, 400, 'Prompt is required');
    if (f.answers.length < 2) return fail(res, 400, 'Add at least two answers');
    const r = await run(
        'INSERT INTO questions (task_id, prompt, correct_answer, correct_index, answers, time) VALUES (?, ?, ?, ?, ?, ?)',
        [taskId, f.prompt, f.correct, f.idx, JSON.stringify(f.answers), f.time]
    );
    res.status(201).json({ ok: true, id: r.lastID });
}));

router.put('/questions/:qid', wrap(async (req, res) => {
    const qid = parseInt(req.params.qid, 10);
    const owned = await get('SELECT q.id FROM questions q JOIN tasks t ON t.id = q.task_id WHERE q.id = ? AND t.course_id = ?', [qid, req.courseId]);
    if (!owned) return fail(res, 404, 'Question not found');
    const f = questionFields(req.body || {});
    if (!f.prompt) return fail(res, 400, 'Prompt is required');
    if (f.answers.length < 2) return fail(res, 400, 'Add at least two answers');
    await run('UPDATE questions SET prompt = ?, correct_answer = ?, correct_index = ?, answers = ?, time = ? WHERE id = ?',
        [f.prompt, f.correct, f.idx, JSON.stringify(f.answers), f.time, qid]);
    res.json({ ok: true });
}));

router.delete('/questions/:qid', wrap(async (req, res) => {
    const qid = parseInt(req.params.qid, 10);
    const owned = await get('SELECT q.id FROM questions q JOIN tasks t ON t.id = q.task_id WHERE q.id = ? AND t.course_id = ?', [qid, req.courseId]);
    if (!owned) return fail(res, 404, 'Question not found');
    await run('DELETE FROM quiz_questions WHERE question_id = ?', [qid]);
    await run('DELETE FROM questions WHERE id = ?', [qid]);
    res.json({ ok: true });
}));

// ---------- vocabulary ----------

router.post('/vocab', wrap(async (req, res) => {
    const b = req.body || {};
    const term = text(b.term);
    if (!term) return fail(res, 400, 'Term is required');
    const order = await nextOrder('vocab_terms', req.courseId);
    const r = await run('INSERT INTO vocab_terms (course_id, term, definition, sort_order) VALUES (?, ?, ?, ?)',
        [req.courseId, term, text(b.definition) || null, order]);
    res.status(201).json({ ok: true, id: r.lastID });
}));

router.put('/vocab/:vid', wrap(async (req, res) => {
    const b = req.body || {};
    const term = text(b.term);
    if (!term) return fail(res, 400, 'Term is required');
    const vid = parseInt(req.params.vid, 10);
    if (!(await get('SELECT id FROM vocab_terms WHERE id = ? AND course_id = ?', [vid, req.courseId]))) return fail(res, 404, 'Term not found');
    await run('UPDATE vocab_terms SET term = ?, definition = ? WHERE id = ?', [term, text(b.definition) || null, vid]);
    res.json({ ok: true });
}));

router.delete('/vocab/:vid', wrap(async (req, res) => {
    const vid = parseInt(req.params.vid, 10);
    if (!(await get('SELECT id FROM vocab_terms WHERE id = ? AND course_id = ?', [vid, req.courseId]))) return fail(res, 404, 'Term not found');
    await run('DELETE FROM unit_vocab WHERE vocab_term_id = ?', [vid]);
    await run('DELETE FROM vocab_terms WHERE id = ?', [vid]);
    res.json({ ok: true });
}));

// ---------- units ----------

async function syncUnitLinks(courseId, unitId, table, column, ownerTable, ids) {
    const valid = ids.length
        ? (await all(`SELECT id FROM ${ownerTable} WHERE course_id = ? AND id IN (${ids.map(() => '?').join(',')})`, [courseId, ...ids])).map((r) => r.id)
        : [];
    const wanted = ids.filter((id) => valid.includes(id));
    const current = (await all(`SELECT ${column} AS id FROM ${table} WHERE unit_id = ? ORDER BY sort_order`, [unitId])).map((r) => r.id);
    for (const id of current) {
        if (!wanted.includes(id)) await run(`DELETE FROM ${table} WHERE unit_id = ? AND ${column} = ?`, [unitId, id]);
    }
    let order = (await get(`SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM ${table} WHERE unit_id = ?`, [unitId])).n;
    for (const id of wanted) {
        if (!current.includes(id)) await run(`INSERT OR IGNORE INTO ${table} (unit_id, ${column}, sort_order) VALUES (?, ?, ?)`, [unitId, id, order++]);
    }
}

router.post('/units', wrap(async (req, res) => {
    const name = text(req.body && req.body.name);
    if (!name) return fail(res, 400, 'Name is required');
    const order = await nextOrder('units', req.courseId);
    const r = await run('INSERT INTO units (course_id, name, sort_order) VALUES (?, ?, ?)', [req.courseId, name, order]);
    res.status(201).json({ ok: true, id: r.lastID });
}));

router.put('/units/:uid', wrap(async (req, res) => {
    const b = req.body || {};
    const uid = parseInt(req.params.uid, 10);
    if (!(await get('SELECT id FROM units WHERE id = ? AND course_id = ?', [uid, req.courseId]))) return fail(res, 404, 'Unit not found');
    if (b.name !== undefined) {
        const name = text(b.name);
        if (!name) return fail(res, 400, 'Name is required');
        await run('UPDATE units SET name = ? WHERE id = ?', [name, uid]);
    }
    if (Array.isArray(b.task_ids)) await syncUnitLinks(req.courseId, uid, 'unit_tasks', 'task_id', 'tasks', intList(b.task_ids));
    if (Array.isArray(b.vocab_ids)) await syncUnitLinks(req.courseId, uid, 'unit_vocab', 'vocab_term_id', 'vocab_terms', intList(b.vocab_ids));
    res.json({ ok: true });
}));

router.delete('/units/:uid', wrap(async (req, res) => {
    const uid = parseInt(req.params.uid, 10);
    if (!(await get('SELECT id FROM units WHERE id = ? AND course_id = ?', [uid, req.courseId]))) return fail(res, 404, 'Unit not found');
    await run('DELETE FROM units WHERE id = ?', [uid]);
    res.json({ ok: true });
}));

// ---------- quizzes ----------

async function ownedQuiz(courseId, id) {
    return get('SELECT id, name FROM quizzes WHERE id = ? AND course_id = ?', [parseInt(id, 10), courseId]);
}

router.post('/quizzes', wrap(async (req, res) => {
    const name = text(req.body && req.body.name);
    if (!name) return fail(res, 400, 'Name is required');
    const order = await nextOrder('quizzes', req.courseId);
    const r = await run('INSERT INTO quizzes (course_id, name, sort_order) VALUES (?, ?, ?)', [req.courseId, name, order]);
    res.status(201).json({ ok: true, id: r.lastID });
}));

router.put('/quizzes/:qid', wrap(async (req, res) => {
    const name = text(req.body && req.body.name);
    if (!name) return fail(res, 400, 'Name is required');
    if (!(await ownedQuiz(req.courseId, req.params.qid))) return fail(res, 404, 'Quiz not found');
    await run('UPDATE quizzes SET name = ? WHERE id = ?', [name, parseInt(req.params.qid, 10)]);
    res.json({ ok: true });
}));

router.delete('/quizzes/:qid', wrap(async (req, res) => {
    if (!(await ownedQuiz(req.courseId, req.params.qid))) return fail(res, 404, 'Quiz not found');
    await run('DELETE FROM quizzes WHERE id = ?', [parseInt(req.params.qid, 10)]);
    res.json({ ok: true });
}));

router.get('/quizzes/:qid/items', wrap(async (req, res) => {
    const quizId = parseInt(req.params.qid, 10);
    if (!(await ownedQuiz(req.courseId, quizId))) return fail(res, 404, 'Quiz not found');
    const items = await all(
        `SELECT qq.id, q.prompt, q.answers, q.correct_index
         FROM quiz_questions qq
         JOIN questions q ON q.id = qq.question_id
         JOIN tasks t ON t.id = q.task_id
         WHERE qq.quiz_id = ? AND t.course_id = ? AND ${GOOD}
         ORDER BY qq.sort_order`, [quizId, req.courseId]);
    res.json({ ok: true, items: items.map((i) => ({ ...i, answers: JSON.parse(i.answers || '[]') })) });
}));

router.post('/quizzes/:qid/items', wrap(async (req, res) => {
    const quizId = parseInt(req.params.qid, 10);
    if (!(await ownedQuiz(req.courseId, quizId))) return fail(res, 404, 'Quiz not found');
    const { source_type, source_id, pick_mode, count } = req.body || {};
    if (!['course', 'unit', 'task'].includes(source_type) || !parseInt(source_id, 10)) return fail(res, 400, 'Choose a source');
    const { pickQuestionsForSource } = require('../lib/quiz-resolve');
    const mode = pick_mode === 'random' ? 'random' : 'all';
    const questions = await pickQuestionsForSource(source_type, parseInt(source_id, 10), req.courseId, mode, mode === 'random' ? (parseInt(count, 10) || 10) : null);
    if (!questions.length) return fail(res, 400, 'No questions to add');
    let order = (await get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS n FROM quiz_questions WHERE quiz_id = ?', [quizId])).n;
    for (const q of questions) {
        await run('INSERT INTO quiz_questions (quiz_id, question_id, sort_order) VALUES (?, ?, ?)', [quizId, q.id, order++]);
    }
    res.status(201).json({ ok: true, added: questions.length });
}));

router.delete('/quizzes/:qid/items/:itemId', wrap(async (req, res) => {
    const row = await get(
        'SELECT qq.id FROM quiz_questions qq JOIN quizzes z ON z.id = qq.quiz_id WHERE qq.id = ? AND qq.quiz_id = ? AND z.course_id = ?',
        [parseInt(req.params.itemId, 10), parseInt(req.params.qid, 10), req.courseId]);
    if (!row) return fail(res, 404, 'Quiz question not found');
    await run('DELETE FROM quiz_questions WHERE id = ?', [row.id]);
    res.json({ ok: true });
}));

module.exports = router;
