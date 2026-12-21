import mongoose from 'mongoose';

/**
 * AiGenerationAttempt - полный журнал логических попыток генерации AI-ответа.
 *
 * Одна запись = одна попытка сгенерировать ответ (обычный чат / Catch Up /
 * Activity Center / тест). Внутри попытки может быть несколько фактических
 * HTTP-вызовов провайдера (ретраи на forbidden/meta, shorten-попытки,
 * network-retry в apiClient) - все они пишутся в apiCalls[].
 *
 * НИКОГДА не хранит: текст промпта, текст ответа, API-ключи.
 * Только длины (символы), токены, стоимость, статусы и коды ошибок.
 */
const apiCallSchema = new mongoose.Schema(
	{
		// Номер фактического HTTP-вызова внутри попытки (1, 2, 3...)
		n: { type: Number, required: true },
		startedAt: { type: Date, default: null },
		durationMs: { type: Number, default: null },
		// HTTP-статус ответа провайдера (null для сетевых ошибок)
		httpStatus: { type: Number, default: null },
		finishReason: { type: String, default: null },
		// usage от провайдера (если был)
		promptTokens: { type: Number, default: 0 },
		cachedTokens: { type: Number, default: 0 },
		completionTokens: { type: Number, default: 0 },
		reasoningTokens: { type: Number, default: 0 },
		totalTokens: { type: Number, default: 0 },
		// Стоимость вызова в микро-USD (1e-6 USD), целое число
		costUsdMicros: { type: Number, default: 0 },
		// spent | not_spent | possible - см. aiPricing.classifyBilling
		billingStatus: { type: String, default: 'not_spent' },
		// Код сетевой ошибки (ETIMEDOUT, ENOTFOUND...) или 'http_4xx' и т.п.
		errorCode: { type: String, default: null },
		// Короткое сообщение об ошибке (без секретов), до 300 символов
		errorMessage: { type: String, default: null },
	},
	{ _id: false },
);

const AiGenerationAttemptSchema = new mongoose.Schema(
	{
		// UUID, генерируется в коде до записи в БД (для сквозной связи с логами)
		attemptId: { type: String, required: true, unique: true, index: true },

		// Категория: chat | catch_up | activity_center | test | other
		category: { type: String, required: true, index: true },
		// Что триггернуло: incoming_message | catch_up_scan | activity_center_scan | manual_test
		trigger: { type: String, default: null },

		userId: { type: String, default: null, index: true },
		accountId: { type: String, default: null, index: true },
		profileUid: { type: Number, default: null },
		chatId: { type: String, default: null },

		// in_progress | success | error | cancelled
		generationStatus: {
			type: String,
			default: 'in_progress',
			index: true,
		},
		// Этап падения: ai_disabled_check | prompt_build | provider_network |
		// provider_http | empty_response | empty_response_length |
		// content_filter | validation | reply_too_long | generation_error | unknown
		failureStage: { type: String, default: null },
		errorCode: { type: String, default: null },
		httpStatus: { type: Number, default: null },
		// До 300 символов, без секретов
		errorMessage: { type: String, default: null },

		// Длина финального очищенного ответа в символах (сам текст НЕ храним)
		responseChars: { type: Number, default: 0 },

		// Все фактические вызовы провайдера внутри этой попытки
		apiCalls: { type: [apiCallSchema], default: [] },
		apiCallCount: { type: Number, default: 0 },

		// Суммарные токены по всем вызовам попытки
		totalPromptTokens: { type: Number, default: 0 },
		totalCachedTokens: { type: Number, default: 0 },
		totalCompletionTokens: { type: Number, default: 0 },
		totalReasoningTokens: { type: Number, default: 0 },
		totalTokens: { type: Number, default: 0 },
		totalCostUsdMicros: { type: Number, default: 0 },

		// spent | not_spent | possible (по всем вызовам попытки)
		billingStatus: { type: String, default: 'not_spent', index: true },

		// not_attempted | delivered | not_delivered | cancelled | unknown
		// обновляется из трекинга доставки
		deliveryStatus: {
			type: String,
			default: 'not_attempted',
			index: true,
		},

		// live - записана в момент работы; backfill - восстановлена из логов
		source: { type: String, default: 'live' },

		startedAt: { type: Date, default: null },
		finishedAt: { type: Date, default: null },
		durationMs: { type: Number, default: null },
	},
	{
		timestamps: { createdAt: true, updatedAt: true },
		collection: 'ai_generation_attempts',
	},
);

// Основные индексы под фильтры страницы /ai-total (фильтр/сортировка по startedAt)
AiGenerationAttemptSchema.index({ startedAt: -1 });
AiGenerationAttemptSchema.index({ category: 1, startedAt: -1 });
AiGenerationAttemptSchema.index({ billingStatus: 1, startedAt: -1 });
AiGenerationAttemptSchema.index({ accountId: 1, startedAt: -1 });
AiGenerationAttemptSchema.index({ generationStatus: 1, startedAt: -1 });
AiGenerationAttemptSchema.index({ createdAt: -1 });
AiGenerationAttemptSchema.index({ category: 1, createdAt: -1 });
AiGenerationAttemptSchema.index({ billingStatus: 1, createdAt: -1 });

// Хранение 12 месяцев
AiGenerationAttemptSchema.index(
	{ createdAt: 1 },
	{ expireAfterSeconds: 365 * 24 * 60 * 60 },
);

const AiGenerationAttempt = mongoose.model(
	'AiGenerationAttempt',
	AiGenerationAttemptSchema,
);

export default AiGenerationAttempt;
