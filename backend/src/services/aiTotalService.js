// AI Total - агрегации для закрытой страницы /ai-total.
//
// Только чтение из MongoDB (AiGenerationAttempt, AiDeliveryAttempt).
// Никаких текстов сообщений/промптов/секретов здесь нет и не отдаётся.
// Все суммы - в микро-USD (целые), в ответах дублируются в USD.

import AiGenerationAttempt from '../models/AiGenerationAttempt.js';
import AiDeliveryAttempt from '../models/AiDeliveryAttempt.js';
import aiBalanceService from './aiBalanceService.js';

const TZ = process.env.AI_TOTAL_TZ || 'Europe/Kyiv';

const CATEGORIES = ['chat', 'catch_up', 'activity_center', 'test', 'other'];
const BILLING_STATUSES = ['spent', 'not_spent', 'possible'];
const GENERATION_STATUSES = ['success', 'error', 'in_progress', 'cancelled'];
const DELIVERY_STATUSES = [
	'delivered',
	'not_delivered',
	'cancelled',
	'unknown',
	'in_progress',
];

const MAX_LIMIT = 200;
const DEFAULT_LIMIT = 50;

// ---------- работа со временем / часовым поясом ----------

const dtfCache = new Map();
const getDtf = tz => {
	if (!dtfCache.has(tz)) {
		dtfCache.set(
			tz,
			new Intl.DateTimeFormat('en-US', {
				timeZone: tz,
				hourCycle: 'h23',
				year: 'numeric',
				month: '2-digit',
				day: '2-digit',
				hour: '2-digit',
				minute: '2-digit',
				second: '2-digit',
			}),
		);
	}
	return dtfCache.get(tz);
};

const zonedParts = (date, tz = TZ) => {
	const parts = getDtf(tz).formatToParts(date);
	const map = {};
	for (const p of parts) {
		if (p.type !== 'literal') map[p.type] = Number(p.value);
	}
	return {
		year: map.year,
		month: map.month,
		day: map.day,
		hour: map.hour === 24 ? 0 : map.hour,
		minute: map.minute,
		second: map.second,
	};
};

/** Смещение зоны (мс) в конкретный момент: local-as-UTC минус UTC. */
const tzOffsetMs = (date, tz = TZ) => {
	const p = zonedParts(date, tz);
	const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
	return asUtc - Math.floor(date.getTime() / 1000) * 1000;
};

/** Локальная дата/время в зоне TZ -> UTC Date. */
const zonedToUtc = (
	{ year, month, day, hour = 0, minute = 0, second = 0, ms = 0 },
	tz = TZ,
) => {
	const guess = Date.UTC(year, month - 1, day, hour, minute, second, ms);
	let offset = tzOffsetMs(new Date(guess), tz);
	let result = guess - offset;
	const offset2 = tzOffsetMs(new Date(result), tz);
	if (offset2 !== offset) {
		result = guess - offset2;
		offset = offset2;
	}
	return new Date(result);
};

const addDays = (year, month, day, delta) => {
	const d = new Date(Date.UTC(year, month - 1, day + delta));
	return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};

const startOfLocalDay = (baseParts, deltaDays = 0) =>
	zonedToUtc({ ...addDays(baseParts.year, baseParts.month, baseParts.day, deltaDays) });

const pad2 = n => String(n).padStart(2, '0');

/**
 * Парсит пользовательскую дату/время.
 * - '2026-12-17T10:30' или '2026-12-17 10:30' — локальное время TZ
 * - '2026-12-17' — дата; для from = 00:00:00, для to = 23:59:59.999
 * - ISO с Z или смещением ±hh:mm — абсолютный момент
 */
