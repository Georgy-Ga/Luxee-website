import PropTypes from 'prop-types';
import { useAccountAiSelfToggleAll } from '../../../hooks/ai/useAccountAiSelfToggleAll';
import { AiToggle } from '../../ui';

/**
 * Глобальный переключатель права оператора на самоуправление ИИ
 * всех аккаунтов пользователя (админка).
 * Фиолетовый слайдер в boundary-стиле. Меняется только ручным нажатием админа.
 */
const AccountAiSelfToggleAllButton = ({ userId }) => {
  const { allAllowed, isProcessing, isDisabled, handleToggle } = useAccountAiSelfToggleAll(userId);

  return (
    <AiToggle
      enabled={allAllowed}
      onChange={() => handleToggle()}
      disabled={isDisabled || isProcessing}
      size="sm"
      label={
        allAllowed
          ? 'Оператор управляет ИИ на всех аккаунтах'
          : 'Только админ управляет ИИ на всех аккаунтах'
      }
    />
  );
};

AccountAiSelfToggleAllButton.propTypes = {
  userId: PropTypes.string.isRequired,
};

export default AccountAiSelfToggleAllButton;
