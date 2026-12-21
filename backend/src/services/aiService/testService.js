// Модуль для тестирования AI

import { sendAIRequest } from './apiClient.js';
import { buildMessages } from './promptBuilder.js';
import { cleanResponse } from './responseValidator.js';
import aiUsageTracker from '../aiUsageTracker.js';

/**
 * Тестовый метод для проверки AI
 */
export const testAI = async ({
	manMessage,
	profile,
	conversationHistory = [],
	trace = null,
}) => {
	const runCore = async () => {
		try {
			console.log('[AI Service] Testing AI...');

			// Строим сообщения
			// 🆕 buildMessages теперь async (для получения кастомного промпта из БД)
			const messages = await buildMessages({
				conversationHistory,
				manMessage,
				profile,
				customRules: [], // Без кастомных правил для теста (пустой массив вместо null)
			});

			// Отправляем запрос
			const aiResponse = await sendAIRequest(messages);

			// Очищаем ответ
			const cleanedResponse = cleanResponse(aiResponse);

			console.log('[AI Service] Test response:', cleanedResponse);

			return {
				response: cleanedResponse,
				success: true,
			};
		} catch (error) {
			console.error('[AI Service] Test error:', error);
			throw error;
		}
	};

	if (!aiUsageTracker.TRACKING_ENABLED) {
		return runCore();
	}

	return aiUsageTracker.trackGeneration(
		{
			userId: trace?.userId ?? null,
			accountId: null,
			profileUid: profile?.uid ?? null,
			chatId: null,
			category: 'test',
			trigger: trace?.trigger || 'api_test',
		},
		runCore,
	);
};
