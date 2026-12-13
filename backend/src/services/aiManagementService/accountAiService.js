// Сервис управления AI для аккаунтов

import LuxeeAccountModel from '../../models/LuxeeAccountModel.js';
import aiBrowserContextService from '../browser/aiBrowserContextService.js';
import aiAutoResponseService from '../aiAutoResponseService.js';
import socketService from '../socketService.js';

// Сериализация переключений одного аккаунта: одновременные клики админа
// и оператора (read-modify-write) иначе дают last-writer-wins + рассинхрон
// "движок работает, а кнопки OFF" (или наоборот). Очередь на аккаунт,
// разные аккаунты идут параллельно. Блокировок наружу нет — только цепочка.
const toggleLocks = new Map(); // accountId -> Promise (хвост очереди)
const withAccountLock = async (accountId, fn) => {
	const key = String(accountId);
	const prev = toggleLocks.get(key) || Promise.resolve();
	let releaseNext;
	const next = new Promise(res => {
		releaseNext = res;
	});
	toggleLocks.set(key, next);
	await prev.catch(() => {});
	try {
		return await fn();
	} finally {
		releaseNext();
		if (toggleLocks.get(key) === next) toggleLocks.delete(key);
	}
};

export const getAllAccountsAiStatus = async () => {
	try {
		const accounts = await LuxeeAccountModel.find()
			.select('user luxeeEmail aiEnabled aiEnabledByAdmin aiSelfToggleAllowed')
			.populate('user', 'email')
			.sort({ createdAt: 1 });
		return accounts;
	} catch (error) {
		console.error('[AI Management Service] Error getting accounts AI status:', error);
		throw error;
	}
};

export const getUserAccountsAiStatus = async (userId) => {
	try {
		const accounts = await LuxeeAccountModel.find({ user: userId })
			.select('luxeeEmail aiEnabled aiEnabledByAdmin aiSelfToggleAllowed')
			.sort({ createdAt: 1 });
		return accounts;
	} catch (error) {
		console.error('[AI Management Service] Error getting user accounts AI status:', error);
		throw error;
	}
};

export const getAccountAiStatus = async (userId, accountId) => {
	try {
		const account = await LuxeeAccountModel.findOne({
			_id: accountId,
			user: userId,
		}).select('luxeeEmail aiEnabled aiEnabledByAdmin aiSelfToggleAllowed');

		if (!account) {
			throw new Error('Account not found');
		}
		return account;
	} catch (error) {
		console.error('[AI Management Service] Error getting account AI status:', error);
		throw error;
	}
};

export const setAccountAiByAdmin = async (accountId, enabled) => {
	return withAccountLock(accountId, async () => {
	try {
		// ВАЖНО: Когда админ разрешает AI, он автоматически включается (aiEnabled = true)
		// Концепция: админ разрешил = сразу включено, пользователь НЕ может сам включить
	const account = await LuxeeAccountModel.findByIdAndUpdate(
		accountId,
		{ 
			aiEnabledByAdmin: enabled,
			aiEnabled: enabled  // Админ контролирует ОБА флага
		},
		{ returnDocument: 'after' },
	).select('luxeeEmail aiEnabled aiEnabledByAdmin aiSelfToggleAllowed user');

		if (!account) {
			throw new Error('Account not found');
		}

	console.log(
		`[AI Management Service] Admin set AI for account ${accountId} (${account.luxeeEmail}):`,
		`aiEnabledByAdmin=${enabled}, aiEnabled=${enabled}`
	);

	// Админ управляет только аккаунтом, user управляется отдельно через userAiService

		if (enabled) {
			// Создаём AI контекст и запускаем автоответы при включении
			try {
				console.log(`[AI Management Service] Creating AI context for account ${accountId}...`);
				await aiBrowserContextService.getOrCreateAiContext(accountId);
				console.log(`[AI Management Service] ✓ AI context created for account ${accountId}`);
				
				// Запускаем автоответы
				console.log(`[AI Management Service] Starting auto-response for account ${accountId}...`);
				await aiAutoResponseService.start(accountId);
				console.log(`[AI Management Service] ✓ Auto-response started for account ${accountId}`);
			} catch (error) {
				console.error(`[AI Management Service] ✗ Failed to create AI context or start auto-response for account ${accountId}:`, error);
			}
		} else {
			// Останавливаем автоответы и закрываем AI контекст при выключении.
			// ВАЖНО: teardown Playwright (closeAiContext + offline-all через новый
			// контекст) может висеть минутами — поэтому здесь тоже отвечаем СРАЗУ
			// по факту БД, а остановка движка идёт в фоне (см. toggleAccountAi ниже).
			console.log(`[AI Management Service] Stopping AI for account ${accountId} (background)...`);
			const accountIdStr = accountId.toString();
			void (async () => {
				try {
					await aiAutoResponseService.stop(accountIdStr);
					console.log(`[AI Management Service] ✓ Auto-response stopped for account ${accountIdStr} (background)`);
					await aiBrowserContextService.closeAiContext(accountIdStr);
					console.log(`[AI Management Service] ✓ AI context closed for account ${accountIdStr} (background)`);
				} catch (error) {
					console.error(`[AI Management Service] ✗ Background stop failed for account ${accountIdStr}:`, error?.message);
				}
			})();
		}

		// Emit Socket.io событие для синхронизации — СТРОГО ПОСЛЕ действия:
		// раньше слали намерение до старта движка; упал старт — UI врал ON
		// при мёртвом движке. Теперь перечитываем БД и шлём ФАКТ.
		const fresh = await LuxeeAccountModel.findById(accountId).select(
			'luxeeEmail aiEnabled aiEnabledByAdmin aiSelfToggleAllowed user',
		);
		if (fresh) {
			socketService.emitAccountAIChanged(
				accountId,
				fresh.user.toString(),
				fresh.aiEnabled,
				fresh.aiEnabledByAdmin,
				fresh.aiSelfToggleAllowed,
				'admin',
			);
		}

		return fresh || account;
	} catch (error) {
		console.error('[AI Management Service] Error setting account AI by admin:', error);
		throw error;
	}
	});
};

