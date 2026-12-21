import mongoose from 'mongoose';

/**
 * AiDeliveryAttempt - журнал попыток отправки AI-сообщения в Luxee.
 *
 * Одна запись = один вызов aiResponseService.sendResponse() (до 3 внутренних
 * попыток доставки). Связана с AiGenerationAttempt через generationAttemptId,
 * чтобы видеть случаи "ответ оплачен, но не доставлен".
 *
 * НИКОГДА не хранит текст сообщения - только длину и статусы.
 */
const deliveryTrySchema = new mongoose.Schema(
	{
		// Номер внутренней попытки (1..MAX_SEND_ATTEMPTS)
		n: { type: Number, required: true },
		// keyboard | programmatic | history_verify
		method: { type: String, default: null },
		success: { type: Boolean, default: false },
		delivered: { type: Boolean, default: false },
		// history_match | duplicate_prevented | ...
		verifiedBy: { type: String, default: null },
		error: { type: String, default: null },
	},
	{ _id: false },
);

const AiDeliveryAttemptSchema = new mongoose.Schema(
	{
		deliveryId: { type: String, required: true, unique: true, index: true },
		// UUID генерации, с которой связана эта отправка (может быть null)
		generationAttemptId: { type: String, default: null, index: true },

		category: { type: String, required: true, index: true },
		userId: { type: String, default: null },
		accountId: { type: String, default: null, index: true },
		profileUid: { type: Number, default: null },
		chatId: { type: String, default: null },

		// in_progress | delivered | not_delivered | cancelled | unknown
		status: { type: String, default: 'in_progress', index: true },
		// Сообщение уже было в истории (антидабл) - доставка не потребовалась
		alreadyPresent: { type: Boolean, default: false },

		attempts: { type: [deliveryTrySchema], default: [] },
		attemptCount: { type: Number, default: 0 },

		errorMessage: { type: String, default: null },
		responseChars: { type: Number, default: 0 },

		startedAt: { type: Date, default: null },
		finishedAt: { type: Date, default: null },
		durationMs: { type: Number, default: null },
	},
	{
		timestamps: { createdAt: true, updatedAt: true },
		collection: 'ai_delivery_attempts',
	},
);

AiDeliveryAttemptSchema.index({ startedAt: -1 });
AiDeliveryAttemptSchema.index({ category: 1, startedAt: -1 });
AiDeliveryAttemptSchema.index({ status: 1, startedAt: -1 });
AiDeliveryAttemptSchema.index({ createdAt: -1 });
AiDeliveryAttemptSchema.index({ category: 1, createdAt: -1 });

// Хранение 12 месяцев
AiDeliveryAttemptSchema.index(
	{ createdAt: 1 },
	{ expireAfterSeconds: 365 * 24 * 60 * 60 },
);

const AiDeliveryAttempt = mongoose.model(
	'AiDeliveryAttempt',
	AiDeliveryAttemptSchema,
);

export default AiDeliveryAttempt;
