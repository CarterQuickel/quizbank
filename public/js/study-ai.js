// "Explain" and "Ask the coach" controls on results, coach and mastery pages.
(function () {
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

    function run(button, output, request) {
        button.disabled = true;
        output.hidden = false;
        output.textContent = 'Thinking…';
        request()
            .then(function (data) { output.textContent = data.text; })
            .catch(function (err) { output.textContent = err.message; })
            .finally(function () { button.disabled = false; });
    }

    document.querySelectorAll('[data-explain]').forEach(function (button) {
        var output = document.getElementById(button.getAttribute('aria-controls'));
        button.addEventListener('click', function () {
            run(button, output, function () {
                return post('/study/explain', {
                    attemptId: button.getAttribute('data-attempt'),
                    answerId: button.getAttribute('data-explain')
                });
            });
        });
    });

    document.querySelectorAll('form[data-coach-ask]').forEach(function (form) {
        var input = form.querySelector('input[name="message"]');
        var button = form.querySelector('button');
        var output = form.parentElement.querySelector('[data-coach-reply]');
        form.addEventListener('submit', function (event) {
            event.preventDefault();
            if (!input.value.trim()) return input.focus();
            run(button, output, function () {
                return post('/study/ask', {
                    message: input.value,
                    attemptId: form.getAttribute('data-attempt'),
                    courseId: form.getAttribute('data-course')
                });
            });
        });
    });
})();
