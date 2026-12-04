# Документация по изменениям в проекте Luxee-website

## Обзор
В рамках работы行われた доработка системы рассылок (Spambot) с акцентом на:
1. Исправление логики ожидания "Catch Up" при рассылке
2. Добавление статуса "CatchUp заполнен" в UI
3. Исправление остановки рассылки при ожидании Catch Up
4. Безопасность — оператор не может включить ИИ без разрешения админа

---

## 1. Изменения в backend-spambot (Python)

### Файл: `backend-spambot/core/src/models.py`
**Строка 104-111:** Добавлены новые поля в класс `Distribution`:
- `catch_up_wait_enabled: bool = False` — флаг, нужно ли ждать очистки Catch Up
- `catch_up_wait_seconds_total: float = 0.0` — накопленное время ожидания (для паузы таймера max_time_minutes)
- `current_chat_url: str = None` — URL текущего чата (в памяти, не в БД)

### Файл: `backend-spambot/core/src/luxee_site/luxee_browser.py`
Новые методы (строки 773-860):

**`_check_catch_up_count(distribution)`** — проверяет количество чатов в Catch Up на текущей странице БЕЗ навигации на `/chats/`:
- Сверяет текущий URL браузера с `distribution.current_chat_url`
- Если URL не совпадает — переходит по сохранённой ссылке и ждёт `#chat_title-opponent`
- Читает элемент `//div[@id="profile-catchup"]//*[contains(@class, "profiles_new-messages")]`
- Возвращает число (0 при любой ошибке)

**`_wait_for_catch_up_empty(distribution, should_stop_callback, status_updater)`:**
- Устанавливает `sub_status='catch_up_waiting'` перед началом ожидания
- Цикл с интервалом 15 секунд, проверяет `_check_catch_up_count`
- При `count == 0` — завершает ожидание
- При `should_stop_callback()` — прерывает ожидание
- Сбрасывает `sub_status` в `None` после выхода
- Наклоняет `catch_up_wait_seconds_total` (для паузы таймера max_time_minutes)

**Метод `start_distribution` (строка ~895):**
- После `visit_chat()` сохраняет `distribution.current_chat_url = self.browser.get_location()`
- Перед `send_messages()` проверяет `catch_up_wait_enabled`:
  - Если `only_empty_chat=True` — всегда ждёт Catch Up
  - Если `only_empty_chat=False` и `onlyNotEmptyChat=False` (фильтр "всем") — ждёт только если чат пуст
  - Если `onlyNotEmptyChat=True` — не ждёт
- Проверяет `should_stop_callback` перед `send_messages` — прерывает цикл клиентов
- Если `stop_requested` — прерывает весь `while` цикл

**Логи:**
- `[Catch Up] Count: N` — количество чатов в Catch Up
- `[Catch Up] Not empty (N), waiting 15s before next check...` — ожидание
- `[Catch Up] Empty — proceeding with distribution` — очищено
- `[Catch Up] Waiting interrupted by stop request during sleep` — остановка во время ожидания
- `[Catch Up] Waiting ended, total wait time: Xs` — окончание ожидания
- `[Catch Up] Breaking client loop after stop during wait` — выход из цикла клиентов
- `Distribution stopped by external request before send_messages` — остановка перед отправкой

---

## 2. Изменения в backend-spambot/api (Python)

### Файл: `backend-spambot/api/models.py`
**Строка 122:** Добавлено поле в модель `DistributionStatus`:
```python
sub_status: Optional[str] = Field(None, description="Sub-status: 'catch_up_waiting' when waiting for Catch Up to clear")
```

### Файл: `backend-spambot/api/service.py`
**Строка 138-183:** Метод `_update_distribution_status`:
- Добавлен параметр `sub_status: Optional[str] = None`
- `sub_status` сохраняется в `DistributionStatus`
- `sub_status` сохраняется в JSON-файл статуса

**Строка 273:** `status_updater` принимает `sub_status` и передаёт в `_update_distribution_status`

**Строка 358-368:** Метод `_convert_to_core_distribution`:
- `catch_up_wait_enabled = not config.only_not_empty_chat` — включается для всех фильтров кроме "только непустые чаты"

---

## 3. Изменения в backend (Node.js)

### Файл: `backend/src/models/SpambotDistributionModel.js`
**Строка 96:** Добавлено поле в схему MongoDB:
```javascript
subStatus: { type: String },
```
**Строка 125:** Метод `updateStatus` обновляет `this.subStatus = statusData.sub_status ?? this.subStatus`

### Файл: `backend/src/services/spambotService.js`
**Строка 96-97:** `getDistributionStatus` возвращает `sub_status` из Python API и из БД

**Строки 388-392, 328-329, 340:** `setAllUserAccountsAiByAdmin` и `setAccountAiByAdmin` возвращают `subStatus` в ответе

### Файл: `backend/src/services/spambotPollingService.js`
**Строка 69-71:** `getUserDistributions` и `getAllDistributions` используют `_mapDistributionDocs` / `_mapAdminDistributionDocs` которые возвращают `subStatus`

