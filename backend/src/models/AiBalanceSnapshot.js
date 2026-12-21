import mongoose from 'mongoose';

/**
 * AiBalanceSnapshot - снимок баланса аккаунта DeepSeek.
 *
 * Пишется периодическим опросом GET /user/balance (ключ ТОЛЬКО на сервере)
 * и хранится, чтобы видеть историю пополнений/расхода на странице /ai-total.
 */
const AiBalanceSnapshotSchema = new mongoose.Schema(
	{
		isAvailable: { type: Boolean, default: false },
		currency: { type: String, default: 'USD' },
		totalBalance: { type: Number, default: null },
		grantedBalance: { type: Number, default: null },
		toppedUpBalance: { type: Number, default: null },
		// Ошибка опроса, если снимок не удался
		errorMessage: { type: String, default: null },
	},
	{
		timestamps: { createdAt: true, updatedAt: false },
		collection: 'ai_balance_snapshots',
	},
);

AiBalanceSnapshotSchema.index({ createdAt: -1 });

// Снимков за 12 месяцев достаточно
AiBalanceSnapshotSchema.index(
	{ createdAt: 1 },
	{ expireAfterSeconds: 365 * 24 * 60 * 60 },
);

const AiBalanceSnapshot = mongoose.model(
	'AiBalanceSnapshot',
	AiBalanceSnapshotSchema,
);

export default AiBalanceSnapshot;
