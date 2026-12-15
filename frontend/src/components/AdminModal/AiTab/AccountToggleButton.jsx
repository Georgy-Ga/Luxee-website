import PropTypes from 'prop-types';
import { useAdminAccountToggle } from '../../../hooks/ai/useAdminAccountToggle';
import { AiButton } from '../../ui';

/**
 * Кнопка переключения AI для всех аккаунтов пользователя (админка)
 * Фиолетовый boundary-стиль: заполненная когда все включены, с обводкой когда выключены.
 */
const AccountToggleButton = ({ userId }) => {
  const { status, isProcessing, isDisabled, handleToggle } = useAdminAccountToggle(userId);

  // Защита от множественных кликов
  const handleClick = async (e) => {
    e.stopPropagation(); // Останавливаем всплытие события

    if (isDisabled || isProcessing) {
      return;
    }

    await handleToggle();
  };

  return (
    <AiButton
      enabled={status === 'all'}
      onClick={handleClick}
      disabled={isDisabled}
      loading={isProcessing}
      size="md"
      activeText="✅ ВКЛ"
      inactiveText="⚪ ВЫКЛ"
      activeTitle="Все аккаунты включены. Нажмите чтобы выключить все"
      inactiveTitle="Нажмите чтобы включить все аккаунты"
    />
  );
};

AccountToggleButton.propTypes = {
  userId: PropTypes.string.isRequired,
};

export default AccountToggleButton;