export const toggleAccountAi = async (userId, accountId) => {
	return withAccountLock(accountId, async () => {
	try {
		const account = await LuxeeAccountModel.findOne({
			_id: accountId,
			user: userId,
		});

		if (!account) {
			throw new Error('Account not found');
		}

		const newStatus = !account.aiEnabled;

		// ВАЖНО: Пользователь может ВЫКЛЮЧИТЬ AI, но НЕ может ВКЛЮЧИТЬ без разрешения админа
		// или без права на самоуправление (aiSelfToggleAllowed), выданного админом
		if (newStatus === true && !account.aiEnabledByAdmin && !account.aiSelfToggleAllowed) {
			throw new Error('AI disabled by admin. Cannot enable. Contact administrator.');
		}

		account.aiEnabled = newStatus;
		if (newStatus === false) {
			account.aiEnabledByAdmin = false;
		}
		await account.save();

		console.log(
			`[AI Management Service] User ${userId} toggled AI for account ${accountId}:`,
			`aiEnabled=${newStatus}, aiEnabledByAdmin=${account.aiEnabledByAdmin}, aiSelfToggleAllowed=${account.aiSelfToggleAllowed}`
		);

		if (account.aiEnabled && (account.aiEnabledByAdmin || account.aiSelfToggleAllowed)) {
			// Запускаем автоответы если AI включен и админ разрешил
			try {
				console.log(`[AI Management Service] Starting auto-response for account ${accountId}...`);
				await aiAutoResponseService.start(accountId);
				console.log(`[AI Management Service] ✓ Auto-response started for account ${accountId}`);
			} catch (error) {
				console.error(`[AI Management Service] ✗ Failed to start auto-response for account ${accountId}:`, error);
			}
		} else {
			// Останавливаем автоответы если AI выключен.
			// ВАЖНО: отвечаем HTTP СРАЗУ по факту БД (сохранено выше), а тяжёлый
			// teardown Playwright идёт в фоне. Иначе запрос висит минутами:
			// stop() внутри делает closeAiContext + offline-all через НОВЫЙ
			// контекст браузера — фронт крутит спиннер вечно, а socket-эмит
			// (ниже) не уходит второму браузеру того же userId.
			// Безопасность фона: цикл AI каждые 5с перечитывает canAccountUseAi
			// из БД и сам останавливается при aiEnabled=false; потерянный
			// контекст пересоздаётся при следующем включении.
			const accountIdStr = accountId.toString();
			void (async () => {
				try {
					console.log(`[AI Management Service] Stopping auto-response for account ${accountIdStr} (background)...`);
					await aiAutoResponseService.stop(accountIdStr);
					// Небольшая задержка перед закрытием контекста чтобы избежать race condition
					await new Promise(resolve => setTimeout(resolve, 100));
					await aiBrowserContextService.closeAiContext(accountIdStr);
					console.log(`[AI Management Service] ✓ Auto-response stopped for account ${accountIdStr} (background)`);
				} catch (error) {
					console.error(`[AI Management Service] ✗ Background stop failed for account ${accountIdStr}:`, error?.message);
				}
			})();
		}

		// Emit Socket.io событие для синхронизации — СТРОГО ПОСЛЕ действия,
		// с фактическими значениями из БД (а не с намерением до старта движка).
		const fresh = await LuxeeAccountModel.findOne({
			_id: accountId,
			user: userId,
		}).select('aiEnabled aiEnabledByAdmin aiSelfToggleAllowed');
		if (fresh) {
			socketService.emitAccountAIChanged(
				accountId,
				userId,
				fresh.aiEnabled,
				fresh.aiEnabledByAdmin,
				fresh.aiSelfToggleAllowed,
				'user',
			);
		}

		return fresh || account;
	} catch (error) {
		console.error('[AI Management Service] Error toggling account AI:', error);
		throw error;
	}
	});
};