const parseDateParam = (value, { endOfDay = false } = {}) => {
	if (!value) return null;
	const raw = String(value).trim();
	if (!raw) return null;

	// Абсолютный ISO со смещением/Z
	if (/([zZ]|[+-]\d{2}:?\d{2})$/.test(raw)) {
		const d = new Date(raw);
		return Number.isNaN(d.getTime()) ? null : d;
	}

	const m = raw.match(
		/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?$/,
	);
	if (!m) {
		const d = new Date(raw);
		return Number.isNaN(d.getTime()) ? null : d;
	}
	const [, y, mo, d, h, mi, s] = m;
	const hasTime = h !== undefined;
	const parts = {
		year: Number(y),
		month: Number(mo),
		day: Number(d),
	};
	if (hasTime) {
		parts.hour = Number(h);
		parts.minute = Number(mi);
		parts.second = Number(s || 0);
		parts.ms = 0;
	} else if (endOfDay) {
		parts.hour = 23;
		parts.minute = 59;
		parts.second = 59;
		parts.ms = 999;
	}
	const utc = zonedToUtc(parts);
	return Number.isNaN(utc.getTime()) ? null : utc;
};

export const resolveRange = query => {
	const preset = ['today', 'yesterday', '3d', 'week', 'month', 'custom'].includes(
		query?.preset,
	)
		? query.preset
		: 'today';

	const now = new Date();
	const todayParts = zonedParts(now);

	if (preset === 'custom') {
		let from = parseDateParam(query.from, { endOfDay: false });
		let to = parseDateParam(query.to, { endOfDay: true });
		if (!from && !to) {
			// пустой custom -> сегодня
			return {
				preset: 'today',
				from: startOfLocalDay(todayParts, 0),
				to: now,
				timezone: TZ,
				fromLocal: toLocalInput(startOfLocalDay(todayParts, 0)),
				toLocal: toLocalInput(now),
			};
		}
		if (!from) from = startOfLocalDay(todayParts, 0);
		if (!to) to = now;
		if (from > to) [from, to] = [to, from];
		return {
			preset: 'custom',
			from,
			to,
			timezone: TZ,
			fromLocal: toLocalInput(from),
			toLocal: toLocalInput(to),
		};
	}

	let from;
	let to = now;
	switch (preset) {
		case 'yesterday':
			from = startOfLocalDay(todayParts, -1);
			// конец вчерашнего дня (23:59:59.999), без пересечения с сегодняшним 00:00
			to = new Date(startOfLocalDay(todayParts, 0).getTime() - 1);
			break;
		case '3d':
			from = startOfLocalDay(todayParts, -2);
			break;
		case 'week':
			from = startOfLocalDay(todayParts, -6);
			break;
		case 'month':
			from = startOfLocalDay(todayParts, -29);
			break;
		case 'today':
		default:
			from = startOfLocalDay(todayParts, 0);
			break;
	}

	return {
		preset,
		from,
		to,
		timezone: TZ,
		fromLocal: toLocalInput(from),
		toLocal: toLocalInput(to),
	};
};