**Строка 294-298:** Проверка изменения `subStatus`:
```javascript
distribution.subStatus !== status.sub_status
```

**Строка 315:** `eventData.subStatus = status.sub_status` — передаётся в WebSocket событие

**Строки 67-71:** Восстановление при старте (`recoverLostUpdates`) обновляет `sub_status` в БД

---

## 4. Изменения в frontend (React)

### Файл: `frontend/src/components/Spambot/DistributionHistory.jsx`
**Строки 29-67:** Функции `getStatusColor` и `getStatusText` принимают второй параметр `subStatus`:
- Если `subStatus === 'catch_up_waiting'` — показывается «CatchUp заполнен» с оранжевым цветом
- Иначе — обычные статусы (Выполняется, В очереди, Завершена, Остановлена, Ошибка)

**Строки 134-136:** Отображение в таблице:
```jsx
<span className={`inline-flex items-center px-2 py-1 rounded text-xs font-medium ${getStatusColor(dist.status, dist.subStatus)}`}>
    {getStatusText(dist.status, dist.subStatus)}
</span>
```

**Строка 146:** Кнопка «Остановить» показывается только при `dist.status === 'running'` (не при `subStatus === 'catch_up_waiting'`)

### Файл: `frontend/src/components/Spambot/GlobalAIButton.jsx`
**Строка 13:** Деструктуризация `canEnableAny` из `useGlobalAIButton`

**Строки 30-33:** Динамический `title`:
- Если `canEnableAny` — «AI выключен. Нажмите чтобы включить»
- Иначе — «AI выключен. Включить может только админ»

### Файл: `frontend/src/components/Spambot/AccountAIButton.jsx`
**Строка 8:** Деструктуризация `aiEnabledByAdmin` из `useAccountAIButton`

**Строки 32-37:** Динамический `title`:
- `isEnabled` — «AI включен. Нажмите чтобы выключить»
- `aiEnabledByAdmin` — «AI выключен. Нажмите чтобы включить»
- Иначе — «AI выключен. Включить может только админ»

### Файл: `frontend/src/hooks/ai/useAccountAIButton.js`
**Строка 93:** `isButtonDisabled` включает `!aiEnabledByAdmin` — кнопка блокируется если админ не дал разрешение

**Строка 28-36:** `handleToggle` блокирует если `!aiEnabledByAdmin`

### Файл: `frontend/src/hooks/ai/useGlobalAIButton.js`
**Строки 69-77:** Добавлен `canEnableAny` — проверяет есть ли хотя бы один аккаунт с `aiEnabledByAdmin=true`

**Строка 77:** `isButtonDisabled` включает `(status === 'off' && !canEnableAny)` — кнопка заблокирована если ИИ выключен и админ не дал разрешения ни на один аккаунт

**Строка 84:** Возвращает `canEnableAny`

---

## 5. Теория проблемы (что сломали и почему)

### Проблема 1: Кнопка «Остановить» не работает при статусе «CatchUp заполнен»
**Причина:** В `stopDistribution` (`backend/src/services/spambotService.js`) при уже остановленной рассылке (`status === 'stopped'`) код возвращал ответ без отправки WebSocket события. Фронтенд не получал обновление `subStatus = null` и продолжал показывать кнопку «Остановить».

**Решение:** При повторном стопе тоже шлём WebSocket событие с `subStatus: null`.

### Проблема 2: Python продолжает слать сообщения после остановки
**Причина:** `break` внутри `for client` прерывал только итерацию одного клиента, а `while` начинал новую итерацию с следующим клиентом, пытаясь слать на закрытый браузер.

**Решение:** Добавлен флаг `stop_requested` который прерывает весь `while` цикл. Также добавлена проверка `should_stop_callback` перед каждым `send_messages`.

**Важно:** Эти изменения **ЕЩЁ НЕ РАЗВЕРНУТЫ** на сервере. Контейнер `backend-spambot` не был пересобран с последними изменениями. В логах видно:
```
#34 [backend-spambot 6/6] COPY . .
#34 CACHED
```
— Docker использовал кэш.

### Проблема 3: `subStatus` не сбрасывается при остановке
**Причина:** В `_update_distribution_status` (`backend-spambot/api/service.py`) используется логика `sub_status if sub_status is not None else current.sub_status`. Когда `_wait_for_catch_up_empty` вызывает `status_updater(sub_status=None)`, `None` интерпретируется как «не передано», и остаётся старое значение `catch_up_waiting`.

**Решение:** В `updateStatus` (`SpambotDistributionModel.js`) добавлена логика:
```javascript
if (statusData.sub_status !== undefined) {
    this.subStatus = statusData.sub_status;
} else if (['completed', 'error', 'stopped'].includes(this.status)) {
    this.subStatus = null;
}
```

---

## 6. Что нужно проверить после пересборки

### Шаг 1: Пересобрать контейнер backend-spambot без кэша
```powershell
docker compose build --no-cache backend-spambot
docker compose up -d backend-spambot
```

