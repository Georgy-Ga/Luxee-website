import PropTypes from 'prop-types';
import { useAccountAiSelfToggleAll } from '../../../hooks/ai/useAccountAiSelfToggleAll';
import { Toggle } from '../../ui';

/**
 * Глобальный переключатель права оператора на самоуправление ИИ всех аккаунтов пользователя (админка)
 * Слайдер в стиле сайта. Размещается рядом с кнопкой "Все аккаунты" в карточке пользователя.
 */
const AccountAiSelfToggleAllButton = ({ userId }) => {
  const { allAllowed, isProcessing, isDisabled, handleToggle } = useAccountAiSelfToggleAll(userId);

  return (
    <Toggle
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