export const canAccountUseAi = async (userId, accountId) => {
	try {
		const account = await LuxeeAccountModel.findOne({
			_id: accountId,
			user: userId,
		}).select('aiEnabled aiEnabledByAdmin aiSelfToggleAllowed');

		if (!account) {
			return false;
		}
		return account.aiEnabled && (account.aiEnabledByAdmin || account.aiSelfToggleAllowed);
	} catch (error) {
		console.error('[AI Management Service] Error checking if account can use AI:', error);
		return false;
	}
};

export const enableAccountAi = async (userId, accountId, adminId) => {
	try {
		await setAccountAiByAdmin(accountId, true);
		console.log(`[AI Management Service] Admin ${adminId} enabled AI for account ${accountId}`);
	} catch (error) {
		console.error('[AI Management Service] Error enabling account AI:', error);
		throw error;
	}
};

export const disableAccountAi = async (userId, accountId, adminId) => {
	try {
		await setAccountAiByAdmin(accountId, false);
		console.log(`[AI Management Service] Admin ${adminId} disabled AI for account ${accountId}`);
	} catch (error) {
		console.error('[AI Management Service] Error disabling account AI:', error);
		throw error;
	}
};

export const toggleAllMyAccountsAi = async (userId) => {
	try {
		const accounts = await LuxeeAccountModel.find({ user: userId });
		
		if (accounts.length === 0) {
			return { message: 'No accounts found', updated: 0 };
		}
		
		// Определяем действие: если ВСЕ включены - выключаем все, иначе - включаем только выключенные
		const allEnabled = accounts.every(acc => acc.aiEnabled);
		
		console.log(`[AI Management Service] User ${userId} toggling AI for ${accounts.length} accounts. All enabled: ${allEnabled}`);
		
		let updated = 0;
		const results = [];
		const changedAccounts = [];
		
		for (const account of accounts) {
			try {
				let shouldChange = false;
				let newStatus = account.aiEnabled;
				
				if (allEnabled) {
					// ВСЕ включены → выключаем все
					shouldChange = true;
					newStatus = false;
					account.aiEnabledByAdmin = false;
					// aiSelfToggleAllowed НЕ сбрасываем — только админ может менять это право
				} else {
					// Не все включены → включаем только те что выключены
					if (!account.aiEnabled && (account.aiEnabledByAdmin || account.aiSelfToggleAllowed)) {
						// Включаем только если выключен И (админ разрешил ИЛИ выдано право自我управления)
						shouldChange = true;
						newStatus = true;
					}
				}
				
				if (!shouldChange) {
					console.log(`[AI Management Service] Skipping account ${account._id}: no change needed (aiEnabled=${account.aiEnabled}, aiEnabledByAdmin=${account.aiEnabledByAdmin}, aiSelfToggleAllowed=${account.aiSelfToggleAllowed})`);
					results.push({ accountId: account._id, status: 'skipped', reason: 'No change needed' });
					continue;
				}
				
				account.aiEnabled = newStatus;
				await account.save();
				
				// ✅ FIX: Перезагружаем аккаунт из БД для получения актуальных данных
			const freshAccount = await LuxeeAccountModel.findById(account._id).select('aiEnabled aiEnabledByAdmin aiSelfToggleAllowed');
			
				if (newStatus && (freshAccount.aiEnabledByAdmin || freshAccount.aiSelfToggleAllowed)) {
					// Включаем AI
					await aiBrowserContextService.getOrCreateAiContext(account._id);
					await aiAutoResponseService.start(account._id);
					console.log(`[AI Management Service] ✓ AI started for account ${account._id}`);
				} else {
					// Выключаем AI
					await aiAutoResponseService.stop(account._id);
					await aiBrowserContextService.closeAiContext(account._id);
					console.log(`[AI Management Service] ✓ AI stopped for account ${account._id}`);
				}
				
				updated++;
				results.push({ accountId: account._id, status: 'success', aiEnabled: newStatus });
				changedAccounts.push({
					accountId: account._id.toString(),
					aiEnabled: freshAccount.aiEnabled,
					aiEnabledByAdmin: freshAccount.aiEnabledByAdmin,
					aiSelfToggleAllowed: freshAccount.aiSelfToggleAllowed
				});
			} catch (error) {
				console.error(`[AI Management Service] ✗ Failed to toggle AI for account ${account._id}:`, error);
				results.push({ accountId: account._id, status: 'error', error: error.message });
			}
		}
		
		// Emit Socket.io событие для массового изменения
		if (changedAccounts.length > 0) {
			socketService.emitBulkAIChanged(userId, changedAccounts, 'user');
		}

		return { 
			message: allEnabled ? 'AI disabled for all accounts' : 'AI enabled for available accounts',
			updated,
			total: accounts.length,
			results
		};
	} catch (error) {
		console.error('[AI Management Service] Error toggling all my accounts AI:', error);
		throw error;
	}
};

