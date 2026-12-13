import { useState, useCallback } from 'react';
import useAiStateStore from '../../stores/aiStateStore';
import { aiApi } from '../../api/aiApi';

export const useAccountAiSelfToggleAll = (userId) => {
  const [isProcessing, setIsProcessing] = useState(false);

  const processingBulk = useAiStateStore((state) => state.processingBulk);
  const updateAccountInAdminData = useAiStateStore(
    (state) => state.updateAccountInAdminData
  );

  // Находим пользователя в админских данных
  const user = useAiStateStore((state) => state.adminData.users.find((u) => u._id === userId));
  const accounts = user?.accounts || [];

  // Вычисляем текущий статус: 'all' если ВСЕ аккаунты имеют aiSelfToggleAllowed = true, иначе 'none'
  const allAllowed = useAiStateStore((state) => {
    const u = state.adminData.users.find((usr) => usr._id === userId);
    if (!u || !u.accounts || u.accounts.length === 0) return false;
    return u.accounts.every((acc) => acc.aiSelfToggleAllowed === true);
  });

  // Обработчик клика
  const handleToggle = useCallback(async () => {
    if (isProcessing || processingBulk) {
      return { success: false, error: 'Operation in progress' };
    }

    setIsProcessing(true);

    try {
      const newStatus = !allAllowed;

      // ✅ Оптимистичное обновление локального стора сразу (не ждем вебсокет)
      // Обновляем только админские данные. userAccounts обновится через WebSocket (useAiSync)
      accounts.forEach((acc) => {
        updateAccountInAdminData({
          accountId: acc._id,
          aiEnabled: acc.aiEnabled,
          aiEnabledByAdmin: acc.aiEnabledByAdmin,
          aiSelfToggleAllowed: newStatus,
        });
      });

      await aiApi.setAllUserAccountsAiSelfToggle(userId, newStatus);

      // Данные также обновятся через WebSocket (useAiSync) если подключен
      return { success: true };
    } catch (error) {
      console.error('[useAccountAiSelfToggleAll] Failed to toggle self-toggle all:', error);
      return { success: false, error: error.message };
    } finally {
      setIsProcessing(false);
    }
  }, [userId, allAllowed, isProcessing, processingBulk, accounts, updateAccountInAdminData]);

  return {
    allAllowed,
    isProcessing,
    isDisabled: isProcessing || processingBulk,
    handleToggle,
  };
};

export default useAccountAiSelfToggleAll;