/** UTC Date -> строка для input[type=datetime-local] в зоне TZ. */
export const toLocalInput = date => {
	const p = zonedParts(date, TZ);
	return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}`;
};

// ---------- разбор фильтров ----------

const parseList = (value, allowed) => {
	if (value === undefined || value === null) return [];
	const raw = Array.isArray(value) ? value.join(',') : String(value);
	const list = raw
		.split(',')
		.map(s => s.trim())
		.filter(Boolean);
	if (list.length === 0 || list.includes('all')) return [];
	return allowed ? list.filter(v => allowed.includes(v)) : list;
};

const parsePaging = (query, limitKey = 'limit', offsetKey = 'offset') => {
	const rawLimit = Number(query?.[limitKey]);
	const rawOffset = Number(query?.[offsetKey]);
	const limit =
		Number.isFinite(rawLimit) && rawLimit > 0
			? Math.min(MAX_LIMIT, Math.floor(rawLimit))
			: DEFAULT_LIMIT;
	const offset =
		Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
	return { limit, offset };
};

export const parseFilters = query => {
	const filters = {
		category: parseList(query?.category, CATEGORIES),
		status: parseList(query?.status, GENERATION_STATUSES),
		billing: parseList(query?.billing, BILLING_STATUSES),
		deliveryStatus: parseList(query?.deliveryStatus, DELIVERY_STATUSES),
		accountId: query?.accountId ? String(query.accountId) : null,
		userId: query?.userId ? String(query.userId) : null,
	};
	filters.requested = {
		category: parseList(query?.category),
		status: parseList(query?.status),
		billing: parseList(query?.billing),
		deliveryStatus: parseList(query?.deliveryStatus),
		accountId: filters.accountId,
		userId: filters.userId,
	};
	return filters;
};

const buildGenerationMatch = (range, filters) => {
	const match = { startedAt: { $gte: range.from, $lte: range.to } };
	if (filters.category.length) match.category = { $in: filters.category };
	if (filters.status.length) match.generationStatus = { $in: filters.status };
	if (filters.billing.length) match.billingStatus = { $in: filters.billing };
	if (filters.accountId) match.accountId = filters.accountId;
	if (filters.userId) match.userId = filters.userId;
	return match;
};

const buildDeliveryMatch = (range, filters) => {
	const match = { startedAt: { $gte: range.from, $lte: range.to } };
	if (filters.category.length) match.category = { $in: filters.category };
	if (filters.deliveryStatus.length) match.status = { $in: filters.deliveryStatus };
	if (filters.accountId) match.accountId = filters.accountId;
	if (filters.userId) match.userId = filters.userId;
	return match;
};

// ---------- общие поля агрегаций ----------

const condSum = (cond, value) => ({
	$sum: { $cond: [cond, value, 0] },
});

const genGroupFields = {
	attempts: { $sum: 1 },
	providerRequests: { $sum: { $ifNull: ['$apiCallCount', 0] } },
	success: condSum({ $eq: ['$generationStatus', 'success'] }, 1),
	error: condSum({ $eq: ['$generationStatus', 'error'] }, 1),
	cancelled: condSum({ $eq: ['$generationStatus', 'cancelled'] }, 1),
	inProgress: condSum({ $eq: ['$generationStatus', 'in_progress'] }, 1),
	promptTokens: { $sum: { $ifNull: ['$totalPromptTokens', 0] } },
	cachedTokens: { $sum: { $ifNull: ['$totalCachedTokens', 0] } },
	completionTokens: { $sum: { $ifNull: ['$totalCompletionTokens', 0] } },
	reasoningTokens: { $sum: { $ifNull: ['$totalReasoningTokens', 0] } },
	totalTokens: { $sum: { $ifNull: ['$totalTokens', 0] } },
	costSpentMicros: condSum(
		{ $eq: ['$billingStatus', 'spent'] },
		{ $ifNull: ['$totalCostUsdMicros', 0] },
	),
	costAllMicros: { $sum: { $ifNull: ['$totalCostUsdMicros', 0] } },
	spentAttempts: condSum({ $eq: ['$billingStatus', 'spent'] }, 1),
	notSpentAttempts: condSum({ $eq: ['$billingStatus', 'not_spent'] }, 1),
	possibleAttempts: condSum({ $eq: ['$billingStatus', 'possible'] }, 1),
	responseChars: { $sum: { $ifNull: ['$responseChars', 0] } },
	avgDurationMs: { $avg: '$durationMs' },
};

const genDeliveryFields = {
	delivered: condSum({ $eq: ['$deliveryStatus', 'delivered'] }, 1),
	notDelivered: condSum({ $eq: ['$deliveryStatus', 'not_delivered'] }, 1),
	cancelledDelivery: condSum({ $eq: ['$deliveryStatus', 'cancelled'] }, 1),
	unknownDelivery: condSum({ $eq: ['$deliveryStatus', 'unknown'] }, 1),
	inProgressDelivery: condSum({ $eq: ['$deliveryStatus', 'in_progress'] }, 1),
	notAttemptedDelivery: condSum(
		{ $eq: ['$deliveryStatus', 'not_attempted'] },
		1,
	),
};

const genFieldsAll = { ...genGroupFields, ...genDeliveryFields };

const deliveryGroupFields = {
	total: { $sum: 1 },
	delivered: condSum({ $eq: ['$status', 'delivered'] }, 1),
	notDelivered: condSum({ $eq: ['$status', 'not_delivered'] }, 1),
	cancelled: condSum({ $eq: ['$status', 'cancelled'] }, 1),
	inProgress: condSum({ $eq: ['$status', 'in_progress'] }, 1),
	unknown: condSum({ $eq: ['$status', 'unknown'] }, 1),
	tries: { $sum: { $ifNull: ['$attemptCount', 0] } },
	responseChars: { $sum: { $ifNull: ['$responseChars', 0] } },
	avgDurationMs: { $avg: '$durationMs' },
};

const roundNum = n =>
	n === null || n === undefined || Number.isNaN(Number(n))
		? 0
		: Math.round(Number(n) * 100) / 100;

const usd = micros => Math.round((Number(micros) || 0)) / 1e6;

const normalizeGenStats = s => {
	const src = s || {};
	const out = {};
	for (const k of Object.keys(genFieldsAll)) {
		const v = src[k];
		if (
			[
				'avgDurationMs',
			].includes(k)
		) {
			out[k] = v === null || v === undefined ? null : roundNum(v);
		} else {
			out[k] = Number(v) || 0;
		}
	}
	out.costSpentUsd = usd(out.costSpentMicros);
	out.costAllUsd = usd(out.costAllMicros);
	return out;
};

const normalizeDeliveryStats = d => {
	const src = d || {};
	const out = {};
	for (const k of Object.keys(deliveryGroupFields)) {
		out[k] =
			k === 'avgDurationMs'
				? src[k] === null || src[k] === undefined
					? null
					: roundNum(src[k])
				: Number(src[k]) || 0;
	}
	return out;
};

// ---------- безопасные DTO для таблиц ----------

const toCallDto = c => ({
	n: c.n,
	startedAt: c.startedAt,
	durationMs: c.durationMs ?? null,
	httpStatus: c.httpStatus ?? null,
	finishReason: c.finishReason ?? null,
	promptTokens: c.promptTokens || 0,
	cachedTokens: c.cachedTokens || 0,
	completionTokens: c.completionTokens || 0,
	reasoningTokens: c.reasoningTokens || 0,
	totalTokens: c.totalTokens || 0,
	costUsdMicros: c.costUsdMicros || 0,
	costUsd: usd(c.costUsdMicros),
	billingStatus: c.billingStatus || 'not_spent',
	errorCode: c.errorCode ?? null,
	errorMessage: c.errorMessage ?? null,
});

const toGenerationDto = doc => ({
	attemptId: doc.attemptId,
	category: doc.category,
	trigger: doc.trigger ?? null,
	userId: doc.userId ?? null,
	accountId: doc.accountId ?? null,
	profileUid: doc.profileUid ?? null,
	chatId: doc.chatId ?? null,
	generationStatus: doc.generationStatus || 'in_progress',
	failureStage: doc.failureStage ?? null,
	errorCode: doc.errorCode ?? null,
	httpStatus: doc.httpStatus ?? null,
	errorMessage: doc.errorMessage ?? null,
	deliveryStatus: doc.deliveryStatus || 'not_attempted',
	billingStatus: doc.billingStatus || 'not_spent',
	responseChars: doc.responseChars || 0,
	apiCallCount: doc.apiCallCount || 0,
	promptTokens: doc.totalPromptTokens || 0,
	cachedTokens: doc.totalCachedTokens || 0,
	completionTokens: doc.totalCompletionTokens || 0,
	reasoningTokens: doc.totalReasoningTokens || 0,
	totalTokens: doc.totalTokens || 0,
	costUsdMicros: doc.totalCostUsdMicros || 0,
	costUsd: usd(doc.totalCostUsdMicros),
	startedAt: doc.startedAt,
	finishedAt: doc.finishedAt ?? null,
	durationMs: doc.durationMs ?? null,
	apiCalls: Array.isArray(doc.apiCalls) ? doc.apiCalls.map(toCallDto) : [],
});

const toDeliveryDto = doc => ({
	deliveryId: doc.deliveryId,
	generationAttemptId: doc.generationAttemptId ?? null,
	category: doc.category,
	userId: doc.userId ?? null,
	accountId: doc.accountId ?? null,
	profileUid: doc.profileUid ?? null,
	chatId: doc.chatId ?? null,
	status: doc.status || 'in_progress',
	alreadyPresent: !!doc.alreadyPresent,
	attemptCount: doc.attemptCount || 0,
	attempts: Array.isArray(doc.attempts)
		? doc.attempts.map(a => ({
				n: a.n,
				method: a.method ?? null,
				success: !!a.success,
				delivered: !!a.delivered,
				verifiedBy: a.verifiedBy ?? null,
				error: a.error ?? null,
			}))
		: [],
	errorMessage: doc.errorMessage ?? null,
	responseChars: doc.responseChars || 0,
	startedAt: doc.startedAt,
	finishedAt: doc.finishedAt ?? null,
	durationMs: doc.durationMs ?? null,
});

// ---------- агрегации ----------

const getSeriesUnit = (from, to) => {
	const spanHours = (to.getTime() - from.getTime()) / 3600000;
	if (spanHours <= 48) return 'hour';
	if (spanHours <= 24 * 14) return 'day';
	return 'day';
};

const getGenerationAggregates = async (range, filters, { limit, offset }) => {
	const match = buildGenerationMatch(range, filters);
	const unit = getSeriesUnit(range.from, range.to);

	const timeseriesGroup = {
		// MongoDB 4.4: $dateTrunc ещё недоступен (появился в 5.0), поэтому
		// группируем по локальной строке через $dateToString с timezone,
		// а в JS превращаем её обратно в UTC-момент для графика.
		_id: {
			$dateToString: {
				date: '$startedAt',
				format: unit === 'hour' ? '%Y-%m-%dT%H:00' : '%Y-%m-%d',
				timezone: TZ,
			},
		},
		attempts: { $sum: 1 },
		success: condSum({ $eq: ['$generationStatus', 'success'] }, 1),
		error: condSum({ $eq: ['$generationStatus', 'error'] }, 1),
		providerRequests: { $sum: { $ifNull: ['$apiCallCount', 0] } },
		promptTokens: { $sum: { $ifNull: ['$totalPromptTokens', 0] } },
		cachedTokens: { $sum: { $ifNull: ['$totalCachedTokens', 0] } },
		completionTokens: { $sum: { $ifNull: ['$totalCompletionTokens', 0] } },
		reasoningTokens: { $sum: { $ifNull: ['$totalReasoningTokens', 0] } },
		totalTokens: { $sum: { $ifNull: ['$totalTokens', 0] } },
		costSpentMicros: condSum(
			{ $eq: ['$billingStatus', 'spent'] },
			{ $ifNull: ['$totalCostUsdMicros', 0] },
		),
	};

	const [agg] = await AiGenerationAttempt.aggregate([
		{ $match: match },
		{
			$facet: {
				summary: [{ $group: { _id: null, ...genFieldsAll } }],
				byCategory: [
					{
						$group: {
							_id: '$category',
							...genFieldsAll,
						},
					},
					{ $sort: { _id: 1 } },
				],
				byBilling: [
					{
						$group: {
							_id: '$billingStatus',
							attempts: { $sum: 1 },
							costMicros: { $sum: { $ifNull: ['$totalCostUsdMicros', 0] } },
							totalTokens: { $sum: { $ifNull: ['$totalTokens', 0] } },
						},
					},
					{ $sort: { _id: 1 } },
				],
				callStats: [
					{ $unwind: '$apiCalls' },
					{
						$group: {
							_id: '$apiCalls.billingStatus',
							calls: { $sum: 1 },
							promptTokens: { $sum: { $ifNull: ['$apiCalls.promptTokens', 0] } },
							cachedTokens: { $sum: { $ifNull: ['$apiCalls.cachedTokens', 0] } },
							completionTokens: {
								$sum: { $ifNull: ['$apiCalls.completionTokens', 0] },
							},
							reasoningTokens: {
								$sum: { $ifNull: ['$apiCalls.reasoningTokens', 0] },
							},
							totalTokens: { $sum: { $ifNull: ['$apiCalls.totalTokens', 0] } },
							costMicros: {
								$sum: { $ifNull: ['$apiCalls.costUsdMicros', 0] },
							},
						},
					},
				],
				timeseries: [
					{ $group: timeseriesGroup },
					{ $sort: { _id: 1 } },
				],
			},
		},
	]);

	const summary = normalizeGenStats(agg?.summary?.[0]);

	const byCategory = (agg?.byCategory || []).map(row => {
		const stats = normalizeGenStats(row);
		return { category: row._id, ...stats };
	});

	const byBilling = (agg?.byBilling || []).map(row => ({
		billingStatus: row._id,
		attempts: row.attempts || 0,
		costMicros: row.costMicros || 0,
		costUsd: usd(row.costMicros),
		totalTokens: row.totalTokens || 0,
	}));

	const callsByStatus = { spent: null, not_spent: null, possible: null };
	for (const status of BILLING_STATUSES) {
		callsByStatus[status] = {
			count: 0,
			promptTokens: 0,
			cachedTokens: 0,
			completionTokens: 0,
			reasoningTokens: 0,
			totalTokens: 0,
			costMicros: 0,
			costUsd: 0,
		};
	}
	for (const row of agg?.callStats || []) {
		const key = BILLING_STATUSES.includes(row._id) ? row._id : 'not_spent';
		callsByStatus[key] = {
			count: row.calls || 0,
			promptTokens: row.promptTokens || 0,
			cachedTokens: row.cachedTokens || 0,
			completionTokens: row.completionTokens || 0,
			reasoningTokens: row.reasoningTokens || 0,
			totalTokens: row.totalTokens || 0,
			costMicros: row.costMicros || 0,
			costUsd: usd(row.costMicros),
		};
	}

	const bucketKeyToIso = key => {
		if (typeof key === 'string') {
			const m = key.match(
				/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/,
			);
			if (m) {
				try {
					return zonedToUtc({
						year: Number(m[1]),
						month: Number(m[2]),
						day: Number(m[3]),
						hour: Number(m[4] || 0),
						minute: Number(m[5] || 0),
					}).toISOString();
				} catch {
					return key;
				}
			}
			return key;
		}
		return key instanceof Date ? key.toISOString() : key;
	};

	const timeseries = (agg?.timeseries || []).map(row => ({
		bucket: bucketKeyToIso(row._id),
		attempts: row.attempts || 0,
		success: row.success || 0,
		error: row.error || 0,
		providerRequests: row.providerRequests || 0,
		promptTokens: row.promptTokens || 0,
		cachedTokens: row.cachedTokens || 0,
		completionTokens: row.completionTokens || 0,
		reasoningTokens: row.reasoningTokens || 0,
		totalTokens: row.totalTokens || 0,
		costSpentMicros: row.costSpentMicros || 0,
		costSpentUsd: usd(row.costSpentMicros),
	}));

	const [docs, listedTotal] = await Promise.all([
		AiGenerationAttempt.find(match)
			.sort({ startedAt: -1, createdAt: -1 })
			.skip(offset)
			.limit(limit)
			.lean(),
		AiGenerationAttempt.countDocuments(match),
	]);

	return {
		summary,
		byCategory,
		byBilling,
		callsByStatus,
		timeseries,
		seriesUnit: unit,
		generations: {
			total: listedTotal,
			limit,
			offset,
			items: docs.map(toGenerationDto),
		},
	};
};

const getDeliveryAggregates = async (range, filters, { limit, offset }) => {
	const match = buildDeliveryMatch(range, filters);

	const [agg] = await AiDeliveryAttempt.aggregate([
		{ $match: match },
		{
			$facet: {
				summary: [{ $group: { _id: null, ...deliveryGroupFields } }],
				byStatus: [
					{
						$group: {
							_id: '$status',
							count: { $sum: 1 },
							tries: { $sum: { $ifNull: ['$attemptCount', 0] } },
						},
					},
					{ $sort: { _id: 1 } },
				],
				byCategory: [
					{
						$group: {
							_id: '$category',
							...deliveryGroupFields,
						},
					},
					{ $sort: { _id: 1 } },
				],
			},
		},
	]);

	const summary = normalizeDeliveryStats(agg?.summary?.[0]);
	const byStatus = (agg?.byStatus || []).map(row => ({
		status: row._id,
		count: row.count || 0,
		tries: row.tries || 0,
	}));
	const byCategory = (agg?.byCategory || []).map(row => ({
		category: row._id,
		...normalizeDeliveryStats(row),
	}));

	const [docs, total] = await Promise.all([
		AiDeliveryAttempt.find(match)
			.sort({ startedAt: -1, createdAt: -1 })
			.skip(offset)
			.limit(limit)
			.lean(),
		AiDeliveryAttempt.countDocuments(match),
	]);

	return {
		summary,
		byStatus,
		byCategory,
		deliveries: {
			total,
			limit,
			offset,
			items: docs.map(toDeliveryDto),
		},
	};
};

// ---------- публичные методы ----------

export const getData = async query => {
	const range = resolveRange(query);
	const filters = parseFilters(query);
	const genPaging = parsePaging(query, 'limit', 'offset');
	const delPaging = parsePaging(query, 'deliveryLimit', 'deliveryOffset');

	const [gen, del, balance] = await Promise.all([
		getGenerationAggregates(range, filters, genPaging),
		getDeliveryAggregates(range, filters, delPaging),
		aiBalanceService.getOverview({ from: range.from, to: range.to }),
	]);

	const trackingEnabled = process.env.AI_TOTAL_TRACKING !== 'false';

	return {
		generatedAt: new Date().toISOString(),
		timezone: range.timezone,
		trackingEnabled,
		range,
		filters: filters.requested,
		appliedFilters: {
			category: filters.category,
			status: filters.status,
			billing: filters.billing,
			deliveryStatus: filters.deliveryStatus,
			accountId: filters.accountId,
			userId: filters.userId,
		},
		available: {
			categories: CATEGORIES,
			billingStatuses: BILLING_STATUSES,
			generationStatuses: GENERATION_STATUSES,
			deliveryStatuses: DELIVERY_STATUSES,
		},
		summary: gen.summary,
		callsByStatus: gen.callsByStatus,
		byCategory: gen.byCategory,
		byBilling: gen.byBilling,
		timeseries: gen.timeseries,
		seriesUnit: gen.seriesUnit,
		generations: gen.generations,
		deliveriesSummary: del.summary,
		deliveriesByStatus: del.byStatus,
		deliveriesByCategory: del.byCategory,
		deliveries: del.deliveries,
		balance,
	};
};

export const getDeliveries = async query => {
	const range = resolveRange(query);
	const filters = parseFilters(query);
	const paging = parsePaging(query, 'limit', 'offset');
	// отдельный эндпоинт доставок: если статус не задан — все
	const del = await getDeliveryAggregates(range, filters, paging);
	return {
		generatedAt: new Date().toISOString(),
		timezone: range.timezone,
		range,
		filters: filters.requested,
		summary: del.summary,
		byStatus: del.byStatus,
		byCategory: del.byCategory,
		deliveries: del.deliveries,
	};
};

export const getBalance = async query => {
	const range = resolveRange(query);
	const filters = parseFilters(query);
	const match = buildGenerationMatch(range, filters);

	const [agg] = await AiGenerationAttempt.aggregate([
		{ $match: match },
		{
			$group: {
				_id: null,
				attempts: { $sum: 1 },
				providerRequests: { $sum: { $ifNull: ['$apiCallCount', 0] } },
				totalTokens: { $sum: { $ifNull: ['$totalTokens', 0] } },
				costSpentMicros: condSum(
					{ $eq: ['$billingStatus', 'spent'] },
					{ $ifNull: ['$totalCostUsdMicros', 0] },
				),
			},
		},
	]);

	const overview = await aiBalanceService.getOverview({
		from: range.from,
		to: range.to,
	});

	const summary = agg || {
		attempts: 0,
		providerRequests: 0,
		totalTokens: 0,
		costSpentMicros: 0,
	};

	return {
		generatedAt: new Date().toISOString(),
		timezone: range.timezone,
		range,
		balance: overview,
		estimatedSpend: {
			costSpentMicros: summary.costSpentMicros || 0,
			costSpentUsd: usd(summary.costSpentMicros),
			attempts: summary.attempts || 0,
			providerRequests: summary.providerRequests || 0,
			totalTokens: summary.totalTokens || 0,
		},
	};
};

export default {
	resolveRange,
	parseFilters,
	getData,
	getDeliveries,
	getBalance,
	toLocalInput,
};
