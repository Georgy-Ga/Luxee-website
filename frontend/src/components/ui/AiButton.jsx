import PropTypes from 'prop-types';

/**
 * Кнопка управления AI с фиолетовым стилем (boundary-стиль).
 * ВЫКЛ: прозрачный фон с фиолетовой обводкой + пустой кружок-индикатор
 * ВКЛ: заполненный фиолетовый фон + розовый кружок-индикатор (pink-500,
 * тот же акцент, что у кнопки расписания «24/7» в AiScheduleSettings).
 * Поддерживает состояния загрузки и блокировки.
 */
const AiButton = ({
  enabled = false,
  onClick,
  disabled = false,
  loading = false,
  size = 'sm',
  activeText = 'Вкл',
  inactiveText = 'Выкл',
  activeTitle,
  inactiveTitle,
  className = '',
  children,
  ...props
}) => {
  const sizeStyles = {
    sm: 'px-2 py-1 text-xs',
    md: 'px-3 py-1.5 text-sm',
    lg: 'px-4 py-2 text-base',
  };

  const stateStyles = enabled
    ? 'bg-purple-600 hover:bg-purple-500 dark:bg-purple-500 dark:hover:bg-purple-400 text-white shadow-sm'
    : 'bg-transparent border-2 border-purple-500 dark:border-purple-400 text-purple-600 dark:text-purple-400 hover:bg-purple-50 dark:hover:bg-purple-900/20';

  const title = loading
    ? 'Обработка...'
    : enabled
      ? (activeTitle || 'Нажмите чтобы выключить')
      : (inactiveTitle || 'Нажмите чтобы включить');

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || loading}
      title={title}
      className={`
        inline-flex items-center justify-center gap-1.5 rounded-lg
        font-medium transition-all duration-300 whitespace-nowrap
        ${sizeStyles[size]}
        ${stateStyles}
        ${(disabled || loading) ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'}
        ${className}
      `}
      {...props}
    >
      {loading ? (
        <>
          <span className="inline-block w-3 h-3 border-2 border-current border-t-transparent rounded-full animate-spin" />
          <span>...</span>
        </>
      ) : children ? (
        children
      ) : (
        <>
          {/* Индикатор состояния: заполненный розовый кружок (вкл) / пустой с обводкой (выкл) */}
          <span
            aria-hidden="true"
            className={`
              w-2 h-2 rounded-full shrink-0 transition-colors duration-300
              ${enabled
                ? 'bg-pink-500 shadow-sm'
                : 'border-2 border-gray-400 dark:border-gray-500'
              }
            `}
          />
          <span>{enabled ? activeText : inactiveText}</span>
        </>
      )}
    </button>
  );
};

AiButton.propTypes = {
  enabled: PropTypes.bool,
  onClick: PropTypes.func,
  disabled: PropTypes.bool,
  loading: PropTypes.bool,
  size: PropTypes.oneOf(['sm', 'md', 'lg']),
  activeText: PropTypes.string,
  inactiveText: PropTypes.string,
  activeTitle: PropTypes.string,
  inactiveTitle: PropTypes.string,
  className: PropTypes.string,
  children: PropTypes.node,
};

export default AiButton;
