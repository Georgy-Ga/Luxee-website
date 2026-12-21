// Сервис баланса DeepSeek.
//
// Раз в N минут (AI_BALANCE_POLL_MS, по умолчанию 5 минут) запрашивает
// GET /user/balance с серверным ключом AI_API_KEY и сохраняет снимок в Mongo.
// Ключ НИКОГДА не логируется и не отдаётся наружу. Ошибки сети не ломают
// сервер: сохраняется снимок isAvailable=false с коротким описанием ошибки.

import axios from 'axios';
import AiBalanceSnapshot from '../models/AiBalanceSnapshot.js';

const BALANCE_URL =
	process.env.AI_BALANCE_URL || 'https://api.deepseek.com/user/balance';
const POLL_MS = (() => {
	const n = Number(process.env.AI_BALANCE_POLL_MS);
	return Number.isFinite(n) && n >= 30000 ? Math.floor(n) : 300000;
})();
const POLLING_ENABLED = process.env.AI_BALANCE_POLLING !== 'false';
const MAX_SNAPSHOTS_IN_RANGE = 2000;

let started = false;
let timer = null;
let polling = false;
let lastPollStartedAt = null;
let lastPollFinishedAt = null;
let lastPollError = null;

const toNumberOrNull = v => {
	if (v === null || v === undefined || v === '') return null;
	const n = Number(v);
	return Number.isFinite(n) ? n : null;
};

const safeError = error => {
	const status = error?.response?.status;
	const code = error?.code;
	if (status) return `HTTP ${status}${code ? ` (${code})` : ''}`;
	if (code) return String(code);
	return String(error?.message || 'balance request failed').slice(0, 200);
};

const writeSnapshot = doc =>
	AiBalanceSnapshot.create(doc).catch(error => {
		console.warn('[AI_BALANCE] failed to save snapshot:', error.message);
		return null;
	});

/**
 * Один запрос баланса + запись снимка. Никогда не бросает.
 */
export const takeSnapshot = async () => {
	if (polling) return null;
	polling = true;
	lastPollStartedAt = new Date();
	try {
		const apiKey = process.env.AI_API_KEY;
		if (!apiKey) {
			lastPollError = 'AI_API_KEY is not configured';
			return await writeSnapshot({
				isAvailable: false,
				errorMessage: lastPollError,
			});
		}

		const response = await axios.get(BALANCE_URL, {
			headers: {
				Authorization: `Bearer ${apiKey}`,
				Accept: 'application/json',
			},
			timeout: 15000,
		});

		const data = response.data || {};
		const infos = Array.isArray(data.balance_infos) ? data.balance_infos : [];
		const info =
			infos.find(x => String(x?.currency || '').toUpperCase() === 'USD') ||
			infos[0] ||
			{};

		const snapshot = {
			isAvailable: data.is_available === true || infos.length > 0,
			currency: info.currency ? String(info.currency).toUpperCase() : 'USD',
			totalBalance: toNumberOrNull(info.total_balance),
			grantedBalance: toNumberOrNull(info.granted_balance),
			toppedUpBalance: toNumberOrNull(info.topped_up_balance),
			errorMessage: data.is_available === false ? 'Account balance is not available' : null,
		};

		const saved = await writeSnapshot(snapshot);
		lastPollError = null;
		return saved;
	} catch (error) {
		const msg = safeError(error);
		lastPollError = msg;
		console.warn('[AI_BALANCE] poll failed:', msg);
		return await writeSnapshot({
			isAvailable: false,
			errorMessage: msg,
		});
	} finally {
		polling = false;
		lastPollFinishedAt = new Date();
	}
};

/**
 * Запуск фонового опроса. Идемпотентно; интервал настраивается env.
 */
export const startPolling = ({ initialDelayMs = 12000 } = {}) => {
	if (started || !POLLING_ENABLED) return;
	started = true;

	const schedule = delay => {
		timer = setTimeout(async () => {
			try {
				await takeSnapshot();
			} catch (error) {
				console.warn('[AI_BALANCE] unexpected poll error:', error.message);
			}
			if (started) schedule(POLL_MS);
		}, delay);
		if (typeof timer.unref === 'function') timer.unref();
	};

	schedule(Math.max(0, initialDelayMs));
	console.log(
		`[AI_BALANCE] ✓ Balance polling started (every ${Math.round(POLL_MS / 1000)}s)`,
	);
};

