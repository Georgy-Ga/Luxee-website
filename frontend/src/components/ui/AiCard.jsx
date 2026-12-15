import PropTypes from 'prop-types';

/**
 * Карточка AI-секции с фиолетовыми акцентами.
 * Единый стиль для карточек пользователей и строк аккаунтов в AI-панели.
 * Поддерживает заголовок с действиями и основное содержимое.
 */
const AiCard = ({
  title,
  subtitle,
  actions,
  children,
  onClick,
  clickable = false,
  highlight = false,
  highlightClass = '',
  className = '',
  padding = 'md',
  ...props
}) => {
  const paddingStyles = {
    none: '',
    sm: 'p-2',
    md: 'p-3',
    lg: 'p-4',
  };

  const interactiveProps = clickable || onClick
    ? {
        onClick,
        role: 'button',
        tabIndex: 0,
        cursor: 'cursor-pointer hover:border-purple-400 dark:hover:border-purple-500',
      }
    : {};

  return (
    <div
      className={`
        rounded-lg border transition-colors duration-300
        ${highlight
          ? `border-blue-400 bg-blue-50 dark:bg-blue-900/20 ${highlightClass}`
          : 'border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface'
        }
        ${paddingStyles[padding]}
        ${interactiveProps.cursor || ''}
        ${className}
      `}
      {...interactiveProps}
      {...props}
    >
      {(title || actions) && (
        <div className={`flex items-center justify-between gap-2 ${children ? 'mb-3' : ''}`}>
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {title && (
              <span className="font-medium text-sm text-gray-900 dark:text-white truncate">
                {title}
              </span>
            )}
            {subtitle}
          </div>
          {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
        </div>
      )}
      {children}
    </div>
  );
};

AiCard.propTypes = {
  title: PropTypes.node,
  subtitle: PropTypes.node,
  actions: PropTypes.node,
  children: PropTypes.node,
  onClick: PropTypes.func,
  clickable: PropTypes.bool,
  highlight: PropTypes.bool,
  highlightClass: PropTypes.string,
  className: PropTypes.string,
  padding: PropTypes.oneOf(['none', 'sm', 'md', 'lg']),
};

export default AiCard;
