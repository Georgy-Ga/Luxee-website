import { useAccountAIButton } from '../../hooks/ai/useAccountAIButton';

/**
 * Кнопка переключения AI для отдельного аккаунта (пользователь)
 * Пользователь может выключить AI. Если админ выдал право (aiSelfToggleAllowed),
 * пользователь может также включить AI самостоятельно.
 */
const AccountAIButton = ({ accountId, onError }) => {
  const { isEnabled, isLoading, isButtonDisabled, handleToggle, aiEnabledByAdmin, aiSelfToggleAllowed } = useAccountAIButton(accountId);

  const canEnable = aiEnabledByAdmin || aiSelfToggleAllowed;

  const handleClick = async (e) => {
    e.stopPropagation();
    
    if (isButtonDisabled) return;
    
    const result = await handleToggle();
    
    if (result.error) {
      onError?.(result.error);
    }
  };

  return (
    <button
      onClick={handleClick}
      disabled={isButtonDisabled}
      className={`ml-1.5 lg:ml-2 px-1.5 lg:px-2 py-0.5 lg:py-1 rounded text-[10px] lg:text-xs font-medium flex-shrink-0 transition-colors ${
        isEnabled
          ? 'bg-green-500 hover:bg-green-600 text-white cursor-pointer'
          : canEnable
            ? 'bg-white hover:bg-gray-100 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-900 dark:text-white cursor-pointer border border-gray-300 dark:border-gray-500'
            : 'bg-gray-400 text-white cursor-not-allowed opacity-60'
      } ${isLoading ? 'opacity-50' : ''}`}
      title={
        isEnabled 
          ? 'AI включен. Нажмите чтобы выключить' 
          : aiSelfToggleAllowed 
            ? 'AI выключен. Вы можете включить самостоятельно'
            : aiEnabledByAdmin 
              ? 'AI выключен. Нажмите чтобы включить' 
              : 'AI выключен. Включить может только админ'
      }
    >
      {isLoading ? '⏳' : 'AI'}
    </button>
  );
};

export default AccountAIButton;
