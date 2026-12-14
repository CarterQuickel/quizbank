// OpenAI helpers for single-question editing, missed-question explanations and coach follow-ups.
const OpenAI = require('openai').default;
const config = require('./config');

const ACTIONS = {
    improve: 'Rewrite the question so the wording is clearer. Keep the same meaning and the same correct answer. Return one suggestion.',
    distractors: 'Keep the prompt and the correct answer exactly as they are and replace every incorrect answer with a new plausible one. Return one suggestion.',
    variations: 'Write three new questions that assess the same skill in different ways. Return three suggestions.',
    check: 'Review the question for problems: a wrong or ambiguous correct answer, a correct answer that is noticeably longer or more detailed than the others, ' +
        'weak distractors, or confusing wording. List each problem as one short sentence in "notes". If you find problems, return one corrected suggestion; otherwise return none.'
};

const STYLES = {
    short: 'Answer briefly and directly, in under 90 words.',
    steps: 'Explain step by step, in under 180 words.'
};

async function ask(model, instructions, input) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('OPENAI_API_KEY is not set');
    const openai = new OpenAI({ apiKey });
    const response = await openai.responses.create({ model, instructions, input });
    const text = response && typeof response.output_text === 'string' ? response.output_text.trim() : '';
    if (!text) throw new Error('The AI did not return a response');
    return text;
}

function cleanSuggestion(item) {
    const answers = Array.isArray(item && item.answers) ? item.answers.map((a) => String(a).trim()).filter(Boolean) : [];
    const prompt = String((item && item.prompt) || '').trim();
    const index = parseInt(item && item.correct_index, 10);
    if (!prompt || answers.length < 2 || !(index >= 0 && index < answers.length)) return null;
    return { prompt, answers, correct_index: index, correct_answer: answers[index] };
}

async function assistQuestion(action, question, task) {
    if (!ACTIONS[action]) throw new Error('Unknown action');
    const text = await ask(
        config.improveModel,
        'You help teachers edit multiple-choice questions. All answer choices must be similar in length and style. ' +
            'Output only valid JSON shaped {"notes": [string], "suggestions": [{"prompt": string, "answers": [string], "correct_index": integer}]}.',
        ACTIONS[action] + '\n\n' + JSON.stringify({
            learning_target: (task && (task.target || task.name)) || '',
            prompt: question.prompt,
            answers: question.answers,
            correct_index: question.correct_index
        })
    );
    let parsed;
    try {
        parsed = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    } catch (e) {
        throw new Error('The AI returned an unreadable response. Try again.');
    }
    return {
        notes: Array.isArray(parsed.notes) ? parsed.notes.map(String).slice(0, 8) : [],
        suggestions: (Array.isArray(parsed.suggestions) ? parsed.suggestions : []).map(cleanSuggestion).filter(Boolean).slice(0, 3)
    };
}

async function explainAnswer({ prompt, answers, correct, chosen, style }) {
    return ask(
        config.coachModel,
        'You are a kind learning coach for a middle or high school student. Explain why the correct answer is right and, if the student chose another one, ' +
            'what the mix-up probably was. Reply in plain text without markdown or HTML. ' + (STYLES[style] || STYLES.short),
        JSON.stringify({ question: prompt, choices: answers, correct_answer: correct, student_answer: chosen || '(no answer)' })
    );
}

async function answerCoachQuestion({ message, context, style }) {
    return ask(
        config.coachModel,
        'You are a kind learning coach for a middle or high school student. Only help with studying the course described in the context. ' +
            'If asked for something unrelated, say you can only help with this course. Reply in plain text without markdown or HTML. ' + (STYLES[style] || STYLES.short),
        'Context:\n' + JSON.stringify(context).slice(0, 12000) + '\n\nStudent asks:\n' + message
    );
}

module.exports = { assistQuestion, explainAnswer, answerCoachQuestion, ACTIONS };