export const stopPolling = () => {
	started = false;
	if (timer) {
		clearTimeout(timer);
		timer = null;
	}
};

const toSnapshotDto = doc => {
	if (!doc) return null;
	return {
		id: String(doc._id),
		isAvailable: !!doc.isAvailable,
		currency: doc.currency || 'USD',
		totalBalance: doc.totalBalance ?? null,
		grantedBalance: doc.grantedBalance ?? null,
		toppedUpBalance: doc.toppedUpBalance ?? null,
		errorMessage: doc.errorMessage ?? null,
		createdAt: doc.createdAt,
	};
};

/**
 * Обзор баланса для выбранного периода.
 * latestSuccess - последний успешный снимок (текущий баланс),
 * latestAttempt - последняя попытка опроса (может быть ошибкой).
 * snapshots - успешные снимки внутри периода (для динамики/графика).
 * startBalance / endBalance / delta - изменение баланса за период (если есть).
 */
export const getOverview = async ({ from, to } = {}) => {
	const fromDate = from instanceof Date ? from : null;
	const toDate = to instanceof Date ? to : null;

	try {
		const [latestAttempt, latestSuccess, snapshots, startSnap, endSnap] =
			await Promise.all([
				AiBalanceSnapshot.findOne({}).sort({ createdAt: -1 }).lean(),
				AiBalanceSnapshot.findOne({ isAvailable: true, totalBalance: { $ne: null } })
					.sort({ createdAt: -1 })
					.lean(),
				AiBalanceSnapshot.find({
					isAvailable: true,
					totalBalance: { $ne: null },
					...(fromDate || toDate
						? {
								createdAt: {
									...(fromDate ? { $gte: fromDate } : {}),
									...(toDate ? { $lte: toDate } : {}),
								},
							}
						: {}),
				})
					.sort({ createdAt: 1 })
					.limit(MAX_SNAPSHOTS_IN_RANGE)
					.lean(),
				fromDate
					? AiBalanceSnapshot.findOne({
							isAvailable: true,
							totalBalance: { $ne: null },
							createdAt: { $lte: fromDate },
						})
							.sort({ createdAt: -1 })
							.lean()
					: null,
				toDate
					? AiBalanceSnapshot.findOne({
							isAvailable: true,
							totalBalance: { $ne: null },
							createdAt: { $lte: toDate },
						})
							.sort({ createdAt: -1 })
							.lean()
					: null,
			]);

		const startBalance = startSnap ? Number(startSnap.totalBalance) : null;
		const endBalance = endSnap ? Number(endSnap.totalBalance) : null;
		const delta =
			startBalance !== null && endBalance !== null
				? Math.round((endBalance - startBalance) * 1e6) / 1e6
				: null;

		return {
			enabled: POLLING_ENABLED,
			pollIntervalMs: POLL_MS,
			polling,
			lastPollStartedAt,
			lastPollFinishedAt,
			lastPollError,
			latest: toSnapshotDto(latestSuccess),
			latestAttempt: toSnapshotDto(latestAttempt),
			snapshots: snapshots.map(toSnapshotDto),
			periodBalance: {
				start: startBalance,
				end: endBalance,
				delta,
				currency:
					(endSnap && endSnap.currency) ||
					(startSnap && startSnap.currency) ||
					'USD',
			},
		};
	} catch (error) {
		console.warn('[AI_BALANCE] overview failed:', error.message);
		return {
			enabled: POLLING_ENABLED,
			pollIntervalMs: POLL_MS,
			polling,
			lastPollStartedAt,
			lastPollFinishedAt,
			lastPollError: error.message,
			latest: null,
			latestAttempt: null,
			snapshots: [],
			periodBalance: { start: null, end: null, delta: null, currency: 'USD' },
		};
	}
};

export default {
	takeSnapshot,
	startPolling,
	stopPolling,
	getOverview,
};