export const setAccountAiSelfToggle = async (accountId, allowed) => {
	return withAccountLock(accountId, async () => {
		try {
			const account = await LuxeeAccountModel.findByIdAndUpdate(
				accountId,
				{ 
					aiSelfToggleAllowed: allowed  // Админ выдаёт/забирает право оператору самому переключать ИИ
				},
				{ returnDocument: 'after' },
			).select('luxeeEmail aiEnabled aiEnabledByAdmin aiSelfToggleAllowed user');

			if (!account) {
				throw new Error('Account not found');
			}

			console.log(
				`[AI Management Service] Admin set self-toggle for account ${accountId} (${account.luxeeEmail}):`,
				`aiSelfToggleAllowed=${allowed}`
			);

			const fresh = await LuxeeAccountModel.findById(accountId).select(
				'luxeeEmail aiEnabled aiEnabledByAdmin aiSelfToggleAllowed user',
			);
			if (fresh) {
				socketService.emitAccountAIChanged(
					accountId,
					fresh.user.toString(),
					fresh.aiEnabled,
					fresh.aiEnabledByAdmin,
					fresh.aiSelfToggleAllowed,
					'admin',
				);
			}

			return fresh || account;
		} catch (error) {
			console.error('[AI Management Service] Error setting account AI self-toggle:', error);
			throw error;
		}
	});
};

export const setAllUserAccountsAiSelfToggle = async (userId, allowed) => {
	try {
		const accounts = await LuxeeAccountModel.find({ user: userId });
		console.log(`[AI Management Service] Admin setting self-toggle to ${allowed} for ${accounts.length} accounts of user ${userId}`);

		await LuxeeAccountModel.updateMany(
			{ user: userId },
			{ aiSelfToggleAllowed: allowed }
		);

		// Emit bulk socket event for each account
		const updatedAccounts = await LuxeeAccountModel.find({ user: userId }).select('_id luxeeEmail aiEnabled aiEnabledByAdmin aiSelfToggleAllowed user');
		if (updatedAccounts.length > 0) {
			socketService.emitBulkAIChanged(
				userId,
				updatedAccounts.map(acc => ({
					accountId: acc._id.toString(),
					aiEnabled: acc.aiEnabled,
					aiEnabledByAdmin: acc.aiEnabledByAdmin,
					aiSelfToggleAllowed: acc.aiSelfToggleAllowed,
				})),
				'admin'
			);
		}

		return { updated: accounts.length };
	} catch (error) {
		console.error('[AI Management Service] Error setting all user accounts AI self-toggle:', error);
		throw error;
	}
};
