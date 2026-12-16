// An offline binary classifier. Only affects Auto, never authorizes tools or selects a paid tier.
// Keep the feature order in sync with the weights produced by tools/train-effort.js.
export function features(text, kinds = []) {
  const q = text.toLowerCase().replace(/ё/g, 'е');
  const any = (...types) => kinds.some(k => types.includes(k));
  return [
    true,
    /traceback|exception|(?:type|syntax|reference|range|value|key|runtime|index)error|\bstack trace\b|\berr_[a-z_]+|\b\w+\.\w{1,5}:\d+|\bhttp [45]\d\d\b/.test(q),
    /fail(?:s|ed|ing|ure)?\b|doesn.t work|not work|crash|freez|stuck|broken|hangs|times? out|timeout|won.t (?:start|open|load)|не (?:работа|открыва|запуска|отвеча|помог|груз|сохраня|удается)|зависает|падает|вылета|сбой|пропада|сломал|тормоз|ошибк|\bbug\b/.test(q),
    /diagnos|root cause|debug|troubleshoot|reproduc|regression|fix\b|investigate|почему|диагност|причин|разберис|разбери|исправ|почин|устран|найди (?:баг|ошибк)/.test(q),
    /\b(prove|proof|derive|theorem|induction|invariant|recurrence|complexity|integral|probability|equation|constraint|optimal)\b|докаж|доказат|выведи|теорем|индукци|инвариант|сложност|интеграл|вероятност|уравнени|оптимальн/.test(q),
    /architect|migration|refactor|deadlock|race condition|memory leak|concurren|idempoten|scalab|trade.?off|архитектур|миграци|рефактор|взаимоблок|гонк|утечк|конкурентн|масштабир|идемпотент/.test(q),
    /compare|evaluate|analy[sz]|audit|assess|justify|review|verify|сравни|оцени|проанализ|анализ|проверь|обоснуй|ревью|сопостав/.test(q),
    /```|\b(const|def|import|class|function|return|sql|python|javascript|typescript)\b|\b\w+\.(?:[cm]?[jt]sx?|py|go|rs|java|cpp)\b|\bcode\b|(?:^|\s)код(?:а|е|ом|у)?(?:\s|$)/.test(q) || any('code', 'archive'),
    /without|must|preserv|edge cases?|\btests?\b|не меня|сохрани|граничн|ограничени|тест|учти|без /.test(q),
    any('image', 'video', 'audio', 'document', 'table'),
    /\b(define|what is|meaning of|translate|in one sentence)\b|что такое|что значит|переведи|дай определение|одной фразой/.test(q)
  ].map(Number);
}

const weights = [-2.43085, 3.76328, 3.94314, 2.17998, 4.15368, 3.66177, 2.28130, 1.39347, 1.41155, 1.41863, -4.30770]; // trained
export function needsAnalysis(text, kinds) {
  const x = features(text, kinds);
  return x.reduce((s, v, i) => s + v * weights[i], 0) >= 0;
}
