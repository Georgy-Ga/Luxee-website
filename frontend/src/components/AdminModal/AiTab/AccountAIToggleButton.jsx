import PropTypes from 'prop-types';
import { useAdminAccountAIToggle } from '../../../hooks/ai/useAdminAccountAIToggle';
import { AiButton } from '../../ui';

/**
 * Кнопка переключения AI для отдельного аккаунта (админка)
 * Управляет полем aiEnabledByAdmin (админ разрешает/запрещает AI)
 */
const AccountAIToggleButton = ({ accountId }) => {
  const { account, isEnabled, isProcessing, isDisabled, handleToggle } = useAdminAccountAIToggle(accountId);

  if (!account) {
    return null; // Аккаунт не найден в store
  }

  return (
    <AiButton
      enabled={isEnabled}
      onClick={() => handleToggle()}
      disabled={isDisabled}
      loading={isProcessing}
      size="sm"
      activeText="✅ Вкл"
      inactiveText="⚪ Выкл"
      activeTitle="AI включен админом. Нажмите чтобы выключить"
      inactiveTitle="AI выключен админом. Нажмите чтобы включить"
    />
  );
};

AccountAIToggleButton.propTypes = {
  accountId: PropTypes.string.isRequired,
};

export default AccountAIToggleButton;
