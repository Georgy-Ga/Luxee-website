// AI Usage Tracker
// Сквозной учёт AI-попыток: генерация -> HTTP-вызовы провайдера -> доставка.
//
// ГЛАВНЫЕ ПРИНЦИПЫ:
// 1. НИКОГДА не ломает основной поток. Любая ошибка трекера только логируется.
// 2. Не хранит секреты и тексты. Только метаданные, токены, стоимость, статусы.
// 3. Пишет структурированные строки [AI_TRACE] {...} в stdout (docker logs).
//
// Отключается флагом AI_TOTAL_TRACKING=false в .env без отката кода.

import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'crypto';
import AiGenerationAttempt from '../models/AiGenerationAttempt.js';
import AiDeliveryAttempt from '../models/AiDeliveryAttempt.js';
import {
	classifyBilling,
	computeCallCostMicros,
	mergeBillingStatus,
} from './aiPricing.js';
import { AI_MODEL } from './aiService/config.js';

const TRACKING_ENABLED = process.env.AI_TOTAL_TRACKING !== 'false';

const als = new AsyncLocalStorage();

// ---------- служебные ----------

const nowIso = () => new Date().toISOString();

const traceLog = (ev, data = {}) => {
	try {
		console.log(
			`[AI_TRACE] ${JSON.stringify({ ev, ts: nowIso(), ...data })}`,
		);
	} catch {
		// логирование не должно падать никогда
	}
};

const safe = async (fn, label) => {
	try {
		return await fn();
	} catch (error) {
		console.warn(`[AI_TRACE] tracking write failed (${label}): ${error.message}`);
		return null;
	}
};

// ---------- генерация ----------

/**
 * Начало попытки генерации. Возвращает attemptId (UUID) или null.
 * Сама запись в БД идёт асинхронно и не блокирует AI.
 */
const startGeneration = async ({
	userId = null,
	accountId = null,
	profileUid = null,
	chatId = null,
	category = 'chat',
	trigger = null,
} = {}) => {
	if (!TRACKING_ENABLED) return null;
	const attemptId = crypto.randomUUID();
	const startedAt = new Date();

	traceLog('generation_start', {
		attemptId,
		category,
		trigger,
		userId,
		accountId,
		profileUid,
		chatId,
	});

	await safe(
		() =>
			AiGenerationAttempt.create({
				attemptId,
				category,
				trigger,
				userId: userId ? String(userId) : null,
				accountId: accountId ? String(accountId) : null,
				profileUid: profileUid ?? null,
				chatId: chatId ? String(chatId) : null,
				startedAt,
				generationStatus: 'in_progress',
				billingStatus: 'not_spent',
				deliveryStatus: 'not_attempted',
				source: 'live',
			}),
		'startGeneration',
	);

	return attemptId;
};

/**
 * Завершение попытки генерации.
 * status: success | error | cancelled
 */
const finishGeneration = async (
	attemptId,
	{
		status = 'success',
		failureStage = null,
		errorCode = null,
		httpStatus = null,
		errorMessage = null,
		responseChars = 0,
	} = {},
) => {
	if (!attemptId) return;
	const finishedAt = new Date();

	traceLog('generation_finish', {
		attemptId,
		status,
		failureStage,
		errorCode,
		httpStatus,
		errorMessage: errorMessage ? String(errorMessage).slice(0, 300) : null,
		responseChars,
	});

	await safe(
		async () => {
			const doc = await AiGenerationAttempt.findOne({ attemptId }).lean();
			if (!doc) return null;
			return AiGenerationAttempt.updateOne(
				{ attemptId },
				{
					$set: {
						generationStatus: status,
						failureStage,
						errorCode,
						httpStatus,
						errorMessage: errorMessage
							? String(errorMessage).slice(0, 300)
							: null,
						responseChars: Number(responseChars) || 0,
						finishedAt,
						durationMs: doc.startedAt
							? finishedAt - new Date(doc.startedAt)
							: null,
					},
				},
			);
		},
		'finishGeneration',
	);
};

/**
 * Запись фактического HTTP-вызова провайдера. Читает attemptId из
 * AsyncLocalStorage - вызывается из apiClient без смены сигнатур.
 */
