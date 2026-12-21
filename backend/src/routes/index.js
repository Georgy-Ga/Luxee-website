import { Router } from 'express';
import { body } from 'express-validator';
import UserController from '../controllers/UserController.js';
import AiController from '../controllers/aiController.js';
import AiManagementController from '../controllers/aiManagementController/index.js';
import AiAutoResponseController from '../controllers/aiAutoResponseController.js';
import AiScheduleController from '../controllers/aiScheduleController.js';
import AiTotalController from '../controllers/aiTotalController.js';
import LuxeeController from '../controllers/luxeeController.js';
import authMiddleware from '../middleware/authMiddleware.js';
import roleMiddleware from '../middleware/roleMiddleware.js';
import spambotRoutes from './spambotRoutes.js';
const router = new Router();

// Healthcheck для Docker (без авторизации): GET /api/health → { ok: true }
router.get('/health', (req, res) => {
	res.json({ ok: true, ts: new Date().toISOString() });
});

router.post(
	'/registration',
	body('password').isLength({ min: 3, max: 32 }),
	authMiddleware,
	roleMiddleware('admin'),
	UserController.registration,
);
router.post('/login', UserController.login);
router.post('/logout', UserController.logout);
router.post('/logout-all', authMiddleware, UserController.logoutAll);
router.get('/refresh', UserController.refresh);
// Мультивход: активные сессии + точечное закрытие (без остановки AI/браузеров коллег).
router.get('/sessions', authMiddleware, UserController.getSessions);
router.delete('/sessions/:sessionId', authMiddleware, UserController.revokeSession);
// Лента действий: «кто включил/выключил ИИ» (+ socket-событие audit:new).
router.get('/audit', authMiddleware, UserController.getAudit);
router.get(
	'/users',
	authMiddleware,
	roleMiddleware('admin'),
	UserController.getUsers,
);
router.delete(
	'/users/:userId',
	authMiddleware,
	roleMiddleware('admin'),
	UserController.deleteUser,
);

// Luxee routes
router.post('/luxee/login', authMiddleware, LuxeeController.login);
router.get('/luxee/accounts', authMiddleware, LuxeeController.getAccounts);
router.delete(
	'/luxee/accounts/:accountId',
	authMiddleware,
	LuxeeController.deleteAccount,
);
router.post(
	'/luxee/accounts/:accountId/restore',
	authMiddleware,
	LuxeeController.restoreSession,
);
router.get('/luxee/profiles', authMiddleware, LuxeeController.getProfiles);
router.post('/luxee/track-activity', authMiddleware, LuxeeController.trackManualActivity); // 🎯 Трекинг ручной активности
router.get('/luxee/accounts/online-status', authMiddleware, LuxeeController.getAccountsOnlineStatus); // 🎯 Получить онлайн статус
router.get(
	'/luxee/page-content',
	authMiddleware,
	LuxeeController.getPageContent,
);

// Blacklist routes (только для админов)
router.get(
	'/luxee/accounts/:accountId/blacklist',
	authMiddleware,
	roleMiddleware('admin'),
	LuxeeController.getBlacklist,
);
router.put(
	'/luxee/accounts/:accountId/blacklist',
	authMiddleware,
	roleMiddleware('admin'),
	LuxeeController.updateBlacklist,
);
router.post(
	'/luxee/accounts/:accountId/blacklist/add',
	authMiddleware,
	roleMiddleware('admin'),
	LuxeeController.addToBlacklist,
);
router.post(
	'/luxee/accounts/:accountId/blacklist/remove',
	authMiddleware,
	roleMiddleware('admin'),
	LuxeeController.removeFromBlacklist,
);

// Message checking routes
router.get(
	'/luxee/messages/check-all',
	authMiddleware,
	LuxeeController.checkAllMessages,
);
router.get(
	'/luxee/messages/check-account',
	authMiddleware,
	LuxeeController.checkAccountMessages,
);
router.post(
	'/luxee/messages/send',
	authMiddleware,
	LuxeeController.sendMessage,
);

// Profile chats loading route
router.get(
	'/luxee/profile-chats',
	authMiddleware,
	LuxeeController.loadProfileChats,
);

// Chat opening route
router.get('/luxee/chat/open', authMiddleware, LuxeeController.openChat);

// AI testing routes
router.post('/ai/test', authMiddleware, AiController.testAiResponse);
router.get('/ai/prompt', authMiddleware, AiController.getSystemPrompt);

