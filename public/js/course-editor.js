/**
 * Single-page course editor: a grid of tiles, each opening a modal.
 * All data comes from /courses/:id/editor/* (JSON). Text is always inserted with
 * textContent / value, never as HTML.
 */
(function () {
    'use strict';

    var root = document.getElementById('course-editor');
    if (!root) return;

    var cid = root.dataset.courseId;
    var base = '/courses/' + cid + '/editor';
    var apiBase = '/api/courses/' + cid;
    var timeOptions = (root.dataset.timeOptions || '15,30,60').split(',').map(Number);
    var state = null;
    var current = null; // { name, dialog, body }
    var ui = {
        tasks: { editing: null },
        units: { editing: null },
        vocab: { editing: null, filter: '' },
        questions: { taskId: null, editing: null, list: null, filter: '' },
        quizzes: { editing: null, items: null }
    };

    // ---------- helpers ----------

    function h(tag, props, kids) {
        var el = document.createElement(tag);
        Object.keys(props || {}).forEach(function (k) {
            var v = props[k];
            if (v == null || v === false) return;
            if (k === 'class') el.className = v;
            else if (k === 'text') el.textContent = v;
            else if (k === 'value') el.value = v;
            else if (k.indexOf('on') === 0) el.addEventListener(k.slice(2), v);
            else if (v === true) el.setAttribute(k, '');
            else el.setAttribute(k, v);
        });
        (kids || []).forEach(function (kid) {
            if (kid == null || kid === false) return;
            el.appendChild(typeof kid === 'string' ? document.createTextNode(kid) : kid);
        });
        return el;
    }

    function request(method, url, body) {
        var opts = { method: method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
        if (body !== undefined) {
            opts.headers['Content-Type'] = 'application/json';
            opts.body = JSON.stringify(body);
        }
        return fetch(url, opts).then(function (res) {
            return res.json().catch(function () { return {}; }).then(function (data) {
                if (!res.ok || data.ok === false) throw new Error(data.error || data.message || 'Request failed');
                return data;
            });
        });
    }

    var toastTimer;
    function toast(msg, isError) {
        var el = document.getElementById('ce-toast');
        if (!el) return;
        el.textContent = msg;
        el.classList.toggle('ce-ok', !isError);
        el.hidden = false;
        if (current) {
            var inDialog = current.dialog.querySelector('.ce-dialog-status');
            if (inDialog) {
                inDialog.textContent = msg;
                inDialog.classList.toggle('is-error', !!isError);
            }
        }
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            el.hidden = true;
            if (current) {
                var s = current.dialog.querySelector('.ce-dialog-status');
                if (s) s.textContent = '';
            }
        }, 4000);
    }

    // Run a request, then reload state and repaint. Errors are shown, not thrown.
    function act(promise, okMessage) {
        return promise.then(function (data) {
            if (okMessage) toast(okMessage, false);
            return load().then(function () { return data; });
        }).catch(function (err) {
            toast(err.message || 'Something went wrong', true);
            return null;
        });
    }

    function confirmThen(message, fn) {
        if (window.confirm(message)) fn();
    }

    function stripMd(s) {
        return String(s || '').replace(/[*_`#>\[\]]/g, '').replace(/\s+/g, ' ').trim();
    }

    function clip(s, n) {
        s = stripMd(s);
        return s.length > n ? s.slice(0, n - 1) + '…' : s;
    }

    function plural(n, word) {
        return n + ' ' + word + (n === 1 ? '' : 's');
    }

    function field(label, control) {
        return h('label', { class: 'ce-field' }, [h('span', { text: label }), control]);
    }

    function btn(label, onclick, cls, type) {
        return h('button', { type: type || 'button', class: 'btn btn-small ' + (cls || ''), text: label, onclick: onclick });
    }

    function moveButtons(list, index, kind) {
        function move(dir) {
            var ids = list.map(function (x) { return x.id; });
            var j = index + dir;
            if (j < 0 || j >= ids.length) return;
            var tmp = ids[index]; ids[index] = ids[j]; ids[j] = tmp;
            act(request('PUT', apiBase + '/' + kind + '/reorder', { ids: ids }));
        }
        var up = btn('▲', function () { move(-1); }, 'btn-ghost ce-move');
        var down = btn('▼', function () { move(1); }, 'btn-ghost ce-move');
        up.title = 'Move up'; down.title = 'Move down';
        up.setAttribute('aria-label', 'Move up'); down.setAttribute('aria-label', 'Move down');
        up.disabled = index === 0;
        down.disabled = index === list.length - 1;
        return h('span', { class: 'ce-move-group' }, [up, down]);
    }

    function empty(title, hint) {
        return h('div', { class: 'dashboard-empty' }, [h('h3', { text: title }), h('p', { text: hint })]);
    }

    function checklist(items, selected, labelOf) {
        var wrap = h('div', { class: 'ce-checklist' });
        if (!items.length) wrap.appendChild(h('p', { class: 'text-muted', text: 'Nothing to choose from yet.' }));
        items.forEach(function (item) {
            var box = h('input', { type: 'checkbox', value: item.id });
            box.checked = selected.indexOf(item.id) !== -1;
            wrap.appendChild(h('label', { class: 'ce-check' }, [box, h('span', { text: labelOf(item) })]));
        });
        wrap.values = function () {
            return Array.prototype.map.call(wrap.querySelectorAll('input:checked'), function (i) { return parseInt(i.value, 10); });
        };
        return wrap;
    }

    // ---------- panels ----------

    var panels = {};

    // Tasks
    panels.tasks = {
        title: 'Learning tasks', icon: '✓',
        render: function (body) {
            var u = ui.tasks;
            body.appendChild(h('div', { class: 'ce-toolbar' }, [
                h('p', { class: 'text-muted', text: 'A task is a learning target. Questions belong to tasks.' }),
                btn('+ New task', function () { u.editing = 'new'; repaint(); })
            ]));
            if (u.editing === 'new') body.appendChild(taskForm(null));
            if (!state.tasks.length && u.editing !== 'new') {
                body.appendChild(empty('No tasks yet', 'Create a task to start collecting questions.'));
            }
            state.tasks.forEach(function (t, i) {
                body.appendChild(h('div', { class: 'ce-item' }, [
                    h('div', { class: 'ce-row' }, [
                        h('span', { class: 'unit-order', text: String(i + 1) }),
                        h('div', { class: 'ce-row-copy' }, [
                            h('strong', { text: t.name }),
                            t.target ? h('small', { text: clip(t.target, 90) }) : null
                        ]),
                        h('span', { class: 'chip', text: plural(t.question_count, 'question') }),
                        moveButtons(state.tasks, i, 'tasks'),
                        btn('Questions', function () { openQuestions(t.id); }, 'btn-ghost'),
                        btn(u.editing === t.id ? 'Close' : 'Edit', function () { u.editing = u.editing === t.id ? null : t.id; repaint(); }, 'btn-ghost')
                    ]),
                    u.editing === t.id ? taskForm(t) : null
                ]));
            });
        }
    };

    function taskForm(t) {
        var name = h('input', { type: 'text', value: t ? t.name : '', required: true, maxlength: '200' });
        var target = h('textarea', { rows: '2' }); target.value = t ? (t.target || '') : '';
        var desc = h('textarea', { rows: '3' }); desc.value = t ? (t.description || '') : '';
        var form = h('form', { class: 'ce-form', onsubmit: function (e) {
            e.preventDefault();
            var payload = { name: name.value, target: target.value, description: desc.value };
            var p = t ? request('PUT', base + '/tasks/' + t.id, payload) : request('POST', base + '/tasks', payload);
            act(p, t ? 'Task saved' : 'Task created').then(function (d) { if (d) { ui.tasks.editing = null; repaint(); } });
        } }, [
            field('Name', name),
            field('Target (what students should be able to do)', target),
            field('Description', desc),
            h('div', { class: 'ce-actions' }, [
                btn(t ? 'Save task' : 'Create task', null, '', 'submit'),
                btn('Cancel', function () { ui.tasks.editing = null; repaint(); }, 'btn-ghost'),
                t ? btn('Delete task', function () {
                    confirmThen('Delete this task and all ' + t.question_count + ' of its questions? This cannot be undone.', function () {
                        act(request('DELETE', base + '/tasks/' + t.id), 'Task deleted').then(function () { ui.tasks.editing = null; repaint(); });
                    });
                }, 'btn-danger ce-push') : null
            ])
        ]);
        return form;
    }

    // Units
    panels.units = {
        title: 'Units', icon: '▤',
        render: function (body) {
            var u = ui.units;
            body.appendChild(h('div', { class: 'ce-toolbar' }, [
                h('p', { class: 'text-muted', text: 'Units group tasks and vocabulary into chapters.' }),
                btn('+ New unit', function () { u.editing = 'new'; repaint(); })
            ]));
            if (u.editing === 'new') body.appendChild(unitForm(null));
            if (!state.units.length && u.editing !== 'new') body.appendChild(empty('No units yet', 'Create a unit, then choose which tasks and terms it covers.'));
            state.units.forEach(function (unit, i) {
                body.appendChild(h('div', { class: 'ce-item' }, [
                    h('div', { class: 'ce-row' }, [
                        h('span', { class: 'unit-order', text: String(i + 1) }),
                        h('div', { class: 'ce-row-copy' }, [
                            h('strong', { text: unit.name }),
                            h('small', { text: plural(unit.task_ids.length, 'task') + ' · ' + plural(unit.vocab_ids.length, 'term') })
                        ]),
                        moveButtons(state.units, i, 'units'),
                        btn(u.editing === unit.id ? 'Close' : 'Edit', function () { u.editing = u.editing === unit.id ? null : unit.id; repaint(); }, 'btn-ghost')
                    ]),
                    u.editing === unit.id ? unitForm(unit) : null
                ]));
            });
        }
    };

    function unitForm(unit) {
        var name = h('input', { type: 'text', value: unit ? unit.name : '', required: true, maxlength: '200' });
        var tasks = checklist(state.tasks, unit ? unit.task_ids : [], function (t) { return t.name; });
        var vocab = checklist(state.vocab, unit ? unit.vocab_ids : [], function (v) { return v.term; });
        return h('form', { class: 'ce-form', onsubmit: function (e) {
            e.preventDefault();
            var payload = { name: name.value, task_ids: tasks.values(), vocab_ids: vocab.values() };
            var p;
            if (unit) p = request('PUT', base + '/units/' + unit.id, payload);
            else p = request('POST', base + '/units', { name: name.value }).then(function (d) {
                return request('PUT', base + '/units/' + d.id, payload);
            });
            act(p, unit ? 'Unit saved' : 'Unit created').then(function (d) { if (d) { ui.units.editing = null; repaint(); } });
        } }, [
            field('Name', name),
            h('div', { class: 'ce-two' }, [
                h('div', {}, [h('span', { class: 'ce-label', text: 'Tasks in this unit' }), tasks]),
                h('div', {}, [h('span', { class: 'ce-label', text: 'Vocabulary in this unit' }), vocab])
            ]),
            h('div', { class: 'ce-actions' }, [
                btn(unit ? 'Save unit' : 'Create unit', null, '', 'submit'),
                btn('Cancel', function () { ui.units.editing = null; repaint(); }, 'btn-ghost'),
                unit ? btn('Delete unit', function () {
                    confirmThen('Delete this unit? Its tasks and vocabulary are kept.', function () {
                        act(request('DELETE', base + '/units/' + unit.id), 'Unit deleted').then(function () { ui.units.editing = null; repaint(); });
                    });
                }, 'btn-danger ce-push') : null
            ])
        ]);
    }

    // Vocabulary
    panels.vocab = {
        title: 'Vocabulary', icon: 'Aa',
        render: function (body) {
            var u = ui.vocab;
            var search = h('input', { type: 'search', placeholder: 'Search terms', value: u.filter, 'aria-label': 'Search terms' });
            search.addEventListener('input', function () {
                u.filter = search.value;
                paintList();
            });
            body.appendChild(h('div', { class: 'ce-toolbar' }, [search, btn('+ New term', function () { u.editing = 'new'; repaint(); })]));
            if (u.editing === 'new') body.appendChild(vocabForm(null));
            var list = h('div', { class: 'ce-list' });
            body.appendChild(list);
            function paintList() {
                list.textContent = '';
                var q = u.filter.trim().toLowerCase();
                var terms = state.vocab.filter(function (v) {
                    return !q || v.term.toLowerCase().indexOf(q) !== -1 || (v.definition || '').toLowerCase().indexOf(q) !== -1;
                });
                if (!terms.length && u.editing !== 'new') list.appendChild(empty(state.vocab.length ? 'No matches' : 'No vocabulary yet', state.vocab.length ? 'Try a different search.' : 'Add terms and definitions for students.'));
                terms.forEach(function (v) {
                    list.appendChild(h('div', { class: 'ce-item' }, [
                        h('div', { class: 'ce-row' }, [
                            h('div', { class: 'ce-row-copy' }, [h('strong', { text: v.term }), v.definition ? h('small', { text: clip(v.definition, 120) }) : null]),
                            btn(u.editing === v.id ? 'Close' : 'Edit', function () { u.editing = u.editing === v.id ? null : v.id; repaint(); }, 'btn-ghost')
                        ]),
                        u.editing === v.id ? vocabForm(v) : null
                    ]));
                });
            }
            paintList();
        }
    };

    function vocabForm(v) {
        var term = h('input', { type: 'text', value: v ? v.term : '', required: true, maxlength: '200' });
        var def = h('textarea', { rows: '3' }); def.value = v ? (v.definition || '') : '';
        return h('form', { class: 'ce-form', onsubmit: function (e) {
            e.preventDefault();
            var payload = { term: term.value, definition: def.value };
            var p = v ? request('PUT', base + '/vocab/' + v.id, payload) : request('POST', base + '/vocab', payload);
            act(p, v ? 'Term saved' : 'Term added').then(function (d) { if (d) { ui.vocab.editing = null; repaint(); } });
        } }, [
            field('Term', term),
            field('Definition', def),
            h('div', { class: 'ce-actions' }, [
                btn(v ? 'Save term' : 'Add term', null, '', 'submit'),
                btn('Cancel', function () { ui.vocab.editing = null; repaint(); }, 'btn-ghost'),
                v ? btn('Delete term', function () {
                    confirmThen('Delete this term?', function () {
                        act(request('DELETE', base + '/vocab/' + v.id), 'Term deleted').then(function () { ui.vocab.editing = null; repaint(); });
                    });
                }, 'btn-danger ce-push') : null
            ])
        ]);
    }

    // Questions
    function openQuestions(taskId) {
        ui.questions.taskId = taskId;
        ui.questions.editing = null;
        ui.questions.list = null;
        openPanel('questions');
    }

    function loadQuestions() {
        var u = ui.questions;
        if (!u.taskId) return Promise.resolve();
        var wanted = u.taskId;
        return request('GET', base + '/tasks/' + wanted + '/questions').then(function (d) {
            if (u.taskId === wanted) { u.list = d.questions; repaint(); }
        }).catch(function (err) { toast(err.message, true); });
    }

    panels.questions = {
        title: 'Questions', icon: '?', wide: true,
        onOpen: function () {
            var u = ui.questions;
            if (!u.taskId && state.tasks.length) u.taskId = state.tasks[0].id;
            if (u.taskId && !u.list) loadQuestions();
        },
        render: function (body) {
            var u = ui.questions;
            if (!state.tasks.length) {
                body.appendChild(empty('Create a task first', 'Questions are organized under learning tasks.'));
                return;
            }
            if (!state.tasks.some(function (t) { return t.id === u.taskId; })) u.taskId = state.tasks[0].id;
            var select = h('select', { 'aria-label': 'Task' }, state.tasks.map(function (t, i) {
                var o = h('option', { value: t.id, text: (i + 1) + '. ' + t.name + ' (' + t.question_count + ')' });
                if (t.id === u.taskId) o.selected = true;
                return o;
            }));
            select.addEventListener('change', function () {
                u.taskId = parseInt(select.value, 10); u.list = null; u.editing = null; u.filter = '';
                repaint(); loadQuestions();
            });
            var search = h('input', { type: 'search', placeholder: 'Search prompts', value: u.filter, 'aria-label': 'Search prompts' });
            search.addEventListener('input', function () { u.filter = search.value; paintList(); });
            body.appendChild(h('div', { class: 'ce-toolbar' }, [select, search, btn('+ New question', function () { u.editing = 'new'; repaint(); })]));
            if (u.editing === 'new') body.appendChild(questionForm(null));
            var list = h('div', { class: 'ce-list' });
            body.appendChild(list);
            function paintList() {
                list.textContent = '';
                if (!u.list) { list.appendChild(h('p', { class: 'text-muted', text: 'Loading…' })); return; }
                var q = u.filter.trim().toLowerCase();
                var rows = u.list.filter(function (x) { return !q || x.prompt.toLowerCase().indexOf(q) !== -1; });
                if (!rows.length && u.editing !== 'new') list.appendChild(empty(u.list.length ? 'No matches' : 'No questions yet', u.list.length ? 'Try a different search.' : 'Add one by hand, or generate some with Qarma.'));
                rows.forEach(function (x) {
                    var n = u.list.indexOf(x) + 1;
                    list.appendChild(h('div', { class: 'ce-item' }, [
                        h('div', { class: 'ce-row' }, [
                            h('span', { class: 'tile-badge', text: String(n) }),
                            h('div', { class: 'ce-row-copy' }, [
                                h('strong', { text: clip(x.prompt, 110) }),
                                h('small', { text: '✓ ' + clip(x.answers[x.correct_index] || x.correct_answer, 80) })
                            ]),
                            h('span', { class: 'chip', text: (x.time || 30) + 's' }),
                            btn(u.editing === x.id ? 'Close' : 'Edit', function () { u.editing = u.editing === x.id ? null : x.id; repaint(); }, 'btn-ghost')
                        ]),
                        u.editing === x.id ? questionForm(x) : null
                    ]));
                });
            }
            paintList();
        }
    };

    function questionForm(q) {
        var u = ui.questions;
        var prompt = h('textarea', { rows: '3', required: true }); prompt.value = q ? q.prompt : '';
        var answers = h('textarea', { rows: '4', placeholder: 'One answer per line' }); answers.value = q ? q.answers.join('\n') : '';
        var time = h('select', {}, timeOptions.map(function (t) {
            var o = h('option', { value: t, text: t + ' seconds' });
            if ((q && q.time === t) || (!q && t === 30) || (q && !q.time && t === 30)) o.selected = true;
            return o;
        }));
        var correct = q ? q.correct_index : 0;
        var radios = h('div', { class: 'ce-radios' });
        var preview = h('div', { class: 'prompt-preview markdown-body' });

        function lines() { return answers.value.split(/\r?\n/).map(function (s) { return s.trim(); }).filter(Boolean); }
        function paintRadios() {
            var list = lines();
            if (correct >= list.length) correct = 0;
            radios.textContent = '';
            if (!list.length) { radios.appendChild(h('p', { class: 'text-muted', text: 'Type answers above, then mark the correct one.' })); return; }
            list.forEach(function (a, i) {
                var r = h('input', { type: 'radio', name: 'ce-correct-' + (q ? q.id : 'new'), value: i });
                r.checked = i === correct;
                r.addEventListener('change', function () { correct = i; });
                radios.appendChild(h('label', { class: 'ce-check' }, [r, h('span', { text: a })]));
            });
        }
        function paintPreview() {
            if (!prompt.value.trim()) { preview.textContent = 'Preview will appear here'; preview.classList.add('is-empty'); return; }
            preview.classList.remove('is-empty');
            if (window.Markdown && window.Markdown.render) window.Markdown.render(preview, prompt.value);
            else preview.textContent = prompt.value;
        }
        answers.addEventListener('input', paintRadios);
        prompt.addEventListener('input', paintPreview);
        paintRadios(); paintPreview();

        return h('form', { class: 'ce-form', onsubmit: function (e) {
            e.preventDefault();
            var payload = { prompt: prompt.value, answers: lines(), correct_index: correct, time: parseInt(time.value, 10) };
            var p = q ? request('PUT', base + '/questions/' + q.id, payload) : request('POST', base + '/tasks/' + u.taskId + '/questions', payload);
            act(p, q ? 'Question saved' : 'Question added').then(function (d) {
                if (d) { u.editing = null; u.list = null; loadQuestions(); }
            });
        } }, [
            field('Prompt (Markdown supported)', prompt),
            h('div', { class: 'prompt-preview-wrap' }, [h('div', { class: 'prompt-preview-caption', text: 'Preview' }), preview]),
            field('Answers', answers),
            h('div', {}, [h('span', { class: 'ce-label', text: 'Correct answer' }), radios]),
            field('Time limit', time),
            h('div', { class: 'ce-actions' }, [
                btn(q ? 'Save question' : 'Add question', null, '', 'submit'),
                btn('Cancel', function () { u.editing = null; repaint(); }, 'btn-ghost'),
                q ? btn('Mark bad', function () {
                    var reason = window.prompt('Why is this question bad? (helps the AI avoid similar mistakes)', '');
                    if (reason === null) return;
                    act(request('POST', '/courses/' + cid + '/tasks/' + u.taskId + '/questions/' + q.id + '/quality', { quality: 'bad', reason: reason }), 'Marked as bad')
                        .then(function () { u.editing = null; u.list = null; loadQuestions(); });
                }, 'btn-ghost ce-push') : null,
                q ? btn('Delete', function () {
                    confirmThen('Delete this question?', function () {
                        act(request('DELETE', base + '/questions/' + q.id), 'Question deleted').then(function () { u.editing = null; u.list = null; loadQuestions(); });
                    });
                }, 'btn-danger') : null
            ])
        ]);
    }

    // Quizzes
    function loadQuizItems(id) {
        ui.quizzes.items = null;
        return request('GET', base + '/quizzes/' + id + '/items').then(function (d) {
            if (ui.quizzes.editing === id) { ui.quizzes.items = d.items; repaint(); }
        }).catch(function (err) { toast(err.message, true); });
    }

    panels.quizzes = {
        title: 'Quizzes', icon: '✎',
        render: function (body) {
            var u = ui.quizzes;
            body.appendChild(h('div', { class: 'ce-toolbar' }, [
                h('p', { class: 'text-muted', text: 'Assemble quizzes from course, unit or task questions.' }),
                btn('+ New quiz', function () { u.editing = 'new'; repaint(); })
            ]));
            if (u.editing === 'new') body.appendChild(quizForm(null));
            if (!state.quizzes.length && u.editing !== 'new') body.appendChild(empty('No quizzes yet', 'Create a quiz, then add questions to it.'));
            state.quizzes.forEach(function (z, i) {
                body.appendChild(h('div', { class: 'ce-item' }, [
                    h('div', { class: 'ce-row' }, [
                        h('span', { class: 'unit-order', text: String(i + 1) }),
                        h('div', { class: 'ce-row-copy' }, [h('strong', { text: z.name })]),
                        h('span', { class: 'chip', text: plural(z.question_count, 'question') }),
                        moveButtons(state.quizzes, i, 'quizzes'),
                        btn(u.editing === z.id ? 'Close' : 'Edit', function () {
                            if (u.editing === z.id) { u.editing = null; repaint(); return; }
                            u.editing = z.id; u.items = null; repaint(); loadQuizItems(z.id);
                        }, 'btn-ghost')
                    ]),
                    u.editing === z.id ? quizForm(z) : null
                ]));
            });
        }
    };

    function quizForm(z) {
        var u = ui.quizzes;
        var name = h('input', { type: 'text', value: z ? z.name : '', required: true, maxlength: '200' });
        var parts = [];
        var form = h('form', { class: 'ce-form', onsubmit: function (e) {
            e.preventDefault();
            var p = z ? request('PUT', base + '/quizzes/' + z.id, { name: name.value }) : request('POST', base + '/quizzes', { name: name.value });
            act(p, z ? 'Quiz saved' : 'Quiz created').then(function (d) {
                if (!d) return;
                if (z) { u.editing = null; repaint(); } else { u.editing = d.id; u.items = null; repaint(); loadQuizItems(d.id); }
            });
        } }, [field('Name', name), h('div', { class: 'ce-actions' }, [
            btn(z ? 'Save name' : 'Create quiz', null, '', 'submit'),
            btn('Cancel', function () { u.editing = null; repaint(); }, 'btn-ghost'),
            z ? btn('Delete quiz', function () {
                confirmThen('Delete this quiz and its assigned questions? This cannot be undone.', function () {
                    act(request('DELETE', base + '/quizzes/' + z.id), 'Quiz deleted').then(function () { u.editing = null; repaint(); });
                });
            }, 'btn-danger ce-push') : null
        ])]);
        parts.push(form);
        if (!z) return form;

        // Questions currently in the quiz
        var qBox = h('div', { class: 'ce-subsection' }, [h('h4', { text: 'Questions in this quiz' })]);
        if (!u.items) qBox.appendChild(h('p', { class: 'text-muted', text: 'Loading…' }));
        else if (!u.items.length) qBox.appendChild(h('p', { class: 'text-muted', text: 'No questions yet. Add some below.' }));
        else {
            var ol = h('ol', { class: 'ce-quiz-items' });
            u.items.forEach(function (item) {
                ol.appendChild(h('li', {}, [
                    h('span', { text: clip(item.prompt, 120) }),
                    btn('Remove', function () {
                        act(request('DELETE', base + '/quizzes/' + z.id + '/items/' + item.id)).then(function () { loadQuizItems(z.id); });
                    }, 'btn-ghost')
                ]));
            });
            qBox.appendChild(ol);
        }

        // Add questions
        var type = h('select', {}, [h('option', { value: 'course', text: 'Whole course' }), h('option', { value: 'unit', text: 'Unit' }), h('option', { value: 'task', text: 'Task' })]);
        var unitSel = h('select', {}, state.units.map(function (x) { return h('option', { value: x.id, text: x.name }); }));
        var taskSel = h('select', {}, state.tasks.map(function (x) { return h('option', { value: x.id, text: x.name }); }));
        var mode = h('select', {}, [h('option', { value: 'all', text: 'All questions' }), h('option', { value: 'random', text: 'Random selection' })]);
        var count = h('input', { type: 'number', min: '1', value: '10' });
        var unitField = field('Unit', unitSel), taskField = field('Task', taskSel), countField = field('How many', count);
        function sync() {
            unitField.hidden = type.value !== 'unit';
            taskField.hidden = type.value !== 'task';
            countField.hidden = mode.value !== 'random';
        }
        type.addEventListener('change', sync); mode.addEventListener('change', sync); sync();
        var add = h('form', { class: 'ce-form ce-inline-form', onsubmit: function (e) {
            e.preventDefault();
            var sourceId = type.value === 'course' ? cid : (type.value === 'unit' ? unitSel.value : taskSel.value);
            act(request('POST', base + '/quizzes/' + z.id + '/items', {
                source_type: type.value, source_id: parseInt(sourceId, 10), pick_mode: mode.value, count: parseInt(count.value, 10) || 10
            }), 'Questions added').then(function (d) { if (d) loadQuizItems(z.id); });
        } }, [
            h('h4', { text: 'Add questions' }),
            h('div', { class: 'ce-three' }, [field('From', type), unitField, taskField, field('Pick', mode), countField]),
            h('div', { class: 'ce-actions' }, [btn('Add to quiz', null, '', 'submit')])
        ]);

        // Exports (logo beside each format's button)
        function logo(file, style) {
            return h('img', { src: '/images/' + file, alt: '', width: '40', height: '40', style: style || null });
        }
        function exportItem(logos, cls, path, label) {
            return h('div', { class: 'ce-export' }, [
                h('span', { class: 'ce-export-logos' }, logos),
                h('a', { class: 'btn btn-small ' + cls, href: '/courses/' + cid + '/quizzes/' + z.id + '/' + path, text: label })
            ]);
        }
        var exp = h('div', { class: 'ce-subsection' }, [
            h('h4', { text: 'Export' }),
            h('div', { class: 'ce-exports' }, [
                exportItem([logo('blackboard.png', 'border-radius: 0'), logo('schoology.png')], 'btn-schoology', 'export', '▲ Blackboard/Schoology QTI'),
                exportItem([logo('kahoot.png')], 'btn-kahoot', 'export-kahoot', '▲ Kahoot XLSX'),
                exportItem([logo('gimkit.jpg')], 'btn-gimkit', 'export-gimkit', '▲ Gimkit CSV'),
                exportItem([logo('blooket.png')], 'btn-blooket', 'export-blooket', '▲ Blooket CSV')
            ])
        ]);
        return h('div', {}, [form, qBox, add, exp]);
    }

    // Import / export
    panels.transfer = {
        title: 'Import & export', icon: '⇅',
        render: function (body) {
            body.appendChild(h('div', { class: 'ce-transfer' }, [
                h('div', { class: 'ce-item ce-pad' }, [
                    h('h4', { text: 'Import from Excel or CSV' }),
                    h('p', { class: 'text-muted', text: 'The template has three sheets: Courses/Units/Tasks, Vocabulary, and Questions. Upload a filled-in workbook and choose which parts to import. Nothing changes until you confirm on the next screen.' }),
                    h('p', {}, [
                        h('a', { href: '/upload_template.xlsx', download: '', text: 'Download template (upload_template.xlsx)' }),
                        document.createTextNode(' · '),
                        h('a', { href: '/10th_import.xlsx', download: '', text: 'Example: 10th Grade Python (10th_import.xlsx)' })
                    ]),
                    h('form', { class: 'ce-form', method: 'post', action: '/courses/' + cid + '/import', enctype: 'multipart/form-data' }, [
                        field('Template file (.xlsx)', h('input', { type: 'file', name: 'file', accept: '.xlsx', required: true })),
                        h('div', { class: 'ce-actions' }, [btn('Upload & scan', null, '', 'submit')])
                    ])
                ]),
                h('div', { class: 'ce-item ce-pad' }, [
                    h('h4', { text: 'Export to Excel' }),
                    h('p', { class: 'text-muted', text: 'Download this course as a spreadsheet to edit offline or copy to another course.' }),
                    h('a', { class: 'btn btn-small btn-excel', href: '/courses/' + cid + '/export-template', text: '▲ Export to Excel' })
                ])
            ]));
        }
    };

    // Settings
    panels.settings = {
        title: 'Course settings', icon: '⚙',
        render: function (body) {
            var name = h('input', { type: 'text', value: state.course.name, required: true, maxlength: '200' });
            body.appendChild(h('form', { class: 'ce-form', onsubmit: function (e) {
                e.preventDefault();
                act(request('PUT', base + '/course', { name: name.value }), 'Course renamed');
            } }, [
                field('Course name', name),
                h('div', { class: 'ce-actions' }, [btn('Save name', null, '', 'submit')])
            ]));
            var del = h('form', { method: 'post', action: '/courses/' + cid + '/delete', class: 'ce-item ce-pad ce-danger-zone', onsubmit: function (e) {
                if (!window.confirm('Delete this course and all of its units, tasks, vocab, and quizzes? This cannot be undone.')) e.preventDefault();
            } }, [
                h('h4', { text: 'Delete course' }),
                h('p', { class: 'text-muted', text: 'Removes the course, its questions, and student mastery for it.' }),
                h('button', { type: 'submit', class: 'btn btn-small btn-danger', text: 'Delete course' })
            ]);
            body.appendChild(del);
        }
    };

    // ---------- dialog plumbing ----------

    function buildDialog(name) {
        var p = panels[name];
        var body = h('div', { class: 'ce-dialog-body' });
        var dialog = h('dialog', { class: 'ce-dialog' + (p.wide ? ' ce-wide' : ''), 'aria-label': p.title }, [
            h('header', { class: 'ce-dialog-head' }, [
                h('span', { class: 'dashboard-stat-icon', 'aria-hidden': 'true', text: p.icon }),
                h('h2', { text: p.title }),
                h('span', { class: 'ce-dialog-status', role: 'status', 'aria-live': 'polite' }),
                h('button', { type: 'button', class: 'ce-close', 'aria-label': 'Close', text: '×', onclick: function () { dialog.close(); } })
            ]),
            body
        ]);
        dialog.addEventListener('click', function (e) { if (e.target === dialog) dialog.close(); });
        dialog.addEventListener('close', function () {
            if (current && current.dialog === dialog) current = null;
            dialog.remove();
            document.body.classList.remove('ce-modal-open');
        });
        return { name: name, dialog: dialog, body: body };
    }

    function openPanel(name) {
        if (!state) return;
        if (current) current.dialog.close();
        current = buildDialog(name);
        document.body.appendChild(current.dialog);
        document.body.classList.add('ce-modal-open');
        current.dialog.showModal();
        if (panels[name].onOpen) panels[name].onOpen();
        repaint();
    }

    function repaint() {
        if (!current || !state) return;
        var body = current.body;
        var top = body.scrollTop;
        body.textContent = '';
        panels[current.name].render(body);
        body.scrollTop = top;
    }

    function paintTiles() {
        var counts = {
            tasks: state.tasks.length,
            units: state.units.length,
            vocab: state.vocab.length,
            questions: state.question_count,
            quizzes: state.quizzes.length
        };
        Object.keys(counts).forEach(function (k) {
            var el = root.querySelector('[data-count="' + k + '"]');
            if (el) el.textContent = counts[k];
        });
        var title = document.getElementById('ce-course-name');
        if (title) title.textContent = state.course.name;
    }

    function load() {
        return request('GET', base + '/state').then(function (data) {
            state = data;
            paintTiles();
            repaint();
        });
    }

    root.addEventListener('click', function (e) {
        var tile = e.target.closest('[data-open]');
        if (tile) openPanel(tile.dataset.open);
    });

    load().then(function () {
        var name = (window.location.hash || '').slice(1);
        if (panels[name]) openPanel(name);
    }).catch(function (err) { toast(err.message || 'Could not load course', true); });
})();