### Шаг 2: Создать тестовую рассылку
- Тип: Chat
- Фильтр: «Не отправляли ранее (пустые чаты)» (onlyEmptyChat = true)
- Аккаунт: любой с Catch Up
- Лимит: 2-3 сообщения

### Шаг 3: Проверить поведение
1. Рассылка стартует со статусом «Выполняется»
2. Когда доходит до клиента с пустым чатом — статус становится «CatchUp заполнен»
3. В логах Python:
   - `[Catch Up] Count: 1` — есть чаты в Catch Up
   - `[Catch Up] Not empty (1), waiting 15s before next check...` — ожидание
4. Нажать «Остановить»
5. Статус должен стать «Остановлена», `subStatus` должен быть `null`
6. **В логах Python НЕ должно быть** ошибок `No browser is open.. Skipping...` после стопа
7. В логах должно быть:
   - `[Catch Up] Waiting interrupted by stop request during sleep`
   - `[Catch Up] Waiting ended, total wait time: Xs`
   - `[Catch Up] Breaking client loop after stop during wait`

### Шаг 3: Проверить другие рассылки
- Mail-рассылка должна работать как раньше (без Catch Up логики)
- Обычная chat-рассылка без фильтра «пустые чаты» должна работать как раньше

---

## 7. Статус задач

| Задача | Статус | Комментарий |
|--------|--------|-------------|
| Добавление `catch_up_wait_enabled` в модель | ✅ Готово | `models.py` |
| Метод `_check_catch_up_count` | ✅ Готово | `luxee_browser.py` |
| Метод `_wait_for_catch_up_empty` | ✅ Готово | `luxee_browser.py` |
| Интеграция в `start_distribution` | ✅ Готово | `luxee_browser.py` |
| Поле `sub_status` в `DistributionStatus` | ✅ Готово | `api/models.py` |
| `_update_distribution_status` с `sub_status` | ✅ Готово | `api/service.py` |
| `status_updater` с `sub_status` | ✅ Готово | `api/service.py` |
| `catch_up_wait_enabled` в `_convert_to_core_distribution` | ✅ Готово | `api/service.js` |
| Поле `subStatus` в модели MongoDB | ✅ Готово | `SpambotDistributionModel.js` |
| `subStatus` в `updateStatus` | ✅ Готово | `SpambotDistributionModel.js` |
| `subStatus` в `spambotService.js` (getDistributionStatus) | ✅ Готово | `spambotService.js` |
| `subStatus` в `spambotPollingService.js` | ✅ Готово | `spambotPollingService.js` |
| `subStatus` в `_mapDistributionDocs` / `_mapAdminDistributionDocs` | ✅ Готово | `spambotService.js` |
| Фронтенд: динамический `title` кнопки аккаунта | ✅ Готово | `AccountAIButton.jsx` |
| Фронтенд: `isButtonDisabled` с `!aiEnabledByAdmin` | ✅ Готово | `useAccountAIButton.js` |
| Фронтенд: динамический `title` глобальной кнопки | ✅ Готово | `GlobalAIButton.jsx` |
| Фронтенд: `canEnableAny` в хуке глобальной кнопки | ✅ Готово | `useGlobalAIButton.js` |
| Фронтенд: статус «CatchUp заполнен» в таблице | ✅ Готово | `DistributionHistory.jsx` |
| Фронтенд: кнопка «Остановить» только при `status === 'running'` | ✅ Готово | `DistributionHistory.jsx` |
| Проверка `should_stop_callback` перед `send_messages` | ✅ Готово (не развёрнут) | `luxee_browser.py` |
| Флаг `stop_requested` для прерывания `while` цикла | ✅ Готово (не развёрнут) | `luxee_browser.py` |

**Требуется пересборка:** `docker compose build --no-cache backend-spambot`

---

## 7. Как тестировать

1. Пересобрать контейнер: `docker compose build --no-cache backend-spambot`
2. Запустить: `docker compose up -d backend-spambot`
3. Зайти в веб-интерфейс, создать chat-рассылку с фильтром «Не отправляли ранее (пустые чаты)»
4. Дождаться статуса «CatchUp заполнен»
5. Нажать «Остановить»
6. Проверить что статус стал «Остановлена», кнопка исчезла
7. Проверить логи Python — нет ошибок `No browser is open`

---

## 8. Известные проблемы

- Контейнер `backend-spambot` должен быть пересобран с `--no-cache` чтобы изменения вступили в силу
- Mail-рассылки не используют Catch Up логику (по設計)
- Админ может включать/выключать ИИ через отдельные эндпоинты (`setAccountAiByAdmin`, `setUserAiByAdmin`) — не затрагивается

---

## 9. Контакты

Все изменения в репозитории `C:\Users\Admin\Desktop\Model-site`
Главный файл конфигурации: `docker-compose.yml`
Главный файл серверной части: `backend-spambot/core/src/luxee_site/luxee_browser.py`
Главный файл бэкенда: `backend/src/services/spambotService.js`
Главный файл фронта: `frontend/src/components/Spambot/DistributionHistory.jsx`