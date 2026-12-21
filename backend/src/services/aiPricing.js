// Тарифы DeepSeek и классификация статуса списания.
//
// Цены - USD за 1M токенов (deepseek-flash / deepseek-v4-flash).
// Off-peak окно DeepSeek: 00:30 - 08:30 UTC. Настраивается через env.
// Все суммы считаются в микро-USD (целые числа), чтобы избежать ошибок
// округления float.

const envPrice = (name, fallback) => {
	const raw = process.env[name];
	if (raw === undefined || raw === '') return fallback;
	const n = Number(raw);
	return Number.isFinite(n) && n >= 0 ? n : fallback;
};

// default и продакшн-модель читают тарифы из env (если заданы), иначе — значения DeepSeek.
const getModelRates = () => ({
	cacheHitOffPeak: envPrice('AI_PRICE_CACHE_HIT_OFFPEAK', 0.003),
	cacheHitPeak: envPrice('AI_PRICE_CACHE_HIT_PEAK', 0.006),
	cacheMissOffPeak: envPrice('AI_PRICE_CACHE_MISS_OFFPEAK', 0.15),
	cacheMissPeak: envPrice('AI_PRICE_CACHE_MISS_PEAK', 0.3),
	outputOffPeak: envPrice('AI_PRICE_OUTPUT_OFFPEAK', 0.6),
	outputPeak: envPrice('AI_PRICE_OUTPUT_PEAK', 1.2),
});

const PRICING = {
	// модель сайта (продакшн)
	'deepseek-v4-flash': getModelRates(),
	// на случай смены модели через AI_MODEL - используем те же тарифы,
	// если конкретной модели нет в таблице
	default: getModelRates(),
};

// Off-peak окно в минутах от полуночи UTC (по умолчанию 00:30 - 08:30)
const OFF_PEAK_START_MIN = (() => {
	const [h, m] = String(process.env.AI_OFF_PEAK_START || '00:30')
		.split(':')
		.map(Number);
	return (h || 0) * 60 + (m || 0);
})();
const OFF_PEAK_END_MIN = (() => {
	const [h, m] = String(process.env.AI_OFF_PEAK_END || '08:30')
		.split(':')
		.map(Number);
	return (h || 0) * 60 + (m || 0);
})();

export const isOffPeak = (date = new Date()) => {
	const min = date.getUTCHours() * 60 + date.getUTCMinutes();
	if (OFF_PEAK_START_MIN <= OFF_PEAK_END_MIN) {
		return min >= OFF_PEAK_START_MIN && min < OFF_PEAK_END_MIN;
	}
	// окно через полночь (напр. 22:00 - 06:00)
	return min >= OFF_PEAK_START_MIN || min < OFF_PEAK_END_MIN;
};

const getRates = model => PRICING[model] || PRICING.default;

/**
 * Стоимость одного HTTP-вызова в микро-USD.
 * cachedTokens - токены с cache hit (prompt_tokens_details.cached_tokens).
 * completionTokens УЖЕ включает reasoning - отдельно не тарифицируем.
 */
export const computeCallCostMicros = ({
	model,
	promptTokens = 0,
	cachedTokens = 0,
	completionTokens = 0,
	date = new Date(),
}) => {
	const rates = getRates(model);
	const off = isOffPeak(date);
	const hitRate = off ? rates.cacheHitOffPeak : rates.cacheHitPeak;
	const missRate = off ? rates.cacheMissOffPeak : rates.cacheMissPeak;
	const outRate = off ? rates.outputOffPeak : rates.outputPeak;

	const cached = Math.max(0, Math.min(cachedTokens, promptTokens));
	const uncached = Math.max(0, promptTokens - cached);

	const costUsd =
		(cached / 1e6) * hitRate +
		(uncached / 1e6) * missRate +
		(completionTokens / 1e6) * outRate;

	return Math.round(costUsd * 1e6);
};

/**
 * Классификация статуса списания по одному HTTP-вызову.
 * - spent      - провайдер точно обработал запрос (200 + usage)
 * - not_spent  - запрос точно не дошёл / отклонён до обработки
 * - possible   - неизвестно (таймаут, обрыв, 5xx, 200 без usage)
 */
export const classifyBilling = ({
	httpStatus,
	usage = null,
	errorCode = null,
}) => {
	if (httpStatus === 200) {
		return usage && typeof usage === 'object' ? 'spent' : 'possible';
	}
	if (httpStatus && httpStatus >= 500) return 'possible';
	if (httpStatus && httpStatus >= 400) return 'not_spent';

	// Сетевые ошибки без HTTP-ответа
	const code = String(errorCode || '').toUpperCase();
	// Соединение не установлено - провайдер запрос не обрабатывал
	if (['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED'].includes(code)) {
		return 'not_spent';
	}
	// Запрос ушел, но ответ не получен - могли обработать и списать
	if (
		['ETIMEDOUT', 'ECONNABORTED', 'ECONNRESET', 'EPIPE'].includes(code) ||
		/timeout|socket hang up/i.test(String(errorCode || ''))
	) {
		return 'possible';
	}
	return 'possible';
};

/**
 * Агрегированный статус списания попытки по её вызовам.
 * Приоритет: spent > possible > not_spent.
 */
export const mergeBillingStatus = (statuses = []) => {
	if (statuses.includes('spent')) return 'spent';
	if (statuses.includes('possible')) return 'possible';
	return 'not_spent';
};

export const microsToUsd = micros => (micros || 0) / 1e6;

export default {
	isOffPeak,
	computeCallCostMicros,
	classifyBilling,
	mergeBillingStatus,
	microsToUsd,
};
