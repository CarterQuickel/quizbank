// Question bank: unit filter, prompt search, good/bad marking and per-question AI assist.
(function () {
    var panel = document.getElementById('assist');
    if (!panel) return;
    var base = panel.getAttribute('data-base');
    var questions = Array.prototype.slice.call(document.querySelectorAll('details.question-details'));
    var actionButtons = Array.prototype.slice.call(panel.querySelectorAll('[data-assist]'));
    var results = document.getElementById('assist-results');
    var busy = document.getElementById('assist-busy');
    var active = null;

    function post(url, body) {
        return fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify(body)
        }).then(function (r) {
            return r.json().catch(function () { return {}; }).then(function (data) {
                if (!r.ok) throw new Error(data.error || 'Request failed (' + r.status + ')');
                return data;
            });
        });
    }

    function el(tag, className, text) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (text != null) node.textContent = text;
        return node;
    }

    function setActive(details) {
        active = details;
        results.textContent = '';
        document.getElementById('assist-title').textContent =
            details ? 'AI assist · question ' + details.getAttribute('data-number') : 'AI assist';
        document.getElementById('assist-hint').hidden = !!details;
        actionButtons.forEach(function (button) { button.disabled = !details; });
    }

    questions.forEach(function (details) {
        details.addEventListener('toggle', function () {
            if (details.open) setActive(details);
            else if (active === details) setActive(null);
        });
    });
    var openAlready = questions.filter(function (d) { return d.open; })[0];
    if (openAlready) setActive(openAlready);

    /** Put a suggestion into the question's editor. Nothing is saved until the teacher presses Save. */
    function fillEditor(details, suggestion) {
        var form = details.querySelector('.question-form-with-radios');
        var prompt = form.querySelector('.textarea-prompt');
        var answers = form.querySelector('.answers-source');
        form.querySelector('.correct-index-input').value = suggestion.correct_index;
        form.querySelector('.correct-answer-text').value = suggestion.correct_answer;
        prompt.value = suggestion.prompt;
        answers.value = suggestion.answers.join('\n');
        prompt.dispatchEvent(new Event('input'));
        answers.dispatchEvent(new Event('input'));
        details.open = true;
        form.scrollIntoView({ block: 'nearest' });
    }

    function suggestionCard(details, action, suggestion) {
        var card = el('div', 'ai-box stack');
        card.appendChild(el('strong', '', suggestion.prompt));
        suggestion.answers.forEach(function (answer, i) {
            var correct = i === suggestion.correct_index;
            card.appendChild(el('span', correct ? '' : 'ai-muted', (correct ? '✓ ' : '○ ') + answer));
        });
        var button = el('button', 'btn btn-small', action === 'variations' ? 'Add to task' : 'Put in editor');
        button.type = 'button';
        button.addEventListener('click', function () {
            if (action !== 'variations') {
                fillEditor(details, suggestion);
                button.textContent = 'In editor. Press Save.';
                return;
            }
            button.disabled = true;
            post(base, {
                prompt: suggestion.prompt,
                correctAnswer: suggestion.correct_answer,
                correctIndex: suggestion.correct_index,
                answers: suggestion.answers,
                quality: 'good'
            }).then(function () {
                button.textContent = 'Added (reload to see it)';
            }).catch(function (err) {
                button.disabled = false;
                button.textContent = err.message;
            });
        });
        card.appendChild(button);
        return card;
    }

    actionButtons.forEach(function (button) {
        button.addEventListener('click', function () {
            if (!active) return;
            var details = active;
            var action = button.getAttribute('data-assist');
            results.textContent = '';
            busy.hidden = false;
            actionButtons.forEach(function (b) { b.disabled = true; });
            post(base + '/' + details.getAttribute('data-qid') + '/assist', { action: action })
                .then(function (data) {
                    if (active !== details) return;
                    data.notes.forEach(function (note) { results.appendChild(el('p', 'ai-box', note)); });
                    data.suggestions.forEach(function (s) { results.appendChild(suggestionCard(details, action, s)); });
                    if (!results.childElementCount) results.appendChild(el('p', 'ai-box', 'No problems found.'));
                })
                .catch(function (err) {
                    results.appendChild(el('p', 'ai-box', err.message));
                })
                .finally(function () {
                    busy.hidden = true;
                    actionButtons.forEach(function (b) { b.disabled = !active; });
                });
        });
    });

    questions.forEach(function (details) {
        var status = details.querySelector('[data-quality-status]');
        details.querySelectorAll('[data-quality]').forEach(function (button) {
            button.addEventListener('click', function () {
                var quality = button.getAttribute('data-quality');
                var reason = '';
                if (quality === 'bad') {
                    reason = window.prompt('Why is this question bad? It will be hidden from quizzes and used as an example to avoid.');
                    if (reason === null) return;
                }
                post(base + '/' + details.getAttribute('data-qid') + '/quality', { quality: quality, reason: reason })
                    .then(function () {
                        status.textContent = quality === 'good' ? 'Marked good.' : 'Marked bad. Hidden from quizzes.';
                        if (quality === 'bad') details.style.opacity = '0.6';
                    })
                    .catch(function (err) { status.textContent = err.message; });
            });
        });
    });

    var search = document.getElementById('bank-search');
    search.addEventListener('input', function () {
        var term = search.value.trim().toLowerCase();
        questions.forEach(function (details) {
            details.hidden = !!term && details.getAttribute('data-search').indexOf(term) === -1;
        });
    });

    var unit = document.getElementById('bank-unit');
    unit.addEventListener('change', function () {
        document.querySelectorAll('[data-units]').forEach(function (tile) {
            tile.hidden = !!unit.value && tile.getAttribute('data-units').split(' ').indexOf(unit.value) === -1;
        });
    });
})();
