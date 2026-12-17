import PropTypes from 'prop-types';

/**
 * Кнопка раскрытия/сворачивания секции в фиолетовом boundary-стиле.
 * SVG-шеврон плавно поворачивается на 90° при раскрытии:
 * свёрнуто → шеврон вправо (▶), раскрыто → шеврон вниз (▼).
 * Переиспользуемый компонент для аккордеонов AI-панели.
 */
const AiExpandButton = ({
  expanded = false,
  onClick,
  disabled = false,
  expandLabel = 'Развернуть',
  collapseLabel = 'Свернуть',
  size = 'md',
  className = '',
  ...props
}) => {
  const sizeStyles = {
    sm: 'w-6 h-6',
    md: 'w-7 h-7',
    lg: 'w-8 h-8',
  };

  const iconSizes = {
    sm: 'w-3 h-3',
    md: 'w-3.5 h-3.5',
    lg: 'w-4 h-4',
  };

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-expanded={expanded}
      aria-label={expanded ? collapseLabel : expandLabel}
      title={expanded ? collapseLabel : expandLabel}
      className={`
        inline-flex items-center justify-center rounded-lg shrink-0
        border-2 border-purple-500 dark:border-purple-400
        text-purple-600 dark:text-purple-400
        hover:bg-purple-50 dark:hover:bg-purple-900/20
        hover:border-purple-600 dark:hover:border-purple-300
        transition-all duration-300
        ${sizeStyles[size]}
        ${disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}
        ${className}
      `}
      {...props}
    >
      <svg
        className={`${iconSizes[size]} transition-transform duration-300 ${expanded ? 'rotate-90' : 'rotate-0'}`}
        fill="none"
        stroke="currentColor"
        viewBox="0 0 24 24"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeWidth={2.5}
          d="M9 5l7 7-7 7"
        />
      </svg>
    </button>
  );
};

AiExpandButton.propTypes = {
  expanded: PropTypes.bool,
  onClick: PropTypes.func,
  disabled: PropTypes.bool,
  expandLabel: PropTypes.string,
  collapseLabel: PropTypes.string,
  size: PropTypes.oneOf(['sm', 'md', 'lg']),
  className: PropTypes.string,
};

export default AiExpandButton;