// AI Management routes - Rules
router.get('/ai/rules', authMiddleware, AiManagementController.getRules);
router.post(
	'/ai/rules',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.createRule,
);
router.put(
	'/ai/rules/:ruleId',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.updateRule,
);
router.delete(
	'/ai/rules/:ruleId',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.deleteRule,
);
router.post(
	'/ai/rules/:ruleId/toggle',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.toggleRuleActive,
);

// AI Management routes - Users
router.get(
	'/ai/users',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.getAllUsersAiStatus,
);
router.get(
	'/ai/my-status',
	authMiddleware,
	AiManagementController.getMyAiStatus,
);
router.post('/ai/my-toggle', authMiddleware, AiManagementController.toggleMyAi);
router.post(
	'/ai/users/:userId/set',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.setUserAiByAdmin,
);
router.post(
	'/ai/users/:userId/set-all-accounts',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.setAllUserAccountsAiByAdmin,
);
// Исключённые анкеты пользователя (только админ)
router.get(
	'/ai/users/:userId/excluded-profiles',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.getExcludedProfiles,
);
router.put(
	'/ai/users/:userId/excluded-profiles',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.updateExcludedProfiles,
);

// AI Management routes - Accounts
router.get(
	'/ai/accounts',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.getAllAccountsAiStatus,
);
router.get(
	'/ai/my-accounts',
	authMiddleware,
	AiManagementController.getMyAccountsAiStatus,
);
router.post(
	'/ai/accounts/:accountId/set',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.setAccountAiByAdmin,
);
router.post(
	'/ai/accounts/:accountId/self-toggle',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.setAccountAiSelfToggle,
);
router.post(
	'/ai/users/:userId/self-toggle-all',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.setAllUserAccountsAiSelfToggle,
);
router.post(
	'/ai/my-accounts/:accountId/toggle',
	authMiddleware,
	AiManagementController.toggleMyAccountAi,
);
router.get(
	'/ai/accounts/:accountId/sections',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.getAccountSections,
);
router.put(
	'/ai/accounts/:accountId/sections',
	authMiddleware,
	roleMiddleware('admin'),
	AiManagementController.updateAccountSections,
);
router.post(
	'/ai/my-accounts/toggle-all',
	authMiddleware,
	AiManagementController.toggleAllMyAccountsAi,
);

// AI Auto Response routes
router.post(
	'/ai/auto-response/accounts/:accountId/start',
	authMiddleware,
	AiAutoResponseController.startForAccount,
);
router.post(
	'/ai/auto-response/accounts/:accountId/stop',
	authMiddleware,
	AiAutoResponseController.stopForAccount,
);
router.post(
	'/ai/auto-response/start-all',
	authMiddleware,
	AiAutoResponseController.startForUser,
);
router.post(
	'/ai/auto-response/stop-all',
	authMiddleware,
	AiAutoResponseController.stopForUser,
);
router.get(
	'/ai/auto-response/status',
	authMiddleware,
	AiAutoResponseController.getStatus,
);
router.get(
	'/ai/auto-response/accounts/:accountId/is-running',
	authMiddleware,
	AiAutoResponseController.isRunning,
);
router.get(
	'/ai/auto-response/accounts/:accountId/cycle-log',
	authMiddleware,
	AiAutoResponseController.getCycleLog,
);
router.get(
	'/ai/auto-response/accounts/:accountId/cycle-diagnostics',
	authMiddleware,
	AiAutoResponseController.getCycleDiagnostics,
);

// AI Schedule routes (интервалы работы/отдыха)
router.get(
	'/ai-schedule/me',
	authMiddleware,
	AiScheduleController.getMySchedule,
);
router.get(
	'/ai-schedule/:userId',
	authMiddleware,
	roleMiddleware('admin'),
	AiScheduleController.getSchedule,
);
router.put(
	'/ai-schedule/:userId',
	authMiddleware,
	roleMiddleware('admin'),
	AiScheduleController.updateSchedule,
);
router.delete(
	'/ai-schedule/:userId',
	authMiddleware,
	roleMiddleware('admin'),
	AiScheduleController.resetSchedule,
);

// AI Total — закрытая статистика расходов/токенов/доставок (только по прямому URL)
router.get('/ai-total/data', authMiddleware, AiTotalController.getData);
router.get('/ai-total/deliveries', authMiddleware, AiTotalController.getDeliveries);
router.get('/ai-total/balance', authMiddleware, AiTotalController.getBalance);

// Spambot routes
router.use('/spambot', spambotRoutes);

export default router;