const recordProviderCall = async ({
	startedAt = new Date(),
	durationMs = null,
	httpStatus = null,
	finishReason = null,
	usage = null,
	errorCode = null,
	errorMessage = null,
} = {}) => {
	const attemptId = als.getStore()?.attemptId || null;

	const promptTokens = Number(usage?.prompt_tokens) || 0;
	// Новый OpenAI-совместимый формат + старый DeepSeek (prompt_cache_hit_tokens)
	const cachedTokens =
		Number(
			usage?.prompt_tokens_details?.cached_tokens ??
				usage?.prompt_cache_hit_tokens ??
				usage?.cached_tokens,
		) || 0;
	const completionTokens = Number(usage?.completion_tokens) || 0;
	const reasoningTokens =
		Number(
			usage?.completion_tokens_details?.reasoning_tokens ??
				usage?.reasoning_tokens,
		) || 0;
	const totalTokens =
		Number(usage?.total_tokens) || promptTokens + completionTokens;

	const billing = classifyBilling({ httpStatus, usage, errorCode });
	const costUsdMicros =
		billing === 'spent'
			? computeCallCostMicros({
					model: AI_MODEL,
					promptTokens,
					cachedTokens,
					completionTokens,
					date: startedAt instanceof Date ? startedAt : new Date(),
				})
			: 0;

	traceLog('provider_request', {
		attemptId,
		httpStatus,
		finishReason,
		durationMs,
		promptTokens,
		cachedTokens,
		completionTokens,
		reasoningTokens,
		totalTokens,
		costUsdMicros,
		billingStatus: billing,
		errorCode,
		errorMessage: errorMessage ? String(errorMessage).slice(0, 300) : null,
	});

	if (!attemptId) return;

	await safe(
		async () => {
			const doc = await AiGenerationAttempt.findOne({ attemptId })
				.select('apiCallCount')
				.lean();
			const n = (doc?.apiCallCount || 0) + 1;
			return AiGenerationAttempt.updateOne(
				{ attemptId },
				{
					$push: {
						apiCalls: {
							n,
							startedAt: startedAt instanceof Date ? startedAt : new Date(),
							durationMs: durationMs ?? null,
							httpStatus,
							finishReason,
							promptTokens,
							cachedTokens,
							completionTokens,
							reasoningTokens,
							totalTokens,
							costUsdMicros,
							billingStatus: billing,
							errorCode,
							errorMessage: errorMessage
								? String(errorMessage).slice(0, 300)
								: null,
						},
					},
					$inc: {
						apiCallCount: 1,
						totalPromptTokens: promptTokens,
						totalCachedTokens: cachedTokens,
						totalCompletionTokens: completionTokens,
						totalReasoningTokens: reasoningTokens,
						totalTokens,
						totalCostUsdMicros: costUsdMicros,
					},
				},
			).then(() =>
				// пересчитать агрегированный статус списания
				AiGenerationAttempt.findOne({ attemptId })
					.select('apiCalls.billingStatus')
					.lean()
					.then(d => {
						if (!d) return null;
						const merged = mergeBillingStatus(
							(d.apiCalls || []).map(c => c.billingStatus),
						);
						return AiGenerationAttempt.updateOne(
							{ attemptId },
							{ $set: { billingStatus: merged } },
						);
					}),
			);
		},
		'recordProviderCall',
	);
};

/** Выполнить fn в контексте attemptId (чтобы apiClient видел попытку). */
const runWithGeneration = (attemptId, fn) => {
	if (!attemptId) return fn();
	return als.run({ attemptId }, fn);
};

// ---------- доставка ----------

const startDelivery = async ({
	generationAttemptId = null,
	category = 'chat',
	userId = null,
	accountId = null,
	profileUid = null,
	chatId = null,
	responseChars = 0,
} = {}) => {
	if (!TRACKING_ENABLED) return null;
	const deliveryId = crypto.randomUUID();
	const startedAt = new Date();

	traceLog('delivery_start', {
		deliveryId,
		generationAttemptId,
		category,
		userId,
		accountId,
		profileUid,
		chatId,
		responseChars,
	});

	await safe(
		() =>
			AiDeliveryAttempt.create({
				deliveryId,
				generationAttemptId,
				category,
				userId: userId ? String(userId) : null,
				accountId: accountId ? String(accountId) : null,
				profileUid: profileUid ?? null,
				chatId: chatId ? String(chatId) : null,
				responseChars: Number(responseChars) || 0,
				startedAt,
				status: 'in_progress',
			}),
		'startDelivery',
	);

	return deliveryId;
};

