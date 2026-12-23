/**
 * Class editor: a grid of tiles, each opening a modal (courses, quizzes, students).
 * Data comes from /classes/:id/editor/* (JSON). Text is always inserted with
 * textContent / value, never as HTML.
 */
(function () {
    'use strict';

    var root = document.getElementById('class-editor');
    if (!root) return;

    var classId = root.dataset.classId;
    var base = '/classes/' + classId + '/editor';
    var state = null;
    var current = null; // { name, dialog, body }
    var firstLoad = true;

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
            var s = current.dialog.querySelector('.ce-dialog-status');
            if (s) { s.textContent = msg; s.classList.toggle('is-error', !!isError); }
        }
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () {
            el.hidden = true;
            if (current) {
                var s2 = current.dialog.querySelector('.ce-dialog-status');
                if (s2) s2.textContent = '';
            }
        }, 4000);
    }

    function act(promise, okMessage) {
        return promise.then(function (data) {
            if (okMessage) toast(okMessage, false);
            return load().then(function () { return data; });
        }).catch(function (err) {
            toast(err.message || 'Something went wrong', true);
            return null;
        });
    }

    function btn(label, onclick, cls, type) {
        return h('button', { type: type || 'button', class: 'btn btn-small ' + (cls || ''), text: label, onclick: onclick });
    }

    function field(label, control) {
        return h('label', { class: 'ce-field' }, [h('span', { text: label }), control]);
    }

    function empty(title, text) {
        return h('div', { class: 'ce-empty' }, [h('strong', { text: title }), h('p', { class: 'text-muted', text: text })]);
    }

    function pct(n) { return Math.round((n || 0) * 100); }

    function courseName(id) {
        var c = state.courses.filter(function (x) { return x.id === id; })[0];
        return c ? c.name : 'Course ' + id;
    }

    var INTENSITY = ['relaxed', 'standard', 'intense'];
    var INTENSITY_LABEL = { relaxed: 'Relaxed (5)', standard: 'Standard (10)', intense: 'Intense (20)' };

    var panels = {};

    // ---------- courses ----------
    panels.courses = {
        title: 'Courses', icon: '▤',
        render: function (body) {
            var assigned = state.assignedCourseIds;
            var unassigned = state.courses.filter(function (c) { return assigned.indexOf(c.id) < 0; });
            if (!state.courses.length) {
                body.appendChild(empty('No courses yet', "Create a course first, then assign it here."));
                return;
            }
            var sel = h('select', { required: true }, [h('option', { value: '', text: 'Select a course…' })].concat(
                unassigned.map(function (c) { return h('option', { value: String(c.id), text: c.name }); })
            ));
            body.appendChild(h('form', { class: 'ce-form ce-inline-form', onsubmit: function (e) {
                e.preventDefault();
                if (!sel.value) return;
                act(request('POST', base + '/courses', { action: 'assign', course_id: parseInt(sel.value, 10) }), 'Course assigned');
            } }, [field('Assign course', sel), h('div', { class: 'ce-actions' }, [btn('Assign', null, '', 'submit')])]));

            if (!assigned.length) body.appendChild(empty('Nothing assigned', 'Assigned courses appear here.'));
            state.courses.filter(function (c) { return assigned.indexOf(c.id) >= 0; }).forEach(function (c) {
                var cur = state.masteryIntensityByCourse[c.id] || 'standard';
                var label = h('span', { class: 'text-muted', text: INTENSITY_LABEL[cur] || INTENSITY_LABEL.standard });
                var slider = h('input', { type: 'range', min: '0', max: '2', step: '1', value: String(Math.max(0, INTENSITY.indexOf(cur))) });
                slider.addEventListener('input', function () { label.textContent = INTENSITY_LABEL[INTENSITY[slider.value]]; });
                slider.addEventListener('change', function () {
                    act(request('POST', base + '/courses', { action: 'set-intensity', course_id: c.id, mastery_intensity: INTENSITY[slider.value] }), 'Intensity saved');
                });
                var focused = state.classItem.focused_course_id === c.id;
                body.appendChild(h('div', { class: 'ce-item ce-pad' }, [
                    h('div', { class: 'ce-row' }, [
                        h('div', { class: 'ce-row-copy' }, [h('strong', { text: c.name }), focused ? h('small', { text: 'Focused course' }) : null]),
                        btn(focused ? 'Clear focus' : 'Focus', function () {
                            act(request('POST', base + '/focus', { course_id: focused ? null : c.id }), focused ? 'Focus cleared' : 'Course focused');
                        }, 'btn-ghost'),
                        btn('Unassign', function () {
                            if (window.confirm('Unassign this course? Student mastery for it in this class will be cleared.')) {
                                act(request('POST', base + '/courses', { action: 'unassign', course_id: c.id }), 'Course unassigned');
                            }
                        }, 'btn-secondary')
                    ]),
                    h('label', { class: 'ce-field' }, [h('span', { text: 'Mastery intensity' }), slider, label])
                ]));
            });
        }
    };

    // ---------- quizzes ----------
    panels.quizzes = {
        title: 'Quizzes', icon: '✎',
        render: function (body) {
            var assigned = state.assignedQuizIds;
            if (!state.quizzes.length) {
                body.appendChild(empty('No quizzes yet', 'Create quizzes inside your courses.'));
                return;
            }
            var unassigned = state.quizzes.filter(function (q) { return assigned.indexOf(q.id) < 0; });
            var sel = h('select', { required: true }, [h('option', { value: '', text: 'Select a quiz…' })].concat(
                unassigned.map(function (q) { return h('option', { value: String(q.id), text: q.name + ' — ' + courseName(q.course_id) }); })
            ));
            body.appendChild(h('form', { class: 'ce-form ce-inline-form', onsubmit: function (e) {
                e.preventDefault();
                if (!sel.value) return;
                act(request('POST', base + '/quizzes', { action: 'assign', quiz_id: parseInt(sel.value, 10) }), 'Quiz assigned');
            } }, [field('Assign quiz', sel), h('div', { class: 'ce-actions' }, [btn('Assign', null, '', 'submit')])]));

            if (!assigned.length) body.appendChild(empty('Nothing assigned', 'Assigned quizzes appear here.'));
            state.quizzes.filter(function (q) { return assigned.indexOf(q.id) >= 0; }).forEach(function (q) {
                body.appendChild(h('div', { class: 'ce-item' }, [h('div', { class: 'ce-row' }, [
                    h('div', { class: 'ce-row-copy' }, [h('strong', { text: q.name }), h('small', { text: courseName(q.course_id) })]),
                    btn('Unassign', function () { act(request('POST', base + '/quizzes', { action: 'unassign', quiz_id: q.id }), 'Quiz unassigned'); }, 'btn-secondary')
                ])]));
            });
        }
    };

    // ---------- students ----------
    function masteryTable(c) {
        var maxTasks = 0;
        (c.units || []).forEach(function (u) { maxTasks = Math.max(maxTasks, (u.tasks || []).length); });
        if (!maxTasks) return h('p', { class: 'text-muted', text: 'No mastery data yet for this course.' });
        var head = [h('th', { text: 'Unit' })];
        for (var i = 1; i <= maxTasks; i++) head.push(h('th', { text: 'Task ' + i }));
        var rows = (c.units || []).map(function (u) {
            var tasks = (u.tasks || []).slice().sort(function (a, b) {
                return ((a.taskOrder || 0) - (b.taskOrder || 0)) || (a.taskId - b.taskId);
            });
            var cells = [h('td', { text: u.name })];
            for (var j = 0; j < maxTasks; j++) {
                var t = tasks[j];
                if (!t) { cells.push(h('td', { text: '-' })); continue; }
                var p = pct(t.mastery);
                var fill = h('div', { class: 'mastery-bar-fill' });
                fill.style.width = p + '%';
                cells.push(h('td', { title: 'Task ' + (j + 1) + ': ' + t.taskName }, [h('div', { class: 'mastery-bar' }, [fill]), h('span', { text: p + '%' })]));
            }
            return h('tr', {}, cells);
        });
        return h('table', {}, [h('thead', {}, [h('tr', {}, head)]), h('tbody', {}, rows)]);
    }

    panels.students = {
        title: 'Students', icon: '☺', wide: true,
        render: function (body) {
            if (!state.studentMastery.length) {
                body.appendChild(empty('No students yet', 'No students are enrolled in this class yet.'));
                return;
            }
            var wrap = h('div', { class: 'quiz-list-accordion' });
            state.studentMastery.forEach(function (s) {
                var copy = h('button', { type: 'button', class: 'btn btn-small copy-id-btn', 'data-copy-text': String(s.formbarId || s.id), title: 'Copy student ID to clipboard', 'aria-label': 'Copy student ID to clipboard', text: '🗐', onclick: function (e) { e.stopPropagation(); } });
                var summary = h('summary', { class: 'quiz-list-summary' }, [
                    copy,
                    h('span', { class: 'quiz-list-name', text: s.name }),
                    h('span', { class: 'quiz-list-meta', text: (s.isActive === false ? 'No longer in class · ' : '') + 'Overall mastery: ' + pct(s.overallMastery) + '%' })
                ]);
                var content = h('div', { class: 'quiz-list-content' });
                if (!s.courses || !s.courses.length) content.appendChild(h('p', { class: 'text-muted', text: 'No mastery data yet for this student.' }));
                (s.courses || []).forEach(function (c) {
                    content.appendChild(h('section', { class: 'student-course-mastery' }, [
                        h('h3', {}, [h('span', { text: c.name }), h('span', { class: 'quiz-list-meta', text: ' Course mastery: ' + pct(c.overallMastery) + '%' })]),
                        masteryTable(c)
                    ]));
                });
                wrap.appendChild(h('details', { class: 'quiz-list-details' + (s.isActive === false ? ' is-archived' : '') }, [summary, content]));
            });
            body.appendChild(wrap);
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
        if (!state || !panels[name]) return;
        if (current) current.dialog.close();
        current = buildDialog(name);
        document.body.appendChild(current.dialog);
        document.body.classList.add('ce-modal-open');
        current.dialog.showModal();
        repaint();
    }

    function repaint() {
        if (!current || !state) return;
        var top = current.body.scrollTop;
        current.body.textContent = '';
        panels[current.name].render(current.body);
        current.body.scrollTop = top;
    }

    function paintTiles() {
        var counts = {
            courses: state.assignedCourseIds.length,
            quizzes: state.assignedQuizIds.length,
            students: state.studentMastery.filter(function (s) { return s.isActive !== false; }).length
        };
        Object.keys(counts).forEach(function (k) {
            var el = root.querySelector('[data-count="' + k + '"]');
            if (el) el.textContent = counts[k];
        });
    }

    function load() {
        var url = base + '/state' + (firstLoad ? '?sync=1' : '');
        return request('GET', url).then(function (data) {
            firstLoad = false;
            state = data;
            paintTiles();
            repaint();
        });
    }

    // Copy-ID buttons are created after page load, so handle them by delegation.
    document.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('.copy-id-btn[data-copy-text]');
        if (!b || !b.closest('.ce-dialog')) return;
        if (navigator.clipboard) navigator.clipboard.writeText(b.dataset.copyText).then(function () { toast('ID copied', false); });
    });

    root.addEventListener('click', function (e) {
        var tile = e.target.closest('[data-open]');
        if (tile) openPanel(tile.dataset.open);
    });

    load().then(function () {
        var name = (window.location.hash || '').slice(1);
        if (panels[name]) openPanel(name);
    }).catch(function (err) { toast(err.message || 'Could not load class', true); });
})();
