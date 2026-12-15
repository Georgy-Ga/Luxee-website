import PropTypes from 'prop-types';
import { Badge } from '../../ui';
import AccountToggleButton from './AccountToggleButton';
import AccountAiSelfToggleAllButton from './AccountAiSelfToggleAllButton';
import AccountsList from './AccountsList';
import ExcludedProfilesModal from './ExcludedProfilesModal';
import AiScheduleSettings from '../../AiSchedule/AiScheduleSettings';

/**
 * Карточка пользователя с управлением AI для его аккаунтов.
 * Фиолетовый boundary-стиль, единый с остальной AI-панелью.
 */
const UserAiCard = ({
  user,
  isExpanded,
  onToggleExpand,
}) => {
  const hasAccounts = user.accounts && user.accounts.length > 0;

  return (
    <div className="rounded-lg border border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface p-3 transition-colors duration-300 hover:border-purple-400 dark:hover:border-purple-500">
      {/* Заголовок пользователя */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-1 min-w-0">
          {/* Кнопка раскрытия */}
          {hasAccounts && (
            <button
              onClick={onToggleExpand}
              className="w-6 h-6 flex items-center justify-center rounded-md text-gray-600 dark:text-gray-300 hover:text-purple dark:hover:text-accent-light hover:bg-purple-50 dark:hover:bg-purple-900/20 transition-colors"
              aria-label={isExpanded ? 'Свернуть' : 'Развернуть'}
            >
              {isExpanded ? '▼' : '▶'}
            </button>
          )}

          {/* Email пользователя */}
          <span className="font-medium text-sm text-gray-900 dark:text-white truncate">
            {user.email}
          </span>

          {/* Бейдж ADMIN */}
          {user.role === 'admin' && (
            <Badge variant="purple" size="sm">
              ADMIN
            </Badge>
          )}
        </div>

        {/* Статусы и кнопки */}
        <div className="flex items-center gap-2 shrink-0">
          {hasAccounts && (
            <>
              <span className="text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap">
                Аккаунтов: {user.accounts.length}
              </span>

              <AiScheduleSettings userId={user._id} userEmail={user.email} />
              <ExcludedProfilesModal
                userId={user._id}
                userEmail={user.email}
                accounts={user.accounts}
                initialCount={user.excludedProfilesCount || 0}
              />
              <AccountToggleButton userId={user._id} />
              <AccountAiSelfToggleAllButton userId={user._id} />
            </>
          )}
        </div>
      </div>

      {/* Раскрывающийся список Luxee аккаунтов */}
      {isExpanded && hasAccounts && (
        <AccountsList accounts={user.accounts} />
      )}
    </div>
  );
};

UserAiCard.propTypes = {
  user: PropTypes.shape({
    _id: PropTypes.string.isRequired,
    email: PropTypes.string.isRequired,
    role: PropTypes.string,
    accounts: PropTypes.array,
    excludedProfilesCount: PropTypes.number,
  }).isRequired,
  isExpanded: PropTypes.bool.isRequired,
  onToggleExpand: PropTypes.func.isRequired,
};

export default UserAiCard;