/** Запись одной внутренней попытки доставки. */
const recordDeliveryTry = async (
	deliveryId,
	{
		n,
		method = null,
		success = false,
		delivered = false,
		verifiedBy = null,
		error = null,
	} = {},
) => {
	if (!deliveryId) return;

	traceLog('delivery_try', {
		deliveryId,
		n,
		method,
		success,
		delivered,
		verifiedBy,
		error: error ? String(error).slice(0, 300) : null,
	});

	await safe(
		() =>
			AiDeliveryAttempt.updateOne(
				{ deliveryId },
				{
					$push: {
						attempts: {
							n,
							method,
							success: !!success,
							delivered: !!delivered,
							verifiedBy,
							error: error ? String(error).slice(0, 300) : null,
						},
					},
					$inc: { attemptCount: 1 },
				},
			),
		'recordDeliveryTry',
	);
};

/**
 * Завершение доставки.
 * status: delivered | not_delivered | cancelled | unknown
 */
const finishDelivery = async (
	deliveryId,
	{ status = 'delivered', alreadyPresent = false, errorMessage = null } = {},
) => {
	if (!deliveryId) return;
	const finishedAt = new Date();

	traceLog('delivery_finish', {
		deliveryId,
		status,
		alreadyPresent,
		errorMessage: errorMessage ? String(errorMessage).slice(0, 300) : null,
	});

	await safe(
		async () => {
			const doc = await AiDeliveryAttempt.findOne({ deliveryId })
				.select('startedAt generationAttemptId')
				.lean();
			const updates = {
				status,
				alreadyPresent: !!alreadyPresent,
				errorMessage: errorMessage
					? String(errorMessage).slice(0, 300)
					: null,
				finishedAt,
				durationMs: doc?.startedAt
					? finishedAt - new Date(doc.startedAt)
					: null,
			};
			const res = await AiDeliveryAttempt.updateOne(
				{ deliveryId },
				{ $set: updates },
			);
			// Связать статус доставки с генерацией
			if (doc?.generationAttemptId) {
				await AiGenerationAttempt.updateOne(
					{ attemptId: doc.generationAttemptId },
					{ $set: { deliveryStatus: status } },
				);
			}
			return res;
		},
		'finishDelivery',
	);
};

/**
 * Обёртка для вызова aiService.generateResponse с трекингом.
 * НЕ меняет возвращаемое значение - только добавляет attemptId.
 */
const trackGeneration = async (params, runFn) => {
	const attemptId = await startGeneration(params);
	try {
		const result = await runWithGeneration(attemptId, runFn);
		await finishGeneration(attemptId, {
			status: 'success',
			responseChars: result?.response ? String(result.response).length : 0,
		});
		return { ...result, attemptId };
	} catch (error) {
		const failureStage = classifyGenerationFailure(error);
		await finishGeneration(attemptId, {
			status: 'error',
			failureStage,
			errorCode: error.code || null,
			httpStatus: error.status || null,
			errorMessage: error.message,
		});
		throw error;
	}
};

/** Классификация этапа падения генерации по объекту ошибки. */
const classifyGenerationFailure = error => {
	if (!error) return 'unknown';
	if (error.isPaymentRequired || error.status === 402) return 'provider_http';
	if (error.isLengthLimit || error.finishReason === 'length') {
		return 'empty_response_length';
	}
	if (error.isContentFilter) return 'empty_response';
	if (/ETIMEDOUT|ECONN|timeout|socket hang up|ENOTFOUND|EAI_AGAIN/i.test(
			String(error.code || '') + String(error.message || ''),
		)) {
		return 'provider_network';
	}
	const msg = String(error.message || '');
	if (/AI disabled/i.test(msg)) return 'ai_disabled_check';
	if (/exceeds .* chars|too long/i.test(msg)) return 'reply_too_long';
	if (/after multiple attempts|failed to generate/i.test(msg)) {
		return 'validation';
	}
	return 'generation_error';
};

export default {
	TRACKING_ENABLED,
	startGeneration,
	finishGeneration,
	recordProviderCall,
	runWithGeneration,
	trackGeneration,
	startDelivery,
	recordDeliveryTry,
	finishDelivery,
};
