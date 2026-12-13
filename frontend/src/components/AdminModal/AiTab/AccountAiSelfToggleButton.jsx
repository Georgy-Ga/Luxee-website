import PropTypes from 'prop-types';
import { useAccountAiSelfToggle } from '../../../hooks/ai/useAccountAiSelfToggle';
import { Toggle } from '../../ui';

/**
 * Переключатель права оператора на самоуправление ИИ аккаунта (админка)
 * Слайдер в стиле сайта (как AccountSectionsToggle). Адаптирован под светлую и тёмную темы.
 * Размещается сбоку от основной кнопки включения/выключения ИИ.
 */
const AccountAiSelfToggleButton = ({ accountId }) => {
  const { aiSelfToggleAllowed, isProcessing, isDisabled, handleToggle } = useAccountAiSelfToggle(accountId);

  return (
    <Toggle
      enabled={aiSelfToggleAllowed}
      onChange={() => handleToggle()}
      disabled={isDisabled || isProcessing}
      size="sm"
    />
  );
};

AccountAiSelfToggleButton.propTypes = {
  accountId: PropTypes.string.isRequired,
};

export default AccountAiSelfToggleButton;
