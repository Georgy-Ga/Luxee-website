import PropTypes from 'prop-types';
import { useAccountAiSelfToggle } from '../../../hooks/ai/useAccountAiSelfToggle';
import { AiToggle } from '../../ui';

/**
 * Переключатель права оператора на самоуправление ИИ аккаунта (админка)
 * Фиолетовый слайдер в boundary-стиле. Размещается сбоку от основной кнопки ИИ.
 * ВКЛ (фиолетовый заполненный) = оператор может сам включать/выключать ИИ.
 * ВЫКЛ (обводка) = только админ управляет ИИ.
 */
const AccountAiSelfToggleButton = ({ accountId }) => {
  const { aiSelfToggleAllowed, isProcessing, isDisabled, handleToggle } = useAccountAiSelfToggle(accountId);

  return (
    <AiToggle
      enabled={aiSelfToggleAllowed}
      onChange={() => handleToggle()}
      disabled={isDisabled || isProcessing}
      size="sm"
      label={aiSelfToggleAllowed ? 'Оператор управляет ИИ сам' : 'Только админ'}
    />
  );
};

AccountAiSelfToggleButton.propTypes = {
  accountId: PropTypes.string.isRequired,
};

export default AccountAiSelfToggleButton;
