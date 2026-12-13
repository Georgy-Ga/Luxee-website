/**
 * Hook для кнопки выдачи права оператору на самоуправление ИИ аккаунта (админка)
 * Админ может включить/выключить флаг aiSelfToggleAllowed для конкретного аккаунта
 */

import { useState, useCallback } from 'react';
import useAiStateStore from '../../stores/aiStateStore';
import { aiApi } from '../../api/aiApi';

export const useAccountAiSelfToggle = (accountId) => {
  const [isProcessing, setIsProcessing] = useState(false);

  const processingBulk = useAiStateStore((state) => state.processingBulk);
  const processingAccounts = useAiStateStore((state) => state.processingAccounts);
  const startAccountProcessing = useAiStateStore(
    (state) => state.startAccountProcessing
  );
  const endAccountProcessing = useAiStateStore(
    (state) => state.endAccountProcessing
  );
  const updateAccountInAdminData = useAiStateStore(
    (state) => state.updateAccountInAdminData
  );

  // Находим аккаунт в админских данных
  const account = useAiStateStore((state) => {
    for (const user of state.adminData.users) {
      const acc = user.accounts?.find((a) => a._id === accountId);
      if (acc) {
        return acc;
      }
    }
    return null;
  });

  const aiSelfToggleAllowed = account?.aiSelfToggleAllowed || false;
  const aiEnabledByAdmin = account?.aiEnabledByAdmin || false;
  const aiEnabled = account?.aiEnabled || false;

  // Обработчик клика
  const handleToggle = useCallback(async () => {
    if (isProcessing || processingAccounts.has(accountId) || processingBulk) {
      return { success: false, error: 'Operation in progress' };
    }

    setIsProcessing(true);
    startAccountProcessing(accountId);

    try {
      const newStatus = !aiSelfToggleAllowed;

      // ✅ Оптимистичное обновление локального стора сразу (не ждем вебсокет)
      // Обновляем только админские данные. userAccounts обновится через WebSocket (useAiSync)
      if (account) {
        updateAccountInAdminData({
          accountId,
          aiEnabled,
          aiEnabledByAdmin,
          aiSelfToggleAllowed: newStatus,
        });
      }

      await aiApi.setAccountAiSelfToggle(accountId, newStatus);

      // Данные также обновятся через WebSocket (useAiSync) если подключен
      return { success: true };
    } catch (error) {
      console.error('[useAccountAiSelfToggle] Failed to toggle self-toggle:', error);
      return { success: false, error: error.message };
    } finally {
      setIsProcessing(false);
      endAccountProcessing(accountId);
    }
  }, [
    accountId,
    aiSelfToggleAllowed,
    aiEnabled,
    aiEnabledByAdmin,
    account,
    isProcessing,
    processingAccounts,
    processingBulk,
    startAccountProcessing,
    endAccountProcessing,
    updateAccountInAdminData,
  ]);

  return {
    account,
    aiSelfToggleAllowed,
    aiEnabledByAdmin,
    aiEnabled,
    isProcessing,
    isDisabled: isProcessing || processingAccounts.has(accountId) || processingBulk,
    handleToggle,
  };
};

export default useAccountAiSelfToggle;
